import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum UserRole {
  ADMIN = 'admin',
  USER = 'user',
  BUSINESS = 'business',
  CASHIER = 'cashier',
  DELIVERY_COMPANY = 'deliveryCompany',
  DELIVERY = 'delivery',
}

export enum BusinessAccountKind {
  RESTAURANT = 'restaurant',
  OTHER = 'other',
}

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  username: string;

  @Column()
  password: string;

  @Column({
    type: 'enum',
    enum: UserRole,
    array: true,
    default: [UserRole.USER],
  })
  roles: UserRole[];

  @Column()
  firstName: string;

  @Column({ default: '' })
  lastName: string;

  @Column({ default: '' })
  phone: string;

  @Column({ unique: true })
  email: string;

  @Column({ type: 'date', default: '2000-01-01' })
  birthDate: string;

  @Column({ nullable: true })
  zoneId: string | null;

  @Column({ nullable: true })
  profilePhotoPath: string;

  @Column({ default: false })
  canWorkAsDelivery: boolean;

  @Column({ nullable: true })
  deliveryCompanyId: string;

  @Column({ nullable: true })
  deliveryCompanyName: string;

  @Column('simple-array', { nullable: true })
  businessIds: string[];

  @Column({ nullable: true })
  businessId: string;

  @Column({ nullable: true })
  cashierId: string;

  @Column({ nullable: true })
  deliveryId: string;

  @Column({ default: true })
  isActive: boolean;

  @Column({ default: false })
  mustChangePassword: boolean;

  @Column({
    type: 'enum',
    enum: BusinessAccountKind,
    nullable: true,
  })
  businessKind: BusinessAccountKind;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
