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
} from 'typeorm';
import { Business } from '../../entities/business.entity';

@Entity('business_type_definitions')
export class BusinessTypeDefinition {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column() code: string;
  @Column() name: string;
  @Column({ default: 'store' }) iconKey: string;
  @Column({ default: 100 }) displayOrder: number;
  @Column({ default: true }) isActive: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('global_products')
@Index(['normalizedName', 'brand'])
@Index(['categoryId', 'status'])
export class GlobalProduct {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true })
  @Column({ type: 'varchar', nullable: true })
  sourceKey: string | null;
  @Column() normalizedName: string;
  @Column() name: string;
  @Column({ default: '' }) commercialName: string;
  @Column({ default: '' }) brand: string;
  @Column({ type: 'text', default: '' }) description: string;
  @Column({ type: 'varchar', nullable: true }) categoryId: string | null;
  @Column({ type: 'varchar', nullable: true }) subcategoryId: string | null;
  @Column({ type: 'varchar', nullable: true }) categoryName: string | null;
  @Column({ type: 'varchar', nullable: true }) subcategoryName: string | null;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) images: string[];
  @Column({ default: '' }) presentation: string;
  @Column({ default: 'unit' }) unit: string;
  @Column({ type: 'varchar', nullable: true }) measure: string | null;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) keywords: string[];
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) synonyms: string[];
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  technicalAttributes: Record<string, unknown>;
  @Index() @Column({ default: 'pending' }) status: string;
  @Column({ type: 'varchar', nullable: true }) createdByUserId: string | null;
  @Column({ type: 'varchar', nullable: true }) reviewedByUserId: string | null;
  @Column({ type: 'timestamp', nullable: true }) reviewedAt: Date | null;
  @Column({ default: true }) isActive: boolean;
  @OneToMany(() => ProductCode, (code) => code.product) codes: ProductCode[];
  @OneToMany(() => BusinessInventoryItem, (item) => item.product)
  inventoryItems: BusinessInventoryItem[];
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('product_codes')
@Index('ux_product_codes_normalized_active', ['normalizedCode'], {
  unique: true,
  where: '"isActive" = true',
})
export class ProductCode {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() globalProductId: string;
  @ManyToOne(() => GlobalProduct, (product) => product.codes, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'globalProductId' })
  product: GlobalProduct;
  @Column() normalizedCode: string;
  @Column() codeType: string;
  @Column({ default: true }) isPrimary: boolean;
  @Column({ default: true }) isActive: boolean;
  @Column({ type: 'varchar', nullable: true }) createdByUserId: string | null;
  @CreateDateColumn() createdAt: Date;
}

@Entity('business_inventory_items')
@Index(['businessId', 'globalProductId'], { unique: true })
@Index(['businessId', 'isActive', 'availability'])
@Index(['globalProductId', 'isActive', 'availability'])
export class BusinessInventoryItem {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() businessId: string;
  @ManyToOne(() => Business, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'businessId' })
  business: Business;
  @Column() globalProductId: string;
  @ManyToOne(() => GlobalProduct, (product) => product.inventoryItems, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'globalProductId' })
  product: GlobalProduct;
  @Index()
  @Column({ type: 'uuid', nullable: true })
  legacyProductId: string | null;
  @Column({ type: 'varchar', nullable: true }) sku: string | null;
  @Column({ type: 'float' }) price: number;
  @Column({ type: 'float', nullable: true }) previousPrice: number | null;
  @Column({ default: 'BOB' }) currency: string;
  @Column({ type: 'float', nullable: true }) stock: number | null;
  @Column({ default: 'available' }) availability: string;
  @Column({ default: 'unit' }) saleUnit: string;
  @Column({ type: 'varchar', nullable: true }) promotion: string | null;
  @Column({ default: 0 }) preparationMinutes: number;
  @Column({ default: true }) pickupAvailable: boolean;
  @Column({ default: true }) deliveryAvailable: boolean;
  @Column({ type: 'varchar', nullable: true }) businessImageUrl: string | null;
  @Column({ default: true }) isActive: boolean;
  @Column({ type: 'varchar', nullable: true }) createdByUserId: string | null;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('catalog_images')
