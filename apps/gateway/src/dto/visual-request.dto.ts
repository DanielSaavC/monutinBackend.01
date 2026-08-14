import {
  IsArray,
  IsBoolean,
  IsIn,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateVisualAnalysisDto {
  @IsOptional() @IsObject() localBarcode?: Record<string, unknown>;
  @IsOptional() @IsArray() localTexts?: Array<Record<string, unknown>>;
  @IsOptional() @IsBoolean() allowWebDetection?: boolean;
  @IsOptional() @IsBoolean() consentConfirmed?: boolean;
}

export class ConfirmVisualAnalysisDto {
  @IsObject() confirmedResult: Record<string, unknown>;
}

export class CreateQuotationRequestDto {
  @IsOptional() @IsString() analysisId?: string;
  @IsString() @MaxLength(180) title: string;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() categoryName?: string;
  @IsOptional() @IsString() subcategoryId?: string;
  @IsOptional() @IsString() subcategoryName?: string;
  @IsOptional() @IsNumber() @Min(0.01) quantity?: number;
  @IsOptional() @IsString() approximateZone?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @IsIn([3, 5, 10, 30]) radiusKm?: number;
  @IsOptional()
  @IsIn(['pickup', 'delivery', 'either'])
  initialFulfillment?: string;
  @IsOptional() @IsArray() attributes?: unknown[];
  @IsOptional() @IsObject() confirmedResult?: Record<string, unknown>;
}

export class PublishQuotationRequestDto {
  @IsOptional() @IsIn([2, 6, 12, 24, 48]) expiresInHours?: number;
  @IsOptional() @IsIn([3, 5, 10, 30]) radiusKm?: number;
}

export class AcceptBusinessQuotationDto {
  @IsIn(['pickup', 'delivery']) fulfillment: string;
  @IsOptional() @IsString() @MaxLength(500) deliveryAddress?: string;
  @IsOptional() @IsLatitude() latitude?: number;
  @IsOptional() @IsLongitude() longitude?: number;
}

export class PartnerQuotationOfferDto {
  @IsOptional() @IsString() businessId?: string;
  @IsString() @MaxLength(180) productName: string;
  @IsNumber() @Min(0.01) unitPrice: number;
  @IsNumber() @Min(0.01) availableQuantity: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1440) preparationMinutes?: number;
  @IsOptional() @IsBoolean() pickupAvailable?: boolean;
  @IsOptional() @IsBoolean() deliveryAvailable?: boolean;
  @IsOptional() @IsBoolean() publish?: boolean;
  @IsOptional() @IsString() expiresAt?: string;
  @IsOptional()
  @IsIn(['exact', 'alternative', 'different_presentation', 'compatible'])
  matchType?: string;
  @IsOptional()
  @IsIn([
    'available',
    'backorder',
    'ordered',
    'on_order',
    'under_order',
    'alternative',
  ])
  responseType?: string;
  @IsOptional() @IsString() brand?: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsString() code?: string;
  @IsOptional() @IsString() presentation?: string;
  @IsOptional() @IsString() condition?: string;
  @IsOptional() @IsString() compatibility?: string;
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsString() warranty?: string;
}

export class RecognitionRuleDto {
  @IsOptional() @IsString() text?: string;
  @IsOptional() @IsString() alias?: string;
  @IsOptional() @IsString() language?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() categoryName?: string;
  @IsOptional() @IsString() subcategoryId?: string;
  @IsOptional() @IsString() subcategoryName?: string;
  @IsOptional() @IsString() source?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(1) weight?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1) minimumConfidence?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsArray() excludedWords?: string[];
}
