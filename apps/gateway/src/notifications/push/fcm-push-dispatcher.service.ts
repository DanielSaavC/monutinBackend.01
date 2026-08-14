import { createSign } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { NotificationView } from '../notifications.service';
import type { PushDispatcher, PushDispatchResult } from './push-dispatcher';

const FIREBASE_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const MAX_PUSH_NOTIFICATION_BYTES = 3_200;

interface FirebaseCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

interface DeviceRow {
  id: string;
  token: string;
}

type SendOutcome = 'sent' | 'invalid' | 'failed';

interface AccessTokenResponse {
  access_token?: unknown;
  expires_in?: unknown;
}

export interface FcmDataMessage {
  message: {
    token: string;
    data: Record<string, string>;
    android: { priority: 'HIGH' };
    apns: {
      headers: Record<string, string>;
      payload: { aps: { 'content-available': 1 } };
    };
  };
}

export function persistentNotificationData(
  notification: NotificationView,
): Record<string, string> {
  let encoded = JSON.stringify(notification);
  if (Buffer.byteLength(encoded, 'utf8') > MAX_PUSH_NOTIFICATION_BYTES) {
    encoded = JSON.stringify({
      ...notification,
      body: notification.body.slice(0, 500),
      route: notification.route?.slice(0, 500) ?? null,
      payload: {},
    });
  }
  return {
    kind: 'persistent_notification',
    notification: encoded,
  };
}

export function fcmDataMessage(
  token: string,
  notification: NotificationView,
): FcmDataMessage {
  return {
    message: {
      token,
      data: persistentNotificationData(notification),
      android: { priority: 'HIGH' },
      apns: {
        headers: {
          'apns-push-type': 'background',
          'apns-priority': '5',
        },
        payload: { aps: { 'content-available': 1 } },
      },
    },
  };
}

@Injectable()
export class FcmPushDispatcherService implements PushDispatcher {
  private readonly logger = new Logger(FcmPushDispatcherService.name);
  private cachedAccessToken?: { value: string; expiresAt: number };
  private configurationWarningLogged = false;

