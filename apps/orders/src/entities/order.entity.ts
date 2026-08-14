import {
  Entity,
  Column,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  ManyToOne,
  Index,
  JoinColumn,
} from 'typeorm';

export enum OrderStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  ON_THE_WAY = 'onTheWay',
  AWAITING_USER_CONFIRMATION = 'awaitingUserConfirmation',
  DELIVERED = 'delivered',
  CANCELLED = 'cancelled',
}

export enum PaymentMethod {
  CASH = 'cash',
  TRANSFER = 'transfer',
}

export enum PaymentStatus {
  PENDING = 'pendiente',
  IN_REVIEW = 'en_revision',
  CONFIRMED = 'confirmado',
  REJECTED = 'rechazado',
  WRONG_AMOUNT = 'monto_incorrecto',
  FAKE_PROOF = 'comprobante_falso',
  DUPLICATE = 'duplicado',
  REFUND_PENDING = 'reembolso_pendiente',
  REFUNDED = 'reembolsado',
  PENDING_CASH = 'pendingCash',
  TRANSFER_PENDING = 'transferPending',
  TRANSFER_PAID_MANUAL = 'transferPaidManual',
  TRANSFER_VERIFIED = 'transferVerified',
  PAID_TO_BUSINESS = 'paidToBusiness',
  PAID_TO_DELIVERY = 'paidToDelivery',
  CANCELLED = 'cancelled',
}

export enum OrderWorkflowStatus {
  CREATED = 'creado',
  WAITING_PAYMENT = 'esperando_pago',
  PAYMENT_IN_REVIEW = 'pago_en_revision',
  PAYMENT_CONFIRMED = 'pago_confirmado',
  BUSINESS_NOTIFIED = 'negocio_notificado',
  PENDING_BUSINESS_CONFIRMATION = 'pendingBusinessConfirmation',
  BUSINESS_CONFIRMED = 'businessConfirmed',
  BUSINESS_REJECTED = 'businessRejected',
  WAITING_DELIVERY_OFFERS = 'waitingDeliveryOffers',
  DELIVERY_OFFER_RECEIVED = 'deliveryOfferReceived',
  PREPARING = 'preparing',
  READY_FOR_PICKUP = 'readyForPickup',
  DELIVERY_ASSIGNED = 'deliveryAssigned',
  PICKED_UP = 'pickedUp',
  ON_THE_WAY = 'onTheWay',
  DELIVERED = 'delivered',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
  IN_DISPUTE = 'en_disputa',
  REFUNDED = 'reembolsado',
}

@Entity('orders')
export class Order {
  @PrimaryColumn()
  id: string;

  @Index({ unique: true })
  @Column({ type: 'uuid', nullable: true })
  quotationRequestId: string | null;

  @Index({ unique: true })
  @Column({ type: 'uuid', nullable: true })
  quotationOfferId: string | null;

  @Column({ type: 'timestamp', nullable: true })
  stockReservedAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  stockReleasedAt: Date | null;

  @Column({ type: 'varchar', nullable: true })
  fulfillmentMethod: 'pickup' | 'delivery' | null;

  @Column({ nullable: true })
  userId: string;

  @Column({ nullable: true })
  userPhone: string;

  @Column({ nullable: true })
  businessId: string;

  @Column({ nullable: true })
  businessName: string;

  @Column({ nullable: true })
  businessAddress: string;

  @Column({ nullable: true })
  businessZone: string;

  @Column({ nullable: true })
  userName: string;

  @Column({
    type: 'enum',
    enum: OrderStatus,
    default: OrderStatus.PENDING,
  })
  status: OrderStatus;

  @Column({
    type: 'enum',
    enum: OrderWorkflowStatus,
    default: OrderWorkflowStatus.PENDING_BUSINESS_CONFIRMATION,
  })
  workflowStatus: OrderWorkflowStatus;

  @Column({
    type: 'enum',
    enum: PaymentMethod,
    nullable: true,
  })
  paymentMethod: PaymentMethod;

