import type { NotificationView } from '../notifications.service';

export const PUSH_DISPATCHER = Symbol('PUSH_DISPATCHER');

export interface PushDispatchResult {
  configured: boolean;
  attempted: number;
  sent: number;
  deactivated: number;
  failed: number;
}

export interface PushDispatcher {
  dispatch(notification: NotificationView): Promise<PushDispatchResult>;
}
