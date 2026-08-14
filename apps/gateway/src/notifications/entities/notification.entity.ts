import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export const HAMUI_NOTIFICATION_SOUND = 'hamui.wav' as const;

@Entity('notifications')
@Index('ux_notifications_event_recipient', ['eventId', 'recipientKey'], {
  unique: true,
})
@Index('ix_notifications_recipient_created', ['recipientKey', 'createdAt'])
@Index('ix_notifications_recipient_user', ['recipientUserId'])
@Index('ix_notifications_business', ['businessId'])
@Index('ix_notifications_event', ['eventId'])
export class NotificationEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 200 })
  eventId: string;

  /**
   * Canonical authorization/deduplication key. Examples: user:<uuid>,
   * business:<uuid>, cashier:<businessUuid>, delivery:<driverUuid>.
   */
  @Column({ type: 'varchar', length: 220 })
  recipientKey: string;

  @Column({ type: 'varchar', length: 128, nullable: true })
  recipientUserId: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  businessId: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  recipientRole: string | null;

  @Column({ type: 'varchar', length: 24 })
  appType: string;

  @Column({ type: 'varchar', length: 100 })
  type: string;

  @Column({ type: 'varchar', length: 180 })
  title: string;

  @Column({ type: 'text' })
  body: string;

  @Column({ type: 'varchar', length: 60, nullable: true })
  resourceType: string | null;

  @Column({ type: 'varchar', length: 128, nullable: true })
  resourceId: string | null;

  @Column({ type: 'text', nullable: true })
  route: string | null;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  payload: Record<string, unknown>;

  @Column({ type: 'boolean', default: true })
  playSound: boolean;

  @Column({ type: 'varchar', length: 32, nullable: true })
  sound: typeof HAMUI_NOTIFICATION_SOUND | null;

  @Column({ type: 'timestamptz', nullable: true })
  readAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  realtimeEmittedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  pushAttemptedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  pushDispatchedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  pushAttempts: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