  constructor(
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  async dispatch(notification: NotificationView): Promise<PushDispatchResult> {
    const credentials = this.credentials();
    if (!credentials) return this.result(false);

    const devices = await this.devices(notification);
    if (!devices.length) return this.result(true);

    let accessToken: string;
    try {
      accessToken = await this.accessToken(credentials);
    } catch (error) {
      this.logger.warn(`FCM authentication failed: ${this.message(error)}`);
      return {
        ...this.result(true),
        attempted: devices.length,
        failed: devices.length,
      };
    }

    let sent = 0;
    let deactivated = 0;
    let failed = 0;
    const concurrency = this.integer('FCM_SEND_CONCURRENCY', 10, 1, 25);
    for (let index = 0; index < devices.length; index += concurrency) {
      const batch = devices.slice(index, index + concurrency);
      const outcomes = await Promise.all(
        batch.map((device) =>
          this.send(credentials, accessToken, device, notification),
        ),
      );
      for (const outcome of outcomes) {
        if (outcome === 'sent') sent += 1;
        else if (outcome === 'invalid') deactivated += 1;
        else failed += 1;
      }
    }
    return {
      configured: true,
      attempted: devices.length,
      sent,
      deactivated,
      failed,
    };
  }

  private async devices(notification: NotificationView): Promise<DeviceRow[]> {
    const limit = this.integer(
      'FCM_MAX_DEVICES_PER_NOTIFICATION',
      500,
      1,
      2_000,
    );
    return this.dataSource.query<DeviceRow[]>(
      `SELECT id, token
       FROM notification_devices
       WHERE active = true
         AND "appType" = $1
         AND $2 = ANY("recipientKeys")
       ORDER BY "updatedAt" DESC
       LIMIT $3`,
      [notification.appType, notification.recipientKey, limit],
    );
  }

  private async send(
    credentials: FirebaseCredentials,
    accessToken: string,
    device: DeviceRow,
    notification: NotificationView,
  ): Promise<SendOutcome> {
    try {
      const response = await fetch(
        `https://fcm.googleapis.com/v1/projects/${credentials.projectId}/messages:send`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${accessToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(fcmDataMessage(device.token, notification)),
          signal: AbortSignal.timeout(
            this.integer('FCM_TIMEOUT_MS', 10_000, 1_000, 30_000),
          ),
        },
      );
      if (response.ok) return 'sent';
      const responseBody = (await response.text()).slice(0, 2_000);
      if (
        responseBody.includes('UNREGISTERED') ||
        responseBody.includes('registration-token-not-registered')
      ) {
        await this.deactivate(device.id);
        return 'invalid';
      }
      if (response.status === 401) this.cachedAccessToken = undefined;
      this.logger.warn(
        `FCM rejected notification ${notification.id} with HTTP ${response.status}.`,
      );
      return 'failed';
    } catch (error) {
      this.logger.warn(
        `FCM send failed for notification ${notification.id}: ${this.message(error)}`,
      );
      return 'failed';
    }
  }

  private async deactivate(id: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE notification_devices
       SET active = false, "updatedAt" = NOW()
       WHERE id = $1::uuid`,
      [id],
    );
  }

  private async accessToken(credentials: FirebaseCredentials): Promise<string> {
    const nowMs = Date.now();
    if (
      this.cachedAccessToken &&
      this.cachedAccessToken.expiresAt > nowMs + 60_000
    ) {
      return this.cachedAccessToken.value;
    }

    const now = Math.floor(nowMs / 1_000);
    const unsigned = `${this.base64Url(
      JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
    )}.${this.base64Url(
      JSON.stringify({
        iss: credentials.clientEmail,
        scope: FIREBASE_SCOPE,
        aud: GOOGLE_TOKEN_URI,
        iat: now,
        exp: now + 3_600,
      }),
    )}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const assertion = `${unsigned}.${signer
      .sign(credentials.privateKey)
      .toString('base64url')}`;
    const response = await fetch(GOOGLE_TOKEN_URI, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
      signal: AbortSignal.timeout(
        this.integer('FCM_TIMEOUT_MS', 10_000, 1_000, 30_000),
      ),
    });
    const payload: unknown = await response.json();
    if (!response.ok || !this.record(payload)) {
      throw new Error(`OAuth token endpoint returned HTTP ${response.status}.`);
    }
    const tokenPayload: AccessTokenResponse = payload;
    const value =
      typeof tokenPayload.access_token === 'string'
        ? tokenPayload.access_token.trim()
        : '';
    if (!value) throw new Error('OAuth token endpoint omitted access_token.');
    const expiresIn = Number(tokenPayload.expires_in ?? 3_600);
    this.cachedAccessToken = {
      value,
      expiresAt:
        nowMs + (Number.isFinite(expiresIn) ? expiresIn : 3_600) * 1_000,
    };
    return value;
  }

  private credentials(): FirebaseCredentials | null {
    const projectId = this.value('FIREBASE_PROJECT_ID');
    const clientEmail = this.value('FIREBASE_CLIENT_EMAIL');
    const rawPrivateKey = this.value('FIREBASE_PRIVATE_KEY');
    if (!projectId && !clientEmail && !rawPrivateKey) return null;
    const privateKey = rawPrivateKey.replace(/\\n/g, '\n');
    const valid =
      /^[a-z0-9][a-z0-9.-]{2,100}$/i.test(projectId) &&
      clientEmail.includes('@') &&
      privateKey.includes('BEGIN PRIVATE KEY');
    if (!valid) {
      if (!this.configurationWarningLogged) {
        this.configurationWarningLogged = true;
        this.logger.warn(
          'FCM disabled: FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY must all be valid.',
        );
      }
      return null;
    }
    return { projectId, clientEmail, privateKey };
  }

  private value(key: string): string {
    return (this.config.get<string>(key) ?? '').trim();
  }

  private integer(
    key: string,
    fallback: number,
    minimum: number,
    maximum: number,
  ): number {
    const parsed = Number(this.config.get<string | number>(key) ?? fallback);
    if (!Number.isInteger(parsed)) return fallback;
    return Math.max(minimum, Math.min(maximum, parsed));
  }

  private base64Url(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64url');
  }

  private record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown push error';
  }

  private result(configured: boolean): PushDispatchResult {
    return {
      configured,
      attempted: 0,
      sent: 0,
      deactivated: 0,
      failed: 0,
    };
  }
}
