import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

export enum VisualAnalysisStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  LOW_CONFIDENCE = 'low_confidence',
  FAILED = 'failed',
  BLOCKED = 'blocked',
}

export enum QuotationRequestStatus {
  DRAFT = 'draft',
  ANALYZING = 'analyzing',
  NEEDS_CONFIRMATION = 'needs_confirmation',
  PUBLISHED = 'published',
  RECEIVING_OFFERS = 'receiving_offers',
  OFFER_SELECTED = 'offer_selected',
  CONVERTING_TO_ORDER = 'converting_to_order',
  CONVERTED_TO_ORDER = 'converted_to_order',
  UNMATCHED = 'unmatched',
  UNDER_ADMIN_REVIEW = 'under_admin_review',
  EXPIRED = 'expired',
  CANCELLED = 'cancelled',
  BLOCKED = 'blocked',
}

export enum QuotationRecipientStatus {
  NEW = 'new',
  VIEWED = 'viewed',
  RESPONDED = 'responded',
  UNAVAILABLE = 'unavailable',
  REPORTED = 'reported',
  CLOSED = 'closed',
}

export enum BusinessQuotationStatus {
  DRAFT = 'draft',
  PUBLISHED = 'published',
  ACCEPTED = 'accepted',
  NOT_SELECTED = 'not_selected',
  WITHDRAWN = 'withdrawn',
  EXPIRED = 'expired',
}

export enum UncoveredDemandStatus {
  NEW = 'new',
  REVIEWING = 'reviewing',
  ASSIGNED = 'assigned',
  REJECTED = 'rejected',
  RESOLVED = 'resolved',
}

@Entity('visual_recognition_analyses')
@Index(['customerId', 'createdAt'])
@Index(['customerId', 'cacheKey', 'status'])
export class VisualRecognitionAnalysis {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column()
  customerId: string;

  @Index()
  @Column({ type: 'enum', enum: VisualAnalysisStatus })
  status: VisualAnalysisStatus;

  @Column({ default: 'disabled' })
  provider: string;

  @Column({ nullable: true })
  cacheKey: string;

  @Column({ type: 'jsonb', nullable: true })
  localBarcode: Record<string, unknown> | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  localTexts: Array<Record<string, unknown>>;

  @Column({ type: 'jsonb', nullable: true })
  normalizedResult: Record<string, unknown> | null;

  @Column({ type: 'jsonb', nullable: true })
  confirmedResult: Record<string, unknown> | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  warnings: string[];

  @Column({ default: false })
  allowWebDetection: boolean;

  @Column({ default: false })
  consentConfirmed: boolean;

  @Column({ default: 0 })
  attempts: number;

  @Column({ nullable: true })
  processingTimeMs: number;

  @Column({ nullable: true })
  errorCode: string;

  @Column({ nullable: true })
  expiresAt: Date;

  @OneToMany(() => VisualRecognitionImage, (image) => image.analysis, {
    cascade: true,
  })
  images: VisualRecognitionImage[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date;
}

@Entity('visual_recognition_images')
@Index(['analysisId', 'sortOrder'], { unique: true })
@Index(['sha256'])
export class VisualRecognitionImage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  analysisId: string;

  @ManyToOne(() => VisualRecognitionAnalysis, (analysis) => analysis.images, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'analysisId' })
  analysis: VisualRecognitionAnalysis;

  @Column()
  storageKey: string;

  @Column()
  thumbnailKey: string;

  @Column()
  sha256: string;

  @Column()
  mimeType: string;

  @Column()
  byteSize: number;

  @Column({ nullable: true })
  width: number;

  @Column({ nullable: true })
  height: number;

  @Column({ default: 0 })
  sortOrder: number;

  @Column({ default: false })
  isPrimary: boolean;

  @CreateDateColumn()
  createdAt: Date;
}

@Entity('recognition_keyword_rules')
@Index(['normalizedText', 'source', 'language'])
export class RecognitionKeywordRule {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() text: string;
  @Column() normalizedText: string;
  @Column({ default: 'es' }) language: string;
  @Column({ nullable: true }) categoryId: string;
  @Column({ nullable: true }) categoryName: string;
  @Column({ nullable: true }) subcategoryId: string;
  @Column({ nullable: true }) subcategoryName: string;
  @Column({ default: 'any' }) source: string;
  @Column({ type: 'float', default: 0.4 }) weight: number;
  @Column({ type: 'float', default: 0 }) minimumConfidence: number;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  excludedWords: string[];
  @Column({ default: true }) isActive: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
  @DeleteDateColumn({ nullable: true }) deletedAt: Date;
}

