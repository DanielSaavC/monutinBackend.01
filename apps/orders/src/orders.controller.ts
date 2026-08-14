import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { OrdersService } from './orders.service';
import { OrderStatus } from './entities/order.entity';
import { HamuiFinanceService } from './hamui-finance.service';

@Controller()
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly financeService: HamuiFinanceService,
  ) {}

  @MessagePattern({ cmd: 'create_order' })
  createOrder(@Payload() data: any) {
    return this.ordersService.createOrder(data);
  }

  @MessagePattern({ cmd: 'quote_promotions' })
  quotePromotions(@Payload() data: any) {
    return this.ordersService.quotePromotions(data);
  }

  @MessagePattern({ cmd: 'create_order_from_quotation' })
  createOrderFromQuotation(@Payload() data: any) {
    return this.ordersService.createFromQuotation(data);
  }

  @MessagePattern({ cmd: 'confirm_customer_pickup' })
  confirmCustomerPickup(@Payload() data: any) {
    return this.ordersService.confirmCustomerPickup(data.id, data.userId, data);
  }

  @MessagePattern({ cmd: 'get_user_orders' })
  findUserOrders(@Payload() userId: string) {
    return this.ordersService.findByUserId(userId);
  }

  @MessagePattern({ cmd: 'get_order_by_id' })
  findOrderById(@Payload() id: string) {
    return this.ordersService.findById(id);
  }

  @MessagePattern({ cmd: 'update_order_status' })
  updateStatus(@Payload() data: { id: string; status: OrderStatus }) {
    return this.ordersService.updateStatus(data.id, data.status);
  }

  @MessagePattern({ cmd: 'get_business_orders' })
  findBusinessOrders(@Payload() businessId: string) {
    return this.ordersService.findVisibleByBusiness(businessId);
  }

  @MessagePattern({ cmd: 'accept_order_by_business' })
  acceptByBusiness(@Payload() id: string) {
    return this.ordersService.acceptByBusiness(id);
  }

  @MessagePattern({ cmd: 'confirm_order_by_business' })
  confirmByBusiness(
    @Payload()
    data: {
      id: string;
      total?: number;
      preparationMinutes?: number;
      confirmedBy?: string;
      cashierId?: string;
      shiftId?: string;
      availabilityIssue?: string;
    },
  ) {
    return this.ordersService.confirmByBusiness(data.id, data);
  }

  @MessagePattern({ cmd: 'reject_order_by_business' })
  rejectByBusiness(@Payload() data: any) {
    return this.ordersService.rejectByBusiness(data.id, data);
  }

  @MessagePattern({ cmd: 'mark_order_preparing' })
  markPreparing(@Payload() data: any) {
    return typeof data === 'string'
      ? this.ordersService.markPreparing(data)
      : this.ordersService.markPreparing(data.id, data);
  }

  @MessagePattern({ cmd: 'mark_order_ready' })
  markReady(@Payload() data: any) {
    return typeof data === 'string'
      ? this.ordersService.markReady(data)
      : this.ordersService.markReady(data.id, data);
  }

  @MessagePattern({ cmd: 'get_available_delivery_orders' })
  findAvailableForDelivery(@Payload() coverage: any) {
    return this.ordersService.findAvailableForDelivery(coverage);
  }

  @MessagePattern({ cmd: 'submit_delivery_offer' })
  submitDeliveryOffer(
    @Payload() data: { id: string; delivery: any; coverage: any },
  ) {
    return this.ordersService.submitDeliveryOffer(
      data.id,
      data.delivery,
      data.coverage,
    );
  }

  @MessagePattern({ cmd: 'accept_delivery_offer' })
  acceptDeliveryOffer(
    @Payload()
    data: {
      id: string;
      offerId: string;
      paymentMethod?: string;
      paymentStatus?: string;
    },
  ) {
    return this.ordersService.acceptDeliveryOffer(data.id, data.offerId, {
      method: data.paymentMethod,
      status: data.paymentStatus,
    });
  }

  @MessagePattern({ cmd: 'get_delivery_orders' })
  findDeliveryOrders(@Payload() deliveryId: string) {
    return this.ordersService.findByDelivery(deliveryId);
  }

  @MessagePattern({ cmd: 'update_order_delivery_location' })
  updateDeliveryLocation(
    @Payload()
    data: {
      id: string;
      deliveryId: string;
      latitude: number;
      longitude: number;
    },
  ) {
    return this.ordersService.updateDeliveryLocation(
      data.id,
      data.deliveryId,
      Number(data.latitude),
      Number(data.longitude),
    );
  }

  @MessagePattern({ cmd: 'assign_delivery' })
  assignDelivery(@Payload() data: { id: string; delivery: any }) {
    return this.ordersService.assignDelivery(data.id, data.delivery);
  }

  @MessagePattern({ cmd: 'mark_order_picked_up' })
  markPickedUp(@Payload() data: { id: string; deliveryId?: string }) {
    return this.ordersService.markPickedUp(data.id, data.deliveryId);
  }

  @MessagePattern({ cmd: 'mark_order_delivered' })
  markDelivered(@Payload() id: string) {
    return this.ordersService.markDelivered(id);
  }

  @MessagePattern({ cmd: 'inspect_pickup_qr' })
  inspectPickupQr(@Payload() data: any) {
    return this.ordersService.inspectPickupQr(data.id, data);
  }

  @MessagePattern({ cmd: 'confirm_pickup_qr' })
  confirmPickupQr(@Payload() data: any) {
    return this.ordersService.confirmPickupQr(data.id, data);
  }

  @MessagePattern({ cmd: 'verify_user_delivery_qr' })
  verifyUserDeliveryQr(
    @Payload()
    data: {
      id: string;
      token?: string;
      code?: string;
      deliveryId: string;
    },
  ) {
    return this.ordersService.verifyUserDeliveryQr(
      data.id,
      { token: data.token, code: data.code },
      data.deliveryId,
    );
  }

  @MessagePattern({ cmd: 'record_cash_payment' })
  recordCashPayment(@Payload() data: any) {
    return this.ordersService.recordCashPayment(data.id, data);
  }

  @MessagePattern({ cmd: 'get_business_order_history' })
  getBusinessHistory(@Payload() businessId: string) {
    return this.ordersService.getBusinessHistory(businessId);
  }

  @MessagePattern({ cmd: 'get_order_qr_payment' })
  getOrderQrPayment(@Payload() orderId: string) {
    return this.financeService.getPaymentForOrder(orderId);
  }

  @MessagePattern({ cmd: 'submit_qr_payment_proof' })
  submitQrPaymentProof(@Payload() data: any) {
    return this.financeService.submitPaymentProof(data.orderId, data);
  }

  @MessagePattern({ cmd: 'list_qr_payments' })
  listQrPayments(@Payload() data: any) {
    return this.financeService.listPayments(data?.status, data?.businessId);
  }

  @MessagePattern({ cmd: 'review_qr_payment' })
  reviewQrPayment(@Payload() data: any) {
    return this.financeService.reviewPayment(data.id, data);
  }

  @MessagePattern({ cmd: 'configure_hamui_qr' })
  configureHamuiQr(@Payload() data: any) {
    return this.financeService.configureHamuiQr(data);
  }

  @MessagePattern({ cmd: 'get_active_hamui_qr' })
  getActiveHamuiQr() {
    return this.financeService.getActiveHamuiQr();
  }

  @MessagePattern({ cmd: 'get_hamui_balance' })
  getHamuiBalance(@Payload() data: any) {
    return this.financeService.getBalance(data.ownerType, data.ownerId);
  }

  @MessagePattern({ cmd: 'create_payout_method' })
  createPayoutMethod(@Payload() data: any) {
    return this.financeService.createPayoutMethod(data);
  }

  @MessagePattern({ cmd: 'review_payout_method' })
  reviewPayoutMethod(@Payload() data: any) {
    return this.financeService.reviewPayoutMethod(data.id, data);
  }

  @MessagePattern({ cmd: 'list_payout_methods' })
  listPayoutMethods(@Payload() data: any) {
    return this.financeService.listPayoutMethods(data?.status);
  }

  @MessagePattern({ cmd: 'request_withdrawal' })
  requestWithdrawal(@Payload() data: any) {
    return this.financeService.requestWithdrawal(data);
  }

  @MessagePattern({ cmd: 'list_withdrawals' })
  listWithdrawals(@Payload() data: any) {
    return this.financeService.listWithdrawals(data?.status);
  }

  @MessagePattern({ cmd: 'review_withdrawal' })
  reviewWithdrawal(@Payload() data: any) {
    return this.financeService.reviewWithdrawal(data.id, data);
  }

  @MessagePattern({ cmd: 'open_order_dispute' })
  openOrderDispute(@Payload() data: any) {
    return this.financeService.openDispute(
      data.orderId,
      data.actorId,
      data.reason,
    );
  }

  @MessagePattern({ cmd: 'resolve_order_dispute' })
  resolveOrderDispute(@Payload() data: any) {
    return this.financeService.resolveDispute(
      data.orderId,
      data.actorId,
      data.action,
    );
  }
}
