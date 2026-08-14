import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const storyStatuses = [
  'draft',
  'scheduled',
  'active',
  'expired',
  'ended',
] as const;

export class CreateStoryDto {
  @IsUUID() businessId: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsString() @MaxLength(5_000_000) imageUrl: string;
  @IsOptional() @IsString() @MaxLength(180) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) caption?: string;
  @IsOptional() @IsIn(storyStatuses) status?: string;
  @IsOptional() @IsDateString() scheduledAt?: string;
}

export class UpdateStoryDto {
  @IsOptional() @IsUUID() branchId?: string | null;
  @IsOptional() @IsUUID() productId?: string | null;
  @IsOptional() @IsString() @MaxLength(5_000_000) imageUrl?: string;
  @IsOptional() @IsString() @MaxLength(180) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) caption?: string;
  @IsOptional() @IsIn(storyStatuses) status?: string;
  @IsOptional() @IsDateString() scheduledAt?: string;
}

export class BusinessScheduleRowDto {
  @IsOptional() @IsInt() @Min(0) @Max(6) dayOfWeek?: number | null;
  @IsOptional() @IsString() @MaxLength(8) openTime?: string | null;
  @IsOptional() @IsString() @MaxLength(8) closeTime?: string | null;
  @IsOptional() @IsBoolean() isOpen?: boolean;
  @IsOptional() @IsBoolean() is24Hours?: boolean;
  @IsOptional() @IsString() @MaxLength(80) timezone?: string;
  @IsOptional() @IsString() @MaxLength(10) specialDate?: string | null;
  @IsOptional() @IsBoolean() closedOverride?: boolean;
}

export class PutBusinessSchedulesDto {
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsString() @MaxLength(80) timezone?: string;
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => BusinessScheduleRowDto)
  schedules: BusinessScheduleRowDto[];
}
