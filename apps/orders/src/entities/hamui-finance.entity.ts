import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum FinanceOwnerType {
  BUSINESS = 'BUSINESS',
  DELIVERY = 'DELIVERY',
  DELIVERY_COMPANY = 'DELIVERY_COMPANY',
  HAMUI = 'HAMUI',
}

export enum QrPaymentStatus {
  PENDING = 'pending',
  IN_REVIEW = 'en_revision',
  CONFIRMED = 'confirmado',
  REJECTED = 'rechazado',
  WRONG_AMOUNT = 'monto_incorrecto',
  FAKE_PROOF = 'comprobante_falso',
  DUPLICATE = 'duplicado',
  REFUND_PENDING = 'reembolso_pendiente',
  REFUNDED = 'reembolsado',
}

@Entity('payment_transactions')
export class PaymentTransaction {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column() orderId: string;
  @Column() businessId: string;
  @Column() userId: string;
  @Index({ unique: true }) @Column() orderCode: string;
  @Column({ type: 'float' }) expectedAmount: number;
  @Column({ type: 'float', nullable: true }) reportedAmount: number | null;
  @Column({ type: 'float', default: 0 }) subtotal: number;
  @Column({ type: 'float', default: 0 }) deliveryFee: number;
  @Column({ type: 'float', default: 0 }) platformCommission: number;
  @Column({ type: 'float', default: 0 }) discount: number;
  @Column({ type: 'text', default: '' }) summary: string;
  @Column({
    type: 'enum',
    enum: QrPaymentStatus,
    default: QrPaymentStatus.PENDING,
  })
  status: QrPaymentStatus;
  @Column({ nullable: true }) qrConfigId: string;
  @Column({ nullable: true }) reviewedBy: string;
  @Column({ nullable: true }) reviewedAt: Date;
  @Column({ type: 'text', nullable: true }) reviewNote: string;
  @Column({ nullable: true }) expiresAt: Date;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('payment_proofs')
@Index(['paymentTransactionId', 'proofImageUrl'], { unique: true })
export class PaymentProof {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() paymentTransactionId: string;
  @Column() orderId: string;
  @Column() uploadedBy: string;
  @Column({ type: 'text' }) proofImageUrl: string;
  @Column({ nullable: true }) paymentReference: string;
  @Column({ type: 'float', nullable: true }) reportedAmount: number | null;
  @Column({ default: 'submitted' }) status: string;
  @CreateDateColumn() createdAt: Date;
}

@Entity('hamui_qr_configs')
export class HamuiQrConfig {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() displayName: string;
  @Column({ type: 'text' }) qrImageUrl: string;
  @Column({ type: 'text', default: '' }) instructions: string;
  @Column({ default: true }) isActive: boolean;
  @Column() createdBy: string;
  @Column({ nullable: true }) updatedBy: string;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

export enum PayoutMethodStatus {
  PENDING_APPROVAL = 'pendiente_aprobacion',
  APPROVED = 'aprobado',
  REJECTED = 'rechazado',
  DISABLED = 'deshabilitado',
}

@Entity('payout_methods')
export class PayoutMethod {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'enum', enum: FinanceOwnerType }) ownerType: FinanceOwnerType;
  @Column() ownerId: string;
  @Column() destinationName: string;
  @Column({ type: 'text', nullable: true }) qrImageUrl: string;
  @Column({ nullable: true }) accountNumber: string;
  @Column({ nullable: true }) bankName: string;
  @Column({
    type: 'enum',
    enum: PayoutMethodStatus,
    default: PayoutMethodStatus.PENDING_APPROVAL,
  })
  status: PayoutMethodStatus;
  @Column() createdBy: string;
  @Column({ nullable: true }) approvedBy: string;
  @Column({ type: 'timestamp', nullable: true }) approvedAt: Date | null;
  @Column({ type: 'text', nullable: true }) rejectionReason: string;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('payout_method_history')
export class PayoutMethodHistory {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() payoutMethodId: string;
  @Column({ type: 'enum', enum: FinanceOwnerType }) ownerType: FinanceOwnerType;
  @Column() ownerId: string;
  @Column() changedBy: string;
  @Column({ type: 'jsonb', nullable: true }) previousValue: Record<
    string,
    any
  > | null;
  @Column({ type: 'jsonb' }) newValue: Record<string, any>;
  @Column() approvalStatus: string;
  @CreateDateColumn() createdAt: Date;
}

@Entity('internal_balance_accounts')
@Index(['ownerType', 'ownerId'], { unique: true })
export class InternalBalanceAccount {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'enum', enum: FinanceOwnerType }) ownerType: FinanceOwnerType;
  @Column() ownerId: string;
  @Column({ type: 'float', default: 0 }) pendingBalance: number;
  @Column({ type: 'float', default: 0 }) availableBalance: number;
  @Column({ type: 'float', default: 0 }) heldBalance: number;
  @Column({ type: 'float', default: 0 }) withdrawnBalance: number;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

