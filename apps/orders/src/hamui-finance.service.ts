import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomInt } from 'crypto';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  Order,
  OrderWorkflowStatus,
  PaymentStatus,
} from './entities/order.entity';
import {
  BalanceMovement,
  BalanceMovementType,
  FinanceOwnerType,
  HamuiQrConfig,
  InternalBalanceAccount,
  PaymentProof,
  PaymentTransaction,
  PayoutMethod,
  PayoutMethodHistory,
  PayoutMethodStatus,
  QrPaymentStatus,
  WithdrawalProof,
  WithdrawalRequest,
  WithdrawalStatus,
} from './entities/hamui-finance.entity';

const money = (value: unknown) => Number(Number(value ?? 0).toFixed(2));

@Injectable()
export class HamuiFinanceService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(PaymentTransaction)
    private readonly payments: Repository<PaymentTransaction>,
    @InjectRepository(PaymentProof)
    private readonly paymentProofs: Repository<PaymentProof>,
    @InjectRepository(HamuiQrConfig)
    private readonly qrConfigs: Repository<HamuiQrConfig>,
    @InjectRepository(PayoutMethod)
    private readonly payoutMethods: Repository<PayoutMethod>,
    @InjectRepository(PayoutMethodHistory)
    private readonly payoutHistory: Repository<PayoutMethodHistory>,
    @InjectRepository(InternalBalanceAccount)
    private readonly accounts: Repository<InternalBalanceAccount>,
    @InjectRepository(BalanceMovement)
    private readonly movements: Repository<BalanceMovement>,
    @InjectRepository(WithdrawalRequest)
    private readonly withdrawals: Repository<WithdrawalRequest>,
    @InjectRepository(WithdrawalProof)
    private readonly withdrawalProofs: Repository<WithdrawalProof>,
  ) {}

  async ensurePaymentInstruction(order: Order) {
    const existing = await this.payments.findOneBy({ orderId: order.id });
    if (existing) return this.paymentDetails(existing);
    const qr = await this.qrConfigs.findOne({
      where: { isActive: true },
      order: { updatedAt: 'DESC' },
    });
    if (!qr) throw new Error('HAMUI_QR_NOT_CONFIGURED');
    let orderCode = '';
    do {
      orderCode = `H-${randomInt(0, 1000000).toString().padStart(6, '0')}`;
    } while (await this.payments.exists({ where: { orderCode } }));
    const summary = (order.items ?? [])
      .slice(0, 3)
      .map((item) => `${item.quantity}x ${item.productName}`)
      .join(' + ');
    const transaction = await this.payments.save(
      this.payments.create({
        orderId: order.id,
        businessId: order.businessId,
        userId: order.userId,
        orderCode,
        expectedAmount: money(order.total),
        subtotal: money(order.subtotal),
        deliveryFee: money(order.deliveryFee),
        platformCommission: money(order.platformCommission),
        discount: money((order as any).discount),
        summary,
        qrConfigId: qr.id,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      }),
    );
    return this.paymentDetails(transaction, qr);
  }

  async getPaymentForOrder(orderId: string) {
    const payment = await this.payments.findOneBy({ orderId });
    return payment ? this.paymentDetails(payment) : null;
  }

  async submitPaymentProof(orderId: string, data: any) {
    const payment = await this.payments.findOneBy({ orderId });
    if (!payment || !data.proofImageUrl) return null;
    if (
      [QrPaymentStatus.CONFIRMED, QrPaymentStatus.REFUNDED].includes(
        payment.status,
      )
    )
      return this.paymentDetails(payment);
    const existing = await this.paymentProofs.findOneBy({
      paymentTransactionId: payment.id,
      proofImageUrl: data.proofImageUrl,
    });
    if (!existing) {
      await this.paymentProofs.save(
        this.paymentProofs.create({
          paymentTransactionId: payment.id,
          orderId,
          uploadedBy: data.uploadedBy,
          proofImageUrl: data.proofImageUrl,
          paymentReference: data.paymentReference,
          reportedAmount:
            data.reportedAmount == null ? null : money(data.reportedAmount),
        }),
      );
    }
    payment.status = QrPaymentStatus.IN_REVIEW;
    payment.reportedAmount =
      data.reportedAmount == null ? null : money(data.reportedAmount);
    await this.payments.save(payment);
    await this.orders.update(orderId, {
      paymentStatus: PaymentStatus.IN_REVIEW,
      workflowStatus: OrderWorkflowStatus.PAYMENT_IN_REVIEW,
    } as any);
    return this.paymentDetails(payment);
  }

  async listPayments(status?: QrPaymentStatus, businessId?: string) {
    const payments = await this.payments.find({
      ...(status || businessId
        ? {
            where: {
              ...(status ? { status } : {}),
              ...(businessId ? { businessId } : {}),
            },
          }
        : {}),
      order: { createdAt: 'DESC' },
      take: 500,
    });
    return Promise.all(payments.map((payment) => this.paymentDetails(payment)));
  }

  async reviewPayment(id: string, data: any) {
    const payment = await this.payments.findOneBy({ id });
    if (!payment) return null;
    const status = data.status as QrPaymentStatus;
    if (payment.status === QrPaymentStatus.CONFIRMED)
      return this.paymentDetails(payment);
    if (status === QrPaymentStatus.CONFIRMED) {
      const proof = await this.paymentProofs.findOne({
        where: { paymentTransactionId: id },
        order: { createdAt: 'DESC' },
      });
      if (!proof) throw new Error('PAYMENT_PROOF_REQUIRED');
      const reported =
        data.confirmedAmount ?? proof.reportedAmount ?? payment.reportedAmount;
      if (
        reported != null &&
        money(reported) !== money(payment.expectedAmount)
      ) {
        payment.status = QrPaymentStatus.WRONG_AMOUNT;
      } else {
        payment.status = QrPaymentStatus.CONFIRMED;
      }
    } else {
      payment.status = status;
    }
    payment.reviewedBy = data.reviewedBy;
    payment.reviewedAt = new Date();
    payment.reviewNote = data.reviewNote;
    await this.payments.save(payment);
    if (payment.status === QrPaymentStatus.CONFIRMED) {
      const order = await this.orders.findOne({
        where: { id: payment.orderId },
        relations: { items: true, deliveryOffers: true },
      });
      if (!order) return null;
      await this.orders.update(order.id, {
        paymentStatus: PaymentStatus.CONFIRMED,
        workflowStatus: OrderWorkflowStatus.PAYMENT_CONFIRMED,
        verificationStatus: 'paymentConfirmedWaitingBusiness',
      } as any);
      await this.creditPendingForOrder(order, data.reviewedBy);
    } else {
      await this.orders.update(payment.orderId, {
        paymentStatus: this.mapPaymentStatus(payment.status),
        workflowStatus:
          payment.status === QrPaymentStatus.IN_REVIEW
            ? OrderWorkflowStatus.PAYMENT_IN_REVIEW
            : OrderWorkflowStatus.WAITING_PAYMENT,
      } as any);
    }
    return this.paymentDetails(payment);
  }

  async configureHamuiQr(data: any) {
    await this.qrConfigs.update({ isActive: true }, { isActive: false });
    return this.qrConfigs.save(
      this.qrConfigs.create({
        displayName: data.displayName,
        qrImageUrl: data.qrImageUrl,
        instructions: data.instructions ?? '',
        isActive: true,
        createdBy: data.createdBy,
        updatedBy: data.createdBy,
      }),
    );
  }

  getActiveHamuiQr() {
    return this.qrConfigs.findOne({
      where: { isActive: true },
      order: { updatedAt: 'DESC' },
    });
  }

  async creditPendingForOrder(order: Order, actor: string) {
    const businessAmount = money(order.subtotal);
    const deliveryOwnerType = order.deliveryCompanyId
      ? FinanceOwnerType.DELIVERY_COMPANY
      : FinanceOwnerType.DELIVERY;
    const deliveryOwnerId = order.deliveryCompanyId ?? order.deliveryId;
    await this.applyMovement({
      ownerType: FinanceOwnerType.BUSINESS,
      ownerId: order.businessId,
      orderId: order.id,
      amount: businessAmount,
      type: BalanceMovementType.CREDIT_PENDING,
      description: 'Ganancia pendiente por pedido pagado',
      createdBy: actor,
      key: `payment:${order.id}:business`,
    });
    if (deliveryOwnerId && order.deliveryFee > 0) {
      await this.applyMovement({
        ownerType: deliveryOwnerType,
        ownerId: deliveryOwnerId,
        orderId: order.id,
        amount: money(order.deliveryFee),
        type: BalanceMovementType.CREDIT_PENDING,
        description: 'Ganancia pendiente por entrega',
        createdBy: actor,
        key: `payment:${order.id}:delivery`,
        metadata: { deliveryId: order.deliveryId },
      });
    }
    if (order.platformCommission > 0) {
      await this.applyMovement({
        ownerType: FinanceOwnerType.HAMUI,
        ownerId: 'HAMUI',
        orderId: order.id,
        amount: money(order.platformCommission),
        type: BalanceMovementType.COMMISSION,
        description: 'Comisión HAMUI',
        createdBy: actor,
        key: `payment:${order.id}:commission`,
      });
    }
  }

  async releaseOrderBalances(order: Order, actor: string) {
    await this.releaseOwner(
      order,
      FinanceOwnerType.BUSINESS,
      order.businessId,
      money(order.subtotal),
      actor,
      'business',
    );
    const ownerType = order.deliveryCompanyId
      ? FinanceOwnerType.DELIVERY_COMPANY
      : FinanceOwnerType.DELIVERY;
    const ownerId = order.deliveryCompanyId ?? order.deliveryId;
    if (ownerId)
      await this.releaseOwner(
        order,
        ownerType,
        ownerId,
        money(order.deliveryFee),
        actor,
        'delivery',
      );
  }

  async holdOrderBalances(order: Order, actor: string, reason: string) {
    await this.holdOwner(
      order,
      FinanceOwnerType.BUSINESS,
      order.businessId,
      money(order.subtotal),
      actor,
      reason,
      'business',
    );
    const ownerType = order.deliveryCompanyId
      ? FinanceOwnerType.DELIVERY_COMPANY
      : FinanceOwnerType.DELIVERY;
    const ownerId = order.deliveryCompanyId ?? order.deliveryId;
    if (ownerId)
      await this.holdOwner(
        order,
        ownerType,
        ownerId,
        money(order.deliveryFee),
        actor,
        reason,
        'delivery',
      );
    await this.payments.update(
      { orderId: order.id },
      { status: QrPaymentStatus.REFUND_PENDING },
    );
    await this.orders.update(order.id, {
      paymentStatus: PaymentStatus.REFUND_PENDING,
    } as any);
  }

  async openDispute(orderId: string, actor: string, reason: string) {
    const order = await this.orders.findOneBy({ id: orderId });
    if (!order || order.paymentStatus !== PaymentStatus.CONFIRMED) return order;
    await this.holdOrderBalances(
      order,
      actor,
      reason || 'Saldo retenido por disputa',
    );
    await this.orders.update(orderId, {
      workflowStatus: OrderWorkflowStatus.IN_DISPUTE,
    } as any);
    return this.orders.findOneBy({ id: orderId });
  }

  async resolveDispute(
    orderId: string,
    actor: string,
    action: 'release' | 'refund',
  ) {
    const order = await this.orders.findOneBy({ id: orderId });
    if (!order) return null;
    const targets = [
      {
        type: FinanceOwnerType.BUSINESS,
        id: order.businessId,
        amount: money(order.subtotal),
        suffix: 'business',
      },
      {
        type: order.deliveryCompanyId
          ? FinanceOwnerType.DELIVERY_COMPANY
          : FinanceOwnerType.DELIVERY,
        id: order.deliveryCompanyId ?? order.deliveryId,
        amount: money(order.deliveryFee),
        suffix: 'delivery',
      },
    ];
    for (const target of targets) {
      if (!target.id || target.amount <= 0) continue;
      await this.applyMovement({
        ownerType: target.type,
        ownerId: target.id,
        orderId,
        amount: target.amount,
        type:
          action === 'release'
            ? BalanceMovementType.UNHOLD
            : BalanceMovementType.REFUND,
        description:
          action === 'release'
            ? 'Saldo liberado al resolver disputa'
            : 'Reembolso al usuario',
        createdBy: actor,
        key: `dispute:${orderId}:${action}:${target.suffix}`,
      });
    }
    await this.orders.update(orderId, {
      workflowStatus:
        action === 'release'
          ? OrderWorkflowStatus.COMPLETED
          : OrderWorkflowStatus.REFUNDED,
      paymentStatus:
        action === 'release' ? PaymentStatus.CONFIRMED : PaymentStatus.REFUNDED,
    } as any);
    await this.payments.update(
      { orderId },
      {
        status:
          action === 'release'
            ? QrPaymentStatus.CONFIRMED
            : QrPaymentStatus.REFUNDED,
      },
    );
    return this.orders.findOneBy({ id: orderId });
  }

  async getBalance(ownerType: FinanceOwnerType, ownerId: string) {
    const account = await this.getOrCreateAccount(ownerType, ownerId);
    const [movements, pendingWithdrawals, payoutMethods] = await Promise.all([
      this.movements.find({
        where: { ownerType, ownerId },
        order: { createdAt: 'DESC' },
        take: 500,
      }),
      this.withdrawals.find({
        where: { ownerType, ownerId },
        order: { createdAt: 'DESC' },
        take: 100,
      }),
      this.payoutMethods.find({
        where: { ownerType, ownerId },
        order: { createdAt: 'DESC' },
      }),
    ]);
    return {
      ...account,
      movements,
      withdrawals: pendingWithdrawals,
      payoutMethods,
    };
  }

  async createPayoutMethod(data: any) {
    const method = await this.payoutMethods.save(
      this.payoutMethods.create({
        ownerType: data.ownerType,
        ownerId: data.ownerId,
        destinationName: data.destinationName,
        qrImageUrl: data.qrImageUrl,
        accountNumber: data.accountNumber,
        bankName: data.bankName,
        status: PayoutMethodStatus.PENDING_APPROVAL,
        createdBy: data.createdBy,
      }),
    );
    await this.payoutHistory.save(
      this.payoutHistory.create({
        payoutMethodId: method.id,
        ownerType: method.ownerType,
        ownerId: method.ownerId,
        changedBy: data.createdBy,
        previousValue: null,
        newValue: this.safePayout(method),
        approvalStatus: method.status,
      }),
    );
    return method;
  }

  async reviewPayoutMethod(id: string, data: any) {
    const method = await this.payoutMethods.findOneBy({ id });
    if (!method) return null;
    const previous = this.safePayout(method);
    method.status = data.approved
      ? PayoutMethodStatus.APPROVED
      : PayoutMethodStatus.REJECTED;
    method.approvedBy = data.reviewedBy;
    method.approvedAt = data.approved ? new Date() : null;
    method.rejectionReason = data.reason;
    if (data.approved) {
      await this.payoutMethods
        .createQueryBuilder()
        .update()
        .set({ status: PayoutMethodStatus.DISABLED })
        .where(
          '"ownerType" = :ownerType AND "ownerId" = :ownerId AND id != :id AND status = :status',
          {
            ownerType: method.ownerType,
            ownerId: method.ownerId,
            id,
            status: PayoutMethodStatus.APPROVED,
          },
        )
        .execute();
    }
    await this.payoutMethods.save(method);
    await this.payoutHistory.save(
      this.payoutHistory.create({
        payoutMethodId: id,
        ownerType: method.ownerType,
        ownerId: method.ownerId,
        changedBy: data.reviewedBy,
        previousValue: previous,
        newValue: this.safePayout(method),
        approvalStatus: method.status,
      }),
    );
    return method;
  }

  listPayoutMethods(status?: PayoutMethodStatus) {
    return this.payoutMethods.find({
      ...(status ? { where: { status } } : {}),
      order: { createdAt: 'DESC' },
      take: 500,
    });
  }

  async requestWithdrawal(data: any) {
    const amount = money(data.amount);
    if (amount <= 0) throw new Error('INVALID_WITHDRAWAL_AMOUNT');
    const method = await this.payoutMethods.findOneBy({
      id: data.payoutMethodId,
      ownerType: data.ownerType,
      ownerId: data.ownerId,
      status: PayoutMethodStatus.APPROVED,
    });
    if (!method) throw new Error('APPROVED_PAYOUT_METHOD_REQUIRED');
    const account = await this.getOrCreateAccount(data.ownerType, data.ownerId);
    const reservedRaw = await this.withdrawals
      .createQueryBuilder('w')
      .select('COALESCE(SUM(w.amount), 0)', 'sum')
      .where(
        'w."ownerType" = :ownerType AND w."ownerId" = :ownerId AND w.status IN (:...statuses)',
        {
          ownerType: data.ownerType,
          ownerId: data.ownerId,
          statuses: [
            WithdrawalStatus.PENDING,
            WithdrawalStatus.APPROVED,
            WithdrawalStatus.HELD,
          ],
        },
      )
      .getRawOne();
    const withdrawable = money(
      account.availableBalance - Number(reservedRaw?.sum ?? 0),
    );
    if (amount > withdrawable)
      throw new Error('INSUFFICIENT_AVAILABLE_BALANCE');
    return this.withdrawals.save(
      this.withdrawals.create({
        ownerType: data.ownerType,
        ownerId: data.ownerId,
        amount,
        payoutMethodId: method.id,
        destinationName: method.destinationName,
        note: data.note,
        requestedBy: data.requestedBy,
      }),
    );
  }

  listWithdrawals(status?: WithdrawalStatus) {
    return this.withdrawals.find({
      ...(status ? { where: { status } } : {}),
      order: { createdAt: 'DESC' },
      take: 500,
    });
  }

  async reviewWithdrawal(id: string, data: any) {
    const withdrawal = await this.withdrawals.findOneBy({ id });
    if (!withdrawal) return null;
    if (withdrawal.status === WithdrawalStatus.PAID) return withdrawal;
    if (data.action === 'approve') {
      if (withdrawal.status !== WithdrawalStatus.PENDING) return withdrawal;
      withdrawal.status = WithdrawalStatus.APPROVED;
      withdrawal.approvedBy = data.actorId;
      withdrawal.approvedAt = new Date();
    } else if (data.action === 'reject') {
      if (
        ![WithdrawalStatus.PENDING, WithdrawalStatus.APPROVED].includes(
          withdrawal.status,
        )
      )
        return withdrawal;
      withdrawal.status = WithdrawalStatus.REJECTED;
      withdrawal.rejectedReason = data.reason;
      withdrawal.approvedBy = data.actorId;
    } else if (data.action === 'paid') {
      if (withdrawal.status !== WithdrawalStatus.APPROVED)
        throw new Error('WITHDRAWAL_MUST_BE_APPROVED');
      if (!data.proofImageUrl && !data.paymentReference)
        throw new Error('WITHDRAWAL_PROOF_REQUIRED');
      await this.applyMovement({
        ownerType: withdrawal.ownerType,
        ownerId: withdrawal.ownerId,
        withdrawalId: withdrawal.id,
        amount: money(withdrawal.amount),
        type: BalanceMovementType.DEBIT_WITHDRAWAL,
        description: withdrawal.reason,
        createdBy: data.actorId,
        key: `withdrawal:${withdrawal.id}:paid`,
      });
      withdrawal.status = WithdrawalStatus.PAID;
      withdrawal.paidBy = data.actorId;
      withdrawal.paidAt = new Date();
      withdrawal.proofImageUrl = data.proofImageUrl;
      withdrawal.paymentReference = data.paymentReference;
      if (data.proofImageUrl)
        await this.withdrawalProofs.save(
          this.withdrawalProofs.create({
            withdrawalId: id,
            proofImageUrl: data.proofImageUrl,
            paymentReference: data.paymentReference,
            uploadedBy: data.actorId,
          }),
        );
    }
    return this.withdrawals.save(withdrawal);
  }

  private async paymentDetails(
    payment: PaymentTransaction,
    suppliedQr?: HamuiQrConfig,
  ) {
    const [proofs, qr] = await Promise.all([
      this.paymentProofs.find({
        where: { paymentTransactionId: payment.id },
        order: { createdAt: 'DESC' },
      }),
      suppliedQr
        ? Promise.resolve(suppliedQr)
        : this.qrConfigs.findOneBy({ id: payment.qrConfigId }),
    ]);
    return { ...payment, proofs, hamuiQr: qr };
  }

  private mapPaymentStatus(status: QrPaymentStatus): PaymentStatus {
    const map: Partial<Record<QrPaymentStatus, PaymentStatus>> = {
      [QrPaymentStatus.PENDING]: PaymentStatus.PENDING,
      [QrPaymentStatus.IN_REVIEW]: PaymentStatus.IN_REVIEW,
      [QrPaymentStatus.REJECTED]: PaymentStatus.REJECTED,
      [QrPaymentStatus.WRONG_AMOUNT]: PaymentStatus.WRONG_AMOUNT,
      [QrPaymentStatus.FAKE_PROOF]: PaymentStatus.FAKE_PROOF,
      [QrPaymentStatus.DUPLICATE]: PaymentStatus.DUPLICATE,
      [QrPaymentStatus.REFUND_PENDING]: PaymentStatus.REFUND_PENDING,
      [QrPaymentStatus.REFUNDED]: PaymentStatus.REFUNDED,
    };
    return map[status] ?? PaymentStatus.PENDING;
  }

  private async releaseOwner(
    order: Order,
    ownerType: FinanceOwnerType,
    ownerId: string,
    amount: number,
    actor: string,
    suffix: string,
  ) {
    if (amount <= 0) return;
    await this.applyMovement({
      ownerType,
      ownerId,
      orderId: order.id,
      amount,
      type: BalanceMovementType.RELEASE_AVAILABLE,
      description: 'Saldo liberado por pedido finalizado',
      createdBy: actor,
      key: `complete:${order.id}:${suffix}`,
    });
  }

  private async holdOwner(
    order: Order,
    ownerType: FinanceOwnerType,
    ownerId: string,
    amount: number,
    actor: string,
    reason: string,
    suffix: string,
  ) {
    if (amount <= 0) return;
    await this.applyMovement({
      ownerType,
      ownerId,
      orderId: order.id,
      amount,
      type: BalanceMovementType.HOLD,
      description: reason,
      createdBy: actor,
      key: `hold:${order.id}:${suffix}`,
    });
  }

  private async applyMovement(input: any) {
    return this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOneBy(BalanceMovement, {
        idempotencyKey: input.key,
      });
      if (existing) return existing;
      let account = await manager.findOne(InternalBalanceAccount, {
        where: { ownerType: input.ownerType, ownerId: input.ownerId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!account)
        account = await manager.save(
          InternalBalanceAccount,
          manager.create(InternalBalanceAccount, {
            ownerType: input.ownerType,
            ownerId: input.ownerId,
          }),
        );
      const amount = money(input.amount);
      if (input.type === BalanceMovementType.CREDIT_PENDING)
        account.pendingBalance = money(account.pendingBalance + amount);
      if (input.type === BalanceMovementType.COMMISSION)
        account.availableBalance = money(account.availableBalance + amount);
      if (input.type === BalanceMovementType.RELEASE_AVAILABLE) {
        if (account.pendingBalance < amount)
          throw new Error('INSUFFICIENT_PENDING_BALANCE');
        account.pendingBalance = money(account.pendingBalance - amount);
        account.availableBalance = money(account.availableBalance + amount);
      }
      if (input.type === BalanceMovementType.HOLD) {
        const fromPending = Math.min(account.pendingBalance, amount);
        const fromAvailable = money(amount - fromPending);
        if (account.availableBalance < fromAvailable)
          throw new Error('INSUFFICIENT_BALANCE_TO_HOLD');
        account.pendingBalance = money(account.pendingBalance - fromPending);
        account.availableBalance = money(
          account.availableBalance - fromAvailable,
        );
        account.heldBalance = money(account.heldBalance + amount);
      }
      if (input.type === BalanceMovementType.DEBIT_WITHDRAWAL) {
        if (account.availableBalance < amount)
          throw new Error('INSUFFICIENT_AVAILABLE_BALANCE');
        account.availableBalance = money(account.availableBalance - amount);
        account.withdrawnBalance = money(account.withdrawnBalance + amount);
      }
      if (input.type === BalanceMovementType.UNHOLD) {
        if (account.heldBalance < amount)
          throw new Error('INSUFFICIENT_HELD_BALANCE');
        account.heldBalance = money(account.heldBalance - amount);
        account.availableBalance = money(account.availableBalance + amount);
      }
      if (input.type === BalanceMovementType.REFUND) {
        const fromHeld = Math.min(account.heldBalance, amount);
        const remaining = money(amount - fromHeld);
        const fromPending = Math.min(account.pendingBalance, remaining);
        const fromAvailable = money(remaining - fromPending);
        if (account.availableBalance < fromAvailable)
          throw new Error('INSUFFICIENT_BALANCE_TO_REFUND');
        account.heldBalance = money(account.heldBalance - fromHeld);
        account.pendingBalance = money(account.pendingBalance - fromPending);
        account.availableBalance = money(
          account.availableBalance - fromAvailable,
        );
      }
      await manager.save(account);
      return manager.save(
        BalanceMovement,
        manager.create(BalanceMovement, {
          idempotencyKey: input.key,
          ownerType: input.ownerType,
          ownerId: input.ownerId,
          orderId: input.orderId,
          withdrawalId: input.withdrawalId,
          amount,
          type: input.type,
          description: input.description,
          createdBy: input.createdBy,
          metadata: input.metadata,
          status: 'completed',
        }),
      );
    });
  }

  private async getOrCreateAccount(
    ownerType: FinanceOwnerType,
    ownerId: string,
  ) {
    const existing = await this.accounts.findOneBy({ ownerType, ownerId });
    return (
      existing ??
      this.accounts.save(this.accounts.create({ ownerType, ownerId }))
    );
  }

  private safePayout(method: PayoutMethod) {
    return {
      destinationName: method.destinationName,
      qrImageUrl: method.qrImageUrl,
      accountNumber: method.accountNumber,
      bankName: method.bankName,
      status: method.status,
    };
  }
}
