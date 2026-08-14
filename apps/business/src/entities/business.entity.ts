import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  ManyToOne,
  JoinColumn,
  DeleteDateColumn,
  Index,
} from 'typeorm';

export enum CashierMode {
  SINGLE = 'single',
  MULTI = 'multi',
}

export enum BusinessPaymentStatus {
  PAID = 'paid',
  UNPAID = 'unpaid',
}

@Entity('businesses')
export class Business {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column('simple-array', { nullable: true })
  ownerUserIds: string[];

  @Column()
  name: string;

  @Column()
  category: string;

  @Index()
  @Column({ type: 'varchar', nullable: true })
  businessTypeCode: string | null;

  @Column({ type: 'text' })
  description: string;

  @Column()
  address: string;

  @Column()
  zone: string;

  @Column({ default: '30-45 min' })
  deliveryTime: string;

  @Column({ default: '25 min' })
  preparationTime: string;

  @Column({ type: 'float', default: 0 })
  rating: number;

  @Column({ type: 'float' })
  latitude: number;

  @Column({ type: 'float' })
  longitude: number;

  @Column({ default: false })
  isOpen: boolean;

  @Column({ default: true })
  acceptsRequests: boolean;

  @Column({ default: false })
  usesMenuOverride: boolean;

  @Column({ default: true })
  isActive: boolean;

  @Column({ default: true })
  isApproved: boolean;

  @Column({ default: false })
  isPharmacyAuthorized: boolean;

  @Column({ default: 'other' })
  iconKey: string;

  @Column({ type: 'text', nullable: true })
  imageUrl: string;

  @Column({ type: 'text', default: '' })
  mainImagePath: string;

  @Column({ type: 'text', default: '' })
  referenceImagePath: string;

  @Column({ type: 'varchar', length: 80, default: 'America/La_Paz' })
  timezone: string;

  @Column({
    type: 'enum',
    enum: BusinessPaymentStatus,
    default: BusinessPaymentStatus.UNPAID,
  })
  paymentStatus: BusinessPaymentStatus;

  @Column({ type: 'float', default: 0 })
  monthlyBaseFee: number;

  @Column({ type: 'float', default: 0 })
  monthlyAddonsFee: number;

  @Column({ type: 'int', nullable: true, default: null })
  productLimit: number | null;

  @Column({
    type: 'enum',
    enum: CashierMode,
    default: CashierMode.SINGLE,
  })
  cashierMode: CashierMode;

  @OneToMany(() => Product, (product) => product.business)
  products: Product[];

