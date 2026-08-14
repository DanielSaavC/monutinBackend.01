import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  OneToMany,
  ManyToOne,
} from 'typeorm';

export enum DeliveryVehicleType {
  MOTORCYCLE = 'motorcycle',
  BICYCLE = 'bicycle',
  CAR = 'car',
  WALKING = 'walking',
  OTHER = 'other',
}

export enum DeliveryDriverStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
  BLOCKED = 'blocked',
  REJECTED = 'rejected',
  REMOVED = 'removed',
}

export enum DeliveryCompanyPaymentStatus {
  PAID = 'paid',
  PENDING = 'pending',
  EXPIRED = 'expired',
}

@Entity('delivery_companies')
export class DeliveryCompany {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ nullable: true })
  ownerUserId: string;

  @Column()
  companyName: string;

  @Column()
  ownerName: string;

  @Column()
  phone: string;

  @Column()
  email: string;

  @Column()
  address: string;

  @Column()
  zone: string;

  @Column()
  documentNumber: string;

  @Column({ type: 'text', nullable: true })
  logoPath: string;

  @Column({
    type: 'enum',
    enum: DeliveryCompanyPaymentStatus,
    default: DeliveryCompanyPaymentStatus.PENDING,
  })
  paymentStatus: DeliveryCompanyPaymentStatus;

  @Column({ default: 'monthly' })
  planId: string;

  @Column({ type: 'float', default: 100 })
  monthlyFee: number;

  @Column({ type: 'date', nullable: true })
  paymentDueDate: Date;

  @Column({ type: 'date', nullable: true })
  lastPaymentDate: Date;

  @Column({ default: true })
  isActive: boolean;

  @Column({ default: false })
  isBlocked: boolean;

  @Column({ type: 'float', default: -17.3972 })
  latitude: number;

  @Column({ type: 'float', default: -66.1568 })
  longitude: number;

  @OneToMany(() => DeliveryDriver, (driver) => driver.company)
  drivers: DeliveryDriver[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('delivery_drivers')
export class DeliveryDriver {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ nullable: true })
  userId: string;

  @Column({ nullable: true, unique: true })
  username: string;

  @Column()
  firstName: string;

  @Column()
  lastName: string;

  @Column()
  phone: string;

  @Column()
  email: string;

  @Column()
  documentNumber: string;

  @Column({ type: 'text', nullable: true })
  profilePhotoPath: string;

  @Column({
    type: 'enum',
    enum: DeliveryVehicleType,
    default: DeliveryVehicleType.MOTORCYCLE,
  })
  vehicleType: DeliveryVehicleType;

  @Column({ default: '' })
  vehiclePlate: string;

  @Column({
    type: 'enum',
    enum: DeliveryDriverStatus,
    default: DeliveryDriverStatus.ACTIVE,
  })
  status: DeliveryDriverStatus;

  @Column({ default: true })
  isActive: boolean;

  @Column({ default: false })
  isAvailable: boolean;

  @Column({ default: true })
  isVerified: boolean;

  @Column({ default: false })
  isConnected: boolean;

  @Column({ default: false })
  isBlocked: boolean;

  @Column({ nullable: true })
  zone: string;

  @Column({ type: 'float', nullable: true })
  latitude: number;

  @Column({ type: 'float', nullable: true })
  longitude: number;

  @Column({ nullable: true })
  locationUpdatedAt: Date;

  @Column({ nullable: true })
  lastSeenAt: Date;

  @ManyToOne(() => DeliveryCompany, (company) => company.drivers, {
    nullable: true,
  })
  company: DeliveryCompany;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