export enum BalanceMovementType {
  CREDIT_PENDING = 'CREDIT_PENDING',
  RELEASE_AVAILABLE = 'RELEASE_AVAILABLE',
  HOLD = 'HOLD',
  UNHOLD = 'UNHOLD',
  DEBIT_WITHDRAWAL = 'DEBIT_WITHDRAWAL',
  REFUND = 'REFUND',
  ADJUSTMENT = 'ADJUSTMENT',
  COMMISSION = 'COMMISSION',
}

@Entity('balance_movements')
export class BalanceMovement {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column() idempotencyKey: string;
  @Column({ type: 'enum', enum: FinanceOwnerType }) ownerType: FinanceOwnerType;
  @Column() ownerId: string;
  @Column({ nullable: true }) orderId: string;
  @Column({ nullable: true }) withdrawalId: string;
  @Column({ type: 'float' }) amount: number;
  @Column({ type: 'enum', enum: BalanceMovementType })
  type: BalanceMovementType;
  @Column({ default: 'completed' }) status: string;
  @Column({ type: 'text' }) description: string;
  @Column() createdBy: string;
  @Column({ type: 'jsonb', nullable: true }) metadata: Record<string, any>;
  @CreateDateColumn() createdAt: Date;
}

export enum WithdrawalStatus {
  PENDING = 'pendiente',
  APPROVED = 'aprobado',
  PAID = 'pagado',
  REJECTED = 'rechazado',
  CANCELLED = 'cancelado',
  FAILED = 'fallido',
  HELD = 'retenido',
}

@Entity('withdrawal_requests')
export class WithdrawalRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'enum', enum: FinanceOwnerType }) ownerType: FinanceOwnerType;
  @Column() ownerId: string;
  @Column({ type: 'float' }) amount: number;
  @Column() payoutMethodId: string;
  @Column() destinationName: string;
  @Column({ default: 'Retiro de ganancias por pedidos finalizados' })
  reason: string;
  @Column({ type: 'text', nullable: true }) note: string;
  @Column({
    type: 'enum',
    enum: WithdrawalStatus,
    default: WithdrawalStatus.PENDING,
  })
  status: WithdrawalStatus;
  @Column() requestedBy: string;
  @Column({ nullable: true }) approvedBy: string;
  @Column({ nullable: true }) paidBy: string;
  @Column({ type: 'text', nullable: true }) proofImageUrl: string;
  @Column({ nullable: true }) paymentReference: string;
  @Column({ type: 'text', nullable: true }) rejectedReason: string;
  @CreateDateColumn() createdAt: Date;
  @Column({ nullable: true }) approvedAt: Date;
  @Column({ nullable: true }) paidAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('withdrawal_proofs')
export class WithdrawalProof {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() withdrawalId: string;
  @Column({ type: 'text' }) proofImageUrl: string;
  @Column({ nullable: true }) paymentReference: string;
  @Column() uploadedBy: string;
  @CreateDateColumn() createdAt: Date;
}