@Index(['ownerType', 'ownerId', 'sortOrder'])
@Index(['sha256'])
export class CatalogImage {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column()
  ownerType: 'global_product' | 'business_inventory' | 'business_offer';
  @Column() ownerId: string;
  @Column() storageKey: string;
  @Column() thumbnailKey: string;
  @Column() sha256: string;
  @Column({ default: 'image/jpeg' }) mimeType: string;
  @Column({ type: 'int' }) byteSize: number;
  @Column({ type: 'int', nullable: true }) width: number | null;
  @Column({ type: 'int', nullable: true }) height: number | null;
  @Column({ default: 0 }) sortOrder: number;
  @Column({ default: false }) isPrimary: boolean;
  @Column({ type: 'varchar', nullable: true }) uploadedByUserId: string | null;
  @CreateDateColumn() createdAt: Date;
}

@Entity('vehicle_brands')
export class VehicleBrand {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column() code: string;
  @Column() name: string;
  @Column({ default: 100 }) sortOrder: number;
  @Column({ default: true }) isActive: boolean;
  @OneToMany(() => VehicleModel, (model) => model.brand) models: VehicleModel[];
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('vehicle_models')
@Index(['brandId', 'normalizedName'], { unique: true })
export class VehicleModel {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() brandId: string;
  @ManyToOne(() => VehicleBrand, (brand) => brand.models, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'brandId' })
  brand: VehicleBrand;
  @Column() name: string;
  @Column() normalizedName: string;
  @Column({ default: 100 }) sortOrder: number;
  @Column({ default: true }) isActive: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('catalog_options')
@Index(['catalogType', 'code'], { unique: true })
@Index(['catalogType', 'parentCode', 'sortOrder'])
export class CatalogOption {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() catalogType: string;
  @Column() code: string;
  @Column() label: string;
  @Column({ type: 'varchar', nullable: true }) parentCode: string | null;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata: Record<string, unknown>;
  @Column({ default: 100 }) sortOrder: number;
  @Column({ default: true }) isActive: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('business_specialties')
@Index(['businessId', 'areaCode'], { unique: true })
export class BusinessSpecialty {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() businessId: string;
  @ManyToOne(() => Business, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'businessId' })
  business: Business;
  @Column({ default: 'REPAIRS_TOOLS' }) businessTypeCode: string;
  @Column() areaCode: string;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  vehicleTypes: string[];
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) fuels: string[];
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) brandIds: string[];
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) modelIds: string[];
  @Column({ type: 'int', nullable: true }) yearMin: number | null;
  @Column({ type: 'int', nullable: true }) yearMax: number | null;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) conditions: string[];
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  productCategories: string[];
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) toolTypes: string[];
  @Column({ type: 'float', default: 10 }) coverageRadiusKm: number;
  @Column({ default: true }) pickupAvailable: boolean;
  @Column({ default: true }) deliveryAvailable: boolean;
  @Column({ default: true }) isActive: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('quotation_business_match_diagnostics')
@Index(['requestId', 'businessId'], { unique: true })
export class QuotationBusinessMatchDiagnostic {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() requestId: string;
  @Column() businessId: string;
  @Column() included: boolean;
  @Column({ type: 'float', default: 0 }) score: number;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) reasons: string[];
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) exclusions: string[];
  @Column({ type: 'float', nullable: true }) distanceKm: number | null;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('catalog_audit_events')
@Index(['entityType', 'entityId', 'createdAt'])
export class CatalogAuditEvent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() entityType: string;
  @Column() entityId: string;
  @Column() action: string;
  @Column() actorId: string;
  @Column() actorRole: string;
  @Column({ type: 'jsonb', nullable: true }) metadata: Record<
    string,
    unknown
  > | null;
  @CreateDateColumn() createdAt: Date;
}

export const CATALOG_ENTITIES = [
  BusinessTypeDefinition,
  GlobalProduct,
  ProductCode,
  BusinessInventoryItem,
  CatalogImage,
  VehicleBrand,
  VehicleModel,
  CatalogOption,
  BusinessSpecialty,
  QuotationBusinessMatchDiagnostic,
  CatalogAuditEvent,
];