  @OneToMany(() => BusinessSchedule, (schedule) => schedule.business)
  schedules: BusinessSchedule[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('categories')
export class Category {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', nullable: true })
  code: string | null;

  @Index()
  @Column({ type: 'uuid', nullable: true })
  parentId: string | null;

  @Column({ default: 0 })
  level: number;

  @Index()
  @Column({ type: 'varchar', nullable: true })
  businessTypeCode: string | null;

  @Column({ default: 'category' })
  iconKey: string;

  @Column({ default: 100 })
  sortOrder: number;

  @Column({ default: true })
  isActive: boolean;

  @Column({ default: true })
  allowPhoto: boolean;

  @Column({ default: true })
  allowCode: boolean;

  @Column({ default: true })
  generatesQuotation: boolean;

  @Column({ type: 'text', nullable: true })
  imageUrl: string;

  @OneToMany(() => Product, (product) => product.category)
  products: Product[];
}

@Entity('products')
export class Product {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Column({ type: 'text' })
  description: string;

  @Column({ type: 'float' })
  price: number;

  @Column({ type: 'text', nullable: true })
  imageUrl: string;

  @Column({ default: '' })
  businessType: string;

  @Column({ default: '' })
  categoryName: string;

  @Column({ default: '' })
  subcategoryName: string;

  @Index()
  @Column({ type: 'varchar', nullable: true })
  barcode: string | null;

  @Column({ default: '' })
  brand: string;

  @Column({ default: '' })
  model: string;

  @Index()
  @Column({ type: 'varchar', nullable: true })
  partNumber: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  keywords: string[];

  @Column({ type: 'int', nullable: true })
  stock: number | null;

  @Column({ default: true })
  isAvailable: boolean;

  @Column({ default: true })
  isActive: boolean;

  @ManyToOne(() => Business, (business) => business.products)
  business: Business;

  @ManyToOne(() => Category, (category) => category.products)
  category: Category;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('business_schedules')
@Index(['businessId', 'branchId', 'specialDate'])
@Index(['businessId', 'branchId', 'dayOfWeek'])
export class BusinessSchedule {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  businessId: string;

  @Column({ type: 'uuid', nullable: true })
  branchId: string | null;

  @Column({ type: 'int', nullable: true })
  dayOfWeek: number | null; // 0-6 (Sunday-Saturday)

  @Column({ type: 'time', nullable: true })
  openTime: string | null; // HH:mm

  @Column({ type: 'time', nullable: true })
  closeTime: string | null; // HH:mm

  @Column({ default: true })
  isOpen: boolean;

  @Column({ default: false })
  is24Hours: boolean;

  @Column({ type: 'varchar', length: 80, default: 'America/La_Paz' })
  timezone: string;

  @Column({ type: 'date', nullable: true })
  specialDate: string | null;

  @Column({ default: false })
  closedOverride: boolean;

  @ManyToOne(() => Business, (business) => business.schedules, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

export enum BusinessStaffRole {
  CASHIER = 'cashier',
  MANAGER = 'manager',
  SUPERVISOR = 'supervisor',
}

export enum BusinessStaffStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

@Entity('business_staff')
export class BusinessStaff {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  businessId: string;

  @Column({ unique: true })
  userId: string;

  @Column()
  name: string;

  @Column({ default: '' })
  phone: string;

  @Column()
  email: string;

  @Column({ unique: true })
  username: string;

  @Column({
    type: 'enum',
    enum: BusinessStaffRole,
    default: BusinessStaffRole.CASHIER,
  })
  role: BusinessStaffRole;

  @Column({
    type: 'enum',
    enum: BusinessStaffStatus,
    default: BusinessStaffStatus.ACTIVE,
  })
  status: BusinessStaffStatus;

  @Column({ nullable: true })
  shift: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date;
}

export enum CashierShiftStatus {
  SCHEDULED = 'scheduled',
  ACTIVE = 'active',
  PAUSED = 'paused',
  ENDED = 'ended',
  EXPIRED = 'expired',
  FORCE_CLOSED = 'forceClosed',
  OUT_OF_SERVICE = 'outOfService',
}

@Entity('cashier_shifts')
@Index(['businessId', 'cashierId', 'status'])
export class CashierShift {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  businessId: string;

  @Column()
  cashierId: string;

  @Column()
  cashierName: string;

  @Column({ type: 'enum', enum: CashierShiftStatus })
  status: CashierShiftStatus;

  @Column()
  scheduledStartAt: Date;

  @Column()
  scheduledEndAt: Date;

  @Column({ nullable: true })
  startedAt: Date;

  @Column({ nullable: true })
  endedAt: Date;

  @Column({ nullable: true })
  endedBy: string;

  @Column({ nullable: true })
  endReason: string;

  @Column({ default: false })
  partnerAuthorized: boolean;

  @Column({ nullable: true })
  extensionRequestedAt: Date;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('cashier_shift_events')
export class CashierShiftEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  businessId: string;

  @Column()
  cashierId: string;

  @Column({ nullable: true })
  shiftId: string;

  @Column()
  actionType: string;

  @Column({ nullable: true })
  orderId: string;

  @Column({ default: true })
  withinSchedule: boolean;

  @Column({ default: false })
  partnerAuthorized: boolean;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, any>;

  @CreateDateColumn()
  timestamp: Date;
}