@Entity('category_recognition_aliases')
@Index(['normalizedAlias', 'language'])
export class CategoryRecognitionAlias {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() alias: string;
  @Column() normalizedAlias: string;
  @Column({ default: 'es' }) language: string;
  @Column({ nullable: true }) categoryId: string;
  @Column() categoryName: string;
  @Column({ nullable: true }) subcategoryId: string;
  @Column({ nullable: true }) subcategoryName: string;
  @Column({ type: 'float', default: 0.35 }) weight: number;
  @Column({ default: true }) isActive: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
  @DeleteDateColumn({ nullable: true }) deletedAt: Date;
}

@Entity('recognition_exclusion_rules')
@Index(['normalizedText', 'source'])
export class RecognitionExclusionRule {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() text: string;
  @Column() normalizedText: string;
  @Column({ default: 'any' }) source: string;
  @Column({ default: 'review' }) action: string;
  @Column({ nullable: true }) categoryId: string;
  @Column({ default: true }) isActive: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
  @DeleteDateColumn({ nullable: true }) deletedAt: Date;
}

@Entity('dynamic_category_fields')
@Index(['categoryId', 'subcategoryId', 'sortOrder'])
export class DynamicCategoryField {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ nullable: true }) categoryId: string;
  @Column({ nullable: true }) subcategoryId: string;
  @Column() fieldKey: string;
  @Column() label: string;
  @Column() fieldType: string;
  @Column({ default: false }) required: boolean;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) options: unknown[];
  @Column({ nullable: true }) maxLength: number;
  @Column({ type: 'float', nullable: true }) minValue: number;
  @Column({ type: 'float', nullable: true }) maxValue: number;
  @Column({ nullable: true }) unit: string;
  @Column({ default: 0 }) sortOrder: number;
  @Column({ type: 'text', nullable: true }) helpText: string;
  @Column({ nullable: true }) allowedRegex: string;
  @Column({ default: true }) visible: boolean;
  @Column({ type: 'jsonb', nullable: true }) dependencies: Record<
    string,
    unknown
  >;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
  @DeleteDateColumn({ nullable: true }) deletedAt: Date;
}

@Entity('quotation_requests')
@Index(['customerId', 'status', 'createdAt'])
@Index(['categoryId', 'status', 'expiresAt'])
@Index(['approximateZone', 'status'])
export class QuotationRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() customerId: string;
  @Column({ nullable: true }) analysisId: string;
  @Index()
  @Column({ type: 'uuid', nullable: true })
  globalProductId: string | null;
  @Column({ type: 'enum', enum: QuotationRequestStatus })
  status: QuotationRequestStatus;
  @Column({ type: 'jsonb', nullable: true }) confirmedResult: Record<
    string,
    unknown
  >;
  @Column({ nullable: true }) barcode: string;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  detectedTexts: string[];
  @Column({ nullable: true }) categoryId: string;
  @Column({ nullable: true }) categoryName: string;
  @Column({ nullable: true }) subcategoryId: string;
  @Column({ nullable: true }) subcategoryName: string;
  @Column() title: string;
  @Column({ type: 'text', default: '' }) description: string;
  @Column({ type: 'float', default: 1 }) quantity: number;
  @Column({ default: 'any' }) desiredCondition: string;
  @Column({ default: 'either' }) initialFulfillment: string;
  @Column() approximateZone: string;
  @Column({ type: 'float', nullable: true, select: false })
  privateLatitude: number;
  @Column({ type: 'float', nullable: true, select: false })
  privateLongitude: number;
  @Column({ type: 'float', default: 5 }) radiusKm: number;
  @Column({ nullable: true }) publishedAt: Date;
  @Column({ nullable: true }) expiresAt: Date;
  @Column({ nullable: true }) acceptedOfferId: string;
  @Index({ unique: true })
  @Column({ nullable: true })
  orderId: string;
  @Column({ nullable: true }) cancellationReason: string;
  @Column({ default: 0 }) recipientCount: number;
  @Column({ default: 0 }) offerCount: number;
  @VersionColumn() version: number;
  @OneToMany(
    () => QuotationRequestAttribute,
    (attribute) => attribute.request,
    { cascade: true },
  )
  attributes: QuotationRequestAttribute[];
  @OneToMany(() => QuotationRequestRecipient, (recipient) => recipient.request)
  recipients: QuotationRequestRecipient[];
  @OneToMany(() => BusinessQuotation, (offer) => offer.request)
  offers: BusinessQuotation[];
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
  @DeleteDateColumn({ nullable: true }) deletedAt: Date;
}

@Entity('quotation_request_attributes')
@Index(['requestId', 'fieldKey'], { unique: true })
export class QuotationRequestAttribute {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() requestId: string;
  @ManyToOne(() => QuotationRequest, (request) => request.attributes, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'requestId' })
  request: QuotationRequest;
  @Column() fieldKey: string;
  @Column() label: string;
  @Column({ type: 'jsonb' }) value: unknown;
  @Column({ default: 'manual' }) source: string;
  @Column({ default: true }) confirmed: boolean;
  @CreateDateColumn() createdAt: Date;
}

