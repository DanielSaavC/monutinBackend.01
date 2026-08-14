import { IsIn, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export const NOTIFICATION_APP_TYPES = [
  'admin',
  'partners',
  'customer',
  'delivery',
  'cashier',
] as const;

export type NotificationAppType = (typeof NOTIFICATION_APP_TYPES)[number];

export const NOTIFICATION_DEVICE_PLATFORMS = ['android', 'ios', 'web'] as const;

export type NotificationDevicePlatform =
  (typeof NOTIFICATION_DEVICE_PLATFORMS)[number];

export class RegisterNotificationDeviceDto {
  @IsString()
  @MinLength(20)
  @MaxLength(4096)
  @Matches(/^\S+$/, { message: 'token no debe contener espacios.' })
  token: string;

  @IsIn(NOTIFICATION_DEVICE_PLATFORMS)
  platform: NotificationDevicePlatform;

  @IsIn(NOTIFICATION_APP_TYPES)
  appType: NotificationAppType;
}
