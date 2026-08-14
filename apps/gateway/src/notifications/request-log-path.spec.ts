import { requestLogPath } from './request-log-path';

describe('requestLogPath', () => {
  it('does not expose a notification device token in request logs', () => {
    const token = 'fcm-secret-device-token:APA91_example';

    const logged = requestLogPath(
      `/api/notifications/devices/${encodeURIComponent(token)}?source=logout`,
    );

    expect(logged).toBe('/api/notifications/devices/[redacted]?source=logout');
    expect(logged).not.toContain('APA91');
  });

  it('keeps unrelated request paths intact', () => {
    expect(requestLogPath('/api/notifications?limit=20')).toBe(
      '/api/notifications?limit=20',
    );
  });
});