@Entity('quotation_request_recipients')
@Index(['requestId', 'businessId'], { unique: true })
@Index(['businessId', 'status', 'deliveredAt'])
export class QuotationRequestRecipient {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() requestId: string;
  @ManyToOne(() => QuotationRequest, (request) => request.recipients, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'requestId' })
  request: QuotationRequest;
  @Column() businessId: string;
  @Column({ type: 'float' }) matchScore: number;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  matchReasons: string[];
  @Column({ type: 'float', nullable: true }) approximateDistanceKm: number;
  @Column({
    type: 'enum',
    enum: QuotationRecipientStatus,
    default: QuotationRecipientStatus.NEW,
  })
  status: QuotationRecipientStatus;
  @Column() deliveredAt: Date;
  @Column({ nullable: true }) readAt: Date;
  @Column({ nullable: true }) respondedAt: Date;
  @Column({ type: 'varchar', nullable: true }) responseType: string | null;
  @Column({ type: 'text', nullable: true }) responseMessage: string | null;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('business_quotations')
@Index(['requestId', 'businessId'], { unique: true })
@Index(['requestId', 'status', 'expiresAt'])
export class BusinessQuotation {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() requestId: string;
  @ManyToOne(() => QuotationRequest, (request) => request.offers, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'requestId' })
  request: QuotationRequest;
  @Column() businessId: string;
  @Column() businessName: string;
  @Column() productName: string;
  @Column({ type: 'varchar', nullable: true }) imageStorageKey: string | null;
  @Column({ nullable: true }) brand: string;
  @Column({ nullable: true }) model: string;
  @Column({ nullable: true }) code: string;
  @Column({ nullable: true }) presentation: string;
  @Column({ default: 'new' }) condition: string;
  @Column({ nullable: true }) compatibility: string;
  @Column({ type: 'float' }) unitPrice: number;
  @Column({ type: 'float' }) availableQuantity: number;
  @Column({ type: 'float' }) totalPrice: number;
  @Column({ default: 0 }) preparationMinutes: number;
  @Column({ default: true }) pickupAvailable: boolean;
  @Column({ default: true }) deliveryAvailable: boolean;
  @Column({ type: 'text', default: '' }) notes: string;
  @Column({ nullable: true }) warranty: string;
  @Column({ default: 'exact' }) matchType: string;
  @Column({ default: 'available' }) responseType: string;
  @Column({
    type: 'enum',
    enum: BusinessQuotationStatus,
    default: BusinessQuotationStatus.DRAFT,
  })
  status: BusinessQuotationStatus;
  @Column() expiresAt: Date;
  @Column({ nullable: true }) acceptedAt: Date;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('uncovered_demand_reports')
@Index(['status', 'lastRequestedAt'])
@Index(['groupingKey', 'approximateZone'])
export class UncoveredDemandReport {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column() requestId: string;
  @Column() reason: string;
  @Column() groupingKey: string;
  @Column({ nullable: true }) suggestedCategoryId: string;
  @Column({ nullable: true }) suggestedCategoryName: string;
  @Column({ nullable: true }) suggestedSubcategoryId: string;
  @Column({ nullable: true }) suggestedSubcategoryName: string;
  @Column() approximateZone: string;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  frequentTerms: string[];
  @Column({ default: 1 }) similarRequestCount: number;
  @Column() firstRequestedAt: Date;
  @Column() lastRequestedAt: Date;
  @Column({
    type: 'enum',
    enum: UncoveredDemandStatus,
    default: UncoveredDemandStatus.NEW,
  })
  status: UncoveredDemandStatus;
  @Column({ nullable: true }) adminNotes: string;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('uncovered_demand_subscriptions')
@Index(['customerId', 'groupingKey'], { unique: true })
export class UncoveredDemandSubscription {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() customerId: string;
  @Column() groupingKey: string;
  @Column({ default: true }) active: boolean;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('quotation_request_events')
@Index(['requestId', 'createdAt'])
export class QuotationRequestEvent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() requestId: string;
  @Column() actorId: string;
  @Column() actorRole: string;
  @Column() action: string;
  @Column({ type: 'jsonb', nullable: true }) metadata: Record<string, unknown>;
  @CreateDateColumn() createdAt: Date;
}

export const VISUAL_REQUEST_ENTITIES = [
  VisualRecognitionAnalysis,
  VisualRecognitionImage,
  RecognitionKeywordRule,
  CategoryRecognitionAlias,
  RecognitionExclusionRule,
  DynamicCategoryField,
  QuotationRequest,
  QuotationRequestAttribute,
  QuotationRequestRecipient,
  BusinessQuotation,
  UncoveredDemandReport,
  UncoveredDemandSubscription,
  QuotationRequestEvent,
];
