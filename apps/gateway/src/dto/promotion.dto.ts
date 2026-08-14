import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const promotionTypes = [
  'free_delivery',
  'discount',
  'popular_combo',
  'daily_deal',
] as const;
const promotionStatuses = [
  'draft',
  'scheduled',
  'active',
  'paused',
  'expired',
  'ended',
] as const;
const promotionScopes = ['order', 'product', 'category', 'combo'] as const;
const discountMethods = [
  'percentage',
  'fixed',
  'fixed_amount',
  'fixed_price',
] as const;

export class PromotionProductDto {
  @IsUUID() productId: string;
  @IsNumber() @Min(0.01) quantity: number;
  @IsOptional() @IsIn(['eligible', 'target', 'combo_item']) role?: string;
}

export class PromotionConditionDto {
  @IsString() @MaxLength(80) key: string;
  @IsOptional() @IsString() @MaxLength(24) operator?: string;
  value: unknown;
}

export class CreatePromotionDto {
  @IsUUID() businessId: string;
  @IsIn(promotionTypes) type: string;
  @IsOptional() @IsIn(promotionStatuses) status?: string;
  @IsString() @MaxLength(180) name: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsOptional() @IsString() @MaxLength(6_000_000) imageUrl?: string;
  @IsIn(promotionScopes) scope: string;
  @IsOptional() @IsIn(discountMethods) discountMethod?: string;
  @IsOptional() @IsNumber() @Min(0) originalPrice?: number;
  @IsOptional() @IsNumber() @Min(0) promotionalPrice?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) discountPercent?: number;
  @IsOptional() @IsNumber() @Min(0) discountAmount?: number;
  @IsOptional() @IsNumber() @Min(0) minPurchase?: number;
  @IsOptional() @IsNumber() @Min(0.01) maxDiscount?: number;
  @IsOptional() @IsInt() @Min(0) stock?: number;
  @IsOptional() @IsInt() @Min(1) useLimit?: number;
  @IsOptional() @IsInt() @Min(1) perCustomerLimit?: number;
  @IsOptional() @IsNumber() @Min(0.01) deliveryRadiusKm?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(100) deliveryZones?: string[];
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  daysOfWeek?: number[];
  @IsOptional() @IsString() dailyStartTime?: string;
  @IsOptional() @IsString() dailyEndTime?: string;
  @IsString() startsAt: string;
  @IsString() endsAt: string;
  @IsOptional() @IsBoolean() isStackable?: boolean;
  @IsOptional() @IsBoolean() allowWithFreeDelivery?: boolean;
  @IsOptional() @IsBoolean() autoApply?: boolean;
  @IsOptional() @IsBoolean() isFeatured?: boolean;
  @IsOptional() @IsArray() @ArrayUnique() branchIds?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PromotionProductDto)
  products?: PromotionProductDto[];
  @IsOptional()
  conditions?: string | PromotionConditionDto[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PromotionConditionDto)
  conditionRules?: PromotionConditionDto[];
}

// PATCH is validated again by the domain service after merging it with the
// persisted promotion. The DTO intentionally accepts only domain fields.
export class UpdatePromotionDto {
  @IsOptional() @IsIn(promotionTypes) type?: string;
  @IsOptional() @IsIn(promotionStatuses) status?: string;
  @IsOptional() @IsString() @MaxLength(180) name?: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsOptional() @IsString() @MaxLength(6_000_000) imageUrl?: string;
  @IsOptional() @IsIn(promotionScopes) scope?: string;
  @IsOptional() @IsIn(discountMethods) discountMethod?: string;
  @IsOptional() @IsNumber() @Min(0) promotionalPrice?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100) discountPercent?: number;
  @IsOptional() @IsNumber() @Min(0) discountAmount?: number;
  @IsOptional() @IsNumber() @Min(0) minPurchase?: number;
  @IsOptional() @IsNumber() @Min(0.01) maxDiscount?: number;
  @IsOptional() @IsInt() @Min(0) stock?: number;
  @IsOptional() @IsInt() @Min(1) useLimit?: number;
  @IsOptional() @IsInt() @Min(1) perCustomerLimit?: number;
  @IsOptional() @IsNumber() @Min(0.01) deliveryRadiusKm?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(100) deliveryZones?: string[];
  @IsOptional() @IsArray() @ArrayUnique() daysOfWeek?: number[];
  @IsOptional() @IsString() dailyStartTime?: string;
  @IsOptional() @IsString() dailyEndTime?: string;
  @IsOptional() @IsString() startsAt?: string;
  @IsOptional() @IsString() endsAt?: string;
  @IsOptional() @IsBoolean() isStackable?: boolean;
  @IsOptional() @IsBoolean() allowWithFreeDelivery?: boolean;
  @IsOptional() @IsBoolean() autoApply?: boolean;
  @IsOptional() @IsBoolean() isFeatured?: boolean;
  @IsOptional() @IsArray() @ArrayUnique() branchIds?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PromotionProductDto)
  products?: PromotionProductDto[];
  @IsOptional()
  conditions?: string | PromotionConditionDto[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PromotionConditionDto)
  conditionRules?: PromotionConditionDto[];
}

export class PromotionSelectionDto {
  @IsUUID() promotionId: string;
  @IsOptional() @IsInt() @Min(1) @Max(1000) quantity?: number;
}

export class PromotionQuoteItemDto {
  @IsUUID() productId: string;
  @IsNumber() @Min(0.01) quantity: number;
}

export class ValidatePromotionsDto {
  @IsOptional() @IsUUID() userId?: string;
  @IsUUID() businessId: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PromotionQuoteItemDto)
  items: PromotionQuoteItemDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) promotionIds?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PromotionSelectionDto)
  promotionSelections?: PromotionSelectionDto[];
  @IsOptional() @IsNumber() @Min(0) deliveryFee?: number;
  @IsOptional() @IsLatitude() latitude?: number;
  @IsOptional() @IsLongitude() longitude?: number;
  @IsOptional() @IsString() @MaxLength(180) deliveryZone?: string;
}

export class ValidatePromotionDraftDto {
  @IsObject() promotion: Record<string, unknown>;
}