  @Column({
    type: 'enum',
    enum: PaymentStatus,
    default: PaymentStatus.PENDING_CASH,
  })
  paymentStatus: PaymentStatus;

  @Column({ type: 'float', nullable: true })
  total: number;

  @Column({ type: 'float', default: 0 })
  deliveryFee: number;

  @Column({ type: 'float', default: 0 })
  subtotal: number;

  @Column({ type: 'float', default: 0 })
  platformCommission: number;

  @Column({ type: 'float', default: 0 })
  discount: number;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  requestedPromotions: Array<{ promotionId: string; quantity: number }>;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  appliedPromotionIds: string[];

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  promotionSnapshot: Array<Record<string, unknown>>;

  @Column({ type: 'text', nullable: true })
  promotionReason: string | null;

  @Column({ type: 'float', default: 0 })
  deliveryFeeOriginal: number;

  @Column({ type: 'float', default: 0 })
  deliveryDiscount: number;

  @Column({ type: 'timestamptz', nullable: true })
  promotionValidatedAt: Date | null;

  @Column({ nullable: true })
  frozenAt: Date;

  @Column({ type: 'float', default: 0 })
  businessPayout: number;

  @Column({ type: 'float', default: 0 })
  deliveryPayout: number;

  @Column({ nullable: true })
  paymentDistributedAt: Date;

  @Column({ type: 'text', nullable: true })
  deliveryAddress: string;

  @Column({ type: 'varchar', nullable: true })
  deliveryZone: string | null;

  @Column({ type: 'float', nullable: true })
  latitude: number;

  @Column({ type: 'float', nullable: true })
  longitude: number;

  @Column({ nullable: true })
  deliveryDriverId: string;

  @Column({ nullable: true })
  deliveryId: string;

  @Column({ type: 'varchar', nullable: true })
  deliveryName: string | null;

  @Column({ type: 'text', nullable: true })
  deliveryPhotoPath: string | null;

  @Column({ type: 'varchar', nullable: true })
  deliveryCompanyId: string | null;

  @Column({ type: 'varchar', nullable: true })
  deliveryCompanyName: string | null;

  @Column({ type: 'varchar', nullable: true })
  deliveryVehicleType: string | null;

  @Column({ type: 'varchar', nullable: true })
  deliveryVehiclePlate: string | null;

  @Column({ default: 'pending' })
  preparationStage: string;

  @Column({ default: 'waitingBusinessConfirmation' })
  verificationStatus: string;

  @Column({ default: false })
  businessConfirmed: boolean;

  @Column({ type: 'float', nullable: true })
  confirmedTotal: number;

  @Column({ type: 'int', nullable: true })
  preparationMinutes: number | null;

  @Column({ nullable: true })
  businessConfirmedAt: Date;

  @Column({ type: 'varchar', nullable: true })
  businessConfirmedBy: string | null;

  @Column({ nullable: true })
  businessRejectedAt: Date;

  @Column({ type: 'varchar', nullable: true })
  businessRejectedBy: string | null;

  @Column({ nullable: true })
  businessRejectionReason: string;

  @Column({ type: 'varchar', nullable: true })
  businessAvailabilityIssue: string | null;

  @Column({ default: 'waitingOffer' })
  trackingStage: string;

  @Column({ nullable: true })
  deliveryPickupQrToken: string;

  @Column({ nullable: true })
  userDeliveryQrToken: string;

  @Column({ nullable: true, unique: true })
  assignmentId: string;

  @Column({ nullable: true })
  deliveryCode: string;

  @Column({ nullable: true })
  pickupVerifiedAt: Date;

  @Column({ nullable: true })
  pickupVerifiedByCashierId: string;

  @Column({ nullable: true })
  pickupVerifiedDeliveryId: string;

  @Column({ nullable: true })
  deliveredVerifiedAt: Date;

  @Column({ nullable: true })
  deliveredVerifiedByDeliveryId: string;

  @Column({ nullable: true })
  completedByUserId: string;

  @Column({ type: 'text', nullable: true })
  notes: string;

  @Column({ type: 'float', nullable: true })
  businessLatitude: number;

