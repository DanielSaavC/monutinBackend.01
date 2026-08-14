import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  NotificationAppType,
  NotificationDevicePlatform,
} from '../dto/register-notification-device.dto';

@Entity('notification_devices')
@Index('ux_notification_devices_token_hash', ['tokenHash'], { unique: true })
@Index('ix_notification_devices_user_app', ['userId', 'appType'])
export class NotificationDeviceEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'char', length: 64 })
  tokenHash: string;

  @Column({ type: 'varchar', length: 4096 })
  token: string;

  @Column({ type: 'varchar', length: 128 })
  userId: string;

  @Column({ type: 'varchar', length: 24 })
  appType: NotificationAppType;

  @Column({ type: 'varchar', length: 16 })
  platform: NotificationDevicePlatform;

  @Column({ type: 'varchar', array: true })
  recipientKeys: string[];

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
