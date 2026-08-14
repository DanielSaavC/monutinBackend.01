import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { Business } from '../../entities/business.entity';

export enum PromotionType {
  FREE_DELIVERY = 'free_delivery',
  DISCOUNT = 'discount',
  POPULAR_COMBO = 'popular_combo',
  DAILY_DEAL = 'daily_deal',
}

export enum PromotionStatus {
  DRAFT = 'draft',
  SCHEDULED = 'scheduled',
  ACTIVE = 'active',
  PAUSED = 'paused',
  EXPIRED = 'expired',
  ENDED = 'ended',
}

export enum PromotionScope {
  ORDER = 'order',
  PRODUCT = 'product',
  CATEGORY = 'category',
  COMBO = 'combo',
}

export enum PromotionDiscountMethod {
  PERCENTAGE = 'percentage',
  FIXED = 'fixed',
  FIXED_PRICE = 'fixed_price',
}

export enum PromotionProductRole {
  ELIGIBLE = 'eligible',
  COMBO_ITEM = 'combo_item',
}

export enum PromotionUsageStatus {
  RESERVED = 'reserved',
  REDEEMED = 'redeemed',
  RELEASED = 'released',
  REJECTED = 'rejected',
}

@Entity('promotions')
@Index(['businessId', 'status', 'startsAt', 'endsAt'])
@Index(['type', 'status', 'startsAt', 'endsAt'])
@Index(['status', 'endsAt'])
export class Promotion {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  businessId: string;

  @ManyToOne(() => Business, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @Column({ type: 'enum', enum: PromotionType })
  type: PromotionType;

  @Column({
    type: 'enum',
    enum: PromotionStatus,
    default: PromotionStatus.DRAFT,
  })
  status: PromotionStatus;

  @Column({ type: 'enum', enum: PromotionScope })
  scope: PromotionScope;

  @Column({
    type: 'enum',
    enum: PromotionDiscountMethod,
    nullable: true,
  })
  discountMethod: PromotionDiscountMethod | null;

  @Column({ length: 180 })
  name: string;

  @Column({ type: 'text', default: '' })
  description: string;

  @Column({ type: 'text', default: '' })
  terms: string;

  @Column({ type: 'text', nullable: true })
  imageUrl: string | null;

  @Column({ type: 'float', nullable: true })
  originalPrice: number | null;

  @Column({ type: 'float', nullable: true })
  promotionalPrice: number | null;

  @Column({ type: 'float', nullable: true })
  discountPercent: number | null;

  @Column({ type: 'float', nullable: true })
  discountAmount: number | null;

  @Column({ type: 'float', default: 0 })
  minPurchase: number;

  @Column({ type: 'float', nullable: true })
  maxDiscount: number | null;

  @Column({ type: 'int', nullable: true })
  stock: number | null;

  @Column({ type: 'int', nullable: true })
  useLimit: number | null;

  @Column({ type: 'int', nullable: true })
  perCustomerLimit: number | null;

  @Column({ type: 'float', nullable: true })
  deliveryRadiusKm: number | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  deliveryZones: string[];

  @Column({ type: 'jsonb', default: () => "'[0,1,2,3,4,5,6]'::jsonb" })
  daysOfWeek: number[];

  @Column({ type: 'time', nullable: true })
  dailyStartTime: string | null;

  @Column({ type: 'time', nullable: true })
  dailyEndTime: string | null;

  @Column({ type: 'timestamptz' })
  startsAt: Date;

  @Column({ type: 'timestamptz' })
  endsAt: Date;

  @Column({ default: false })
  isStackable: boolean;

  @Column({ default: false })
  allowWithFreeDelivery: boolean;

  @Column({ default: true })
  autoApply: boolean;

  @Column({ default: false })
  isFeatured: boolean;

  @Column({ type: 'float', default: 0 })
  popularityScore: number;

  @Column({ default: 'created' })
  popularitySource: 'created' | 'featured' | 'metrics';

  @Column({ type: 'varchar', nullable: true })
  createdByUserId: string | null;

  @VersionColumn()
  version: number;

  @OneToMany(() => PromotionProduct, (product) => product.promotion, {
    cascade: true,
  })
  products: PromotionProduct[];

  @OneToMany(() => PromotionBranch, (branch) => branch.promotion, {
    cascade: true,
  })
  branches: PromotionBranch[];

  @OneToMany(() => PromotionCondition, (condition) => condition.promotion, {
    cascade: true,
  })
  conditions: PromotionCondition[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('promotion_products')
@Index(['promotionId', 'productId', 'role'], { unique: true })
@Index(['productId', 'promotionId'])
export class PromotionProduct {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  promotionId: string;

  @ManyToOne(() => Promotion, (promotion) => promotion.products, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'promotionId' })
  promotion: Promotion;

  @Column({ type: 'uuid' })
  productId: string;

  @Column({ type: 'float', default: 1 })
  quantity: number;

  @Column({
    type: 'enum',
    enum: PromotionProductRole,
    default: PromotionProductRole.ELIGIBLE,
  })
  role: PromotionProductRole;

  @Column({ type: 'float' })
  unitPriceSnapshot: number;

  @Column({ length: 180 })
  productNameSnapshot: string;

  @Column({ type: 'text', nullable: true })
  imageUrlSnapshot: string | null;
}

@Entity('promotion_branches')
@Index(['promotionId', 'branchId'], { unique: true })
@Index(['branchId', 'promotionId'])
export class PromotionBranch {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  promotionId: string;

  @ManyToOne(() => Promotion, (promotion) => promotion.branches, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'promotionId' })
  promotion: Promotion;

  @Column({ type: 'uuid' })
  branchId: string;
}

@Entity('promotion_conditions')
@Index(['promotionId', 'conditionKey'])
export class PromotionCondition {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  promotionId: string;

  @ManyToOne(() => Promotion, (promotion) => promotion.conditions, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'promotionId' })
  promotion: Promotion;

  @Column({ length: 80 })
  conditionKey: string;

  @Column({ length: 24, default: 'eq' })
  operator: string;

  @Column({ type: 'jsonb' })
  value: unknown;
}

@Entity('promotion_usages')
@Index(['promotionId', 'orderId'], { unique: true })
@Index(['promotionId', 'status', 'createdAt'])
@Index(['promotionId', 'userId', 'status'])
@Index(['orderId', 'status'])
export class PromotionUsage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  promotionId: string;

  @ManyToOne(() => Promotion, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'promotionId' })
  promotion: Promotion;

  @Column({ type: 'varchar' })
  orderId: string;

  @Column({ type: 'varchar' })
  userId: string;

  @Column({ type: 'int', default: 1 })
  quantity: number;

  @Column({ type: 'float', default: 0 })
  productDiscount: number;

  @Column({ type: 'float', default: 0 })
  deliveryDiscount: number;

  @Column({ type: 'float', default: 0 })
  orderSubtotal: number;

  @Column({
    type: 'enum',
    enum: PromotionUsageStatus,
    default: PromotionUsageStatus.RESERVED,
  })
  status: PromotionUsageStatus;

  @Column({ type: 'timestamptz', nullable: true })
  redeemedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

export const PROMOTION_ENTITIES = [
  Promotion,
  PromotionProduct,
  PromotionBranch,
  PromotionCondition,
  PromotionUsage,
];