  @Column({ type: 'float', nullable: true })
  businessLongitude: number;

  @Column({ type: 'float', nullable: true })
  userLatitude: number;

  @Column({ type: 'float', nullable: true })
  userLongitude: number;

  @Column({ type: 'float', nullable: true })
  deliveryLatitude: number;

  @Column({ type: 'float', nullable: true })
  deliveryLongitude: number;

  @Column({ default: false })
  deliveryLocationEnabled: boolean;

  @Column({ nullable: true })
  deliveryLocationUpdatedAt: Date;

  @OneToMany(() => OrderItem, (item) => item.order, { cascade: true })
  items: OrderItem[];

  @OneToMany(() => DeliveryOffer, (offer) => offer.order, { cascade: true })
  deliveryOffers: DeliveryOffer[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

export enum DeliveryOfferStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  REJECTED = 'rejected',
  WITHDRAWN = 'withdrawn',
}

@Entity('delivery_offers')
@Index(['orderId', 'deliveryId'], { unique: true })
export class DeliveryOffer {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  orderId: string;

  @Column()
  deliveryId: string;

  @Column({ type: 'varchar', nullable: true })
  deliveryName: string | null;

  @Column({ type: 'text', nullable: true })
  deliveryPhotoPath: string | null;

  @Column({ type: 'varchar', nullable: true })
  deliveryCompanyId: string | null;

  @Column({ type: 'varchar', nullable: true })
  deliveryCompanyName: string | null;

  @Column({ type: 'varchar', nullable: true })
  deliveryVehicleType: string | null;

  @Column({ type: 'varchar', nullable: true })
  deliveryVehiclePlate: string | null;

  @Column({ type: 'float' })
  amount: number;

  @Column({ type: 'text', default: '' })
  note: string;

  @Column({
    type: 'enum',
    enum: DeliveryOfferStatus,
    default: DeliveryOfferStatus.PENDING,
  })
  status: DeliveryOfferStatus;

  @ManyToOne(() => Order, (order) => order.deliveryOffers, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'orderId' })
  order: Order;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

export enum BusinessPaymentRecordType {
  CASH = 'cash',
  DIGITAL = 'digital',
  TRANSFER = 'transfer',
}

@Entity('business_payment_records')
@Index(['orderId', 'recordType'], { unique: true })
export class BusinessPaymentRecord {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  orderId: string;

  @Column()
  businessId: string;

  @Column({ nullable: true })
  cashierId: string;

  @Column({ nullable: true })
  deliveryId: string;

  @Column({ nullable: true })
  shiftId: string;

  @Column({ type: 'float' })
  amount: number;

  @Column({ type: 'enum', enum: BusinessPaymentRecordType })
  recordType: BusinessPaymentRecordType;

  @Column({ default: 'received' })
  status: string;

  @Column({ type: 'float', default: 0 })
  platformCommission: number;

  @Column({ type: 'float', default: 0 })
  businessAmount: number;

  @Column({ type: 'float', default: 0 })
  deliveryAmount: number;

  @CreateDateColumn()
  receivedAt: Date;
}

@Entity('order_events')
export class OrderEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  orderId: string;

  @Column()
  businessId: string;

  @Column()
  actionType: string;

  @Column({ nullable: true })
  workflowStatus: string;

  @Column({ nullable: true })
  cashierId: string;

  @Column({ nullable: true })
  deliveryId: string;

  @Column({ nullable: true })
  userId: string;

  @Column({ nullable: true })
  shiftId: string;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, any>;

  @CreateDateColumn()
  timestamp: Date;
}

@Entity('order_items')
export class OrderItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', nullable: true })
  productId: string | null;

  @Column({ type: 'varchar', nullable: true })
  sourceQuotationOfferId: string | null;

  @Column()
  productName: string;

  @Column({ type: 'float' })
  price: number;

  @Column({ type: 'float' })
  quantity: number;

  @Column({ type: 'text', nullable: true })
  notes: string;

  @ManyToOne(() => Order, (order) => order.items)
  order: Order;
}
