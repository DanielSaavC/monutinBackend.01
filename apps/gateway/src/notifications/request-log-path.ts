const DEVICE_TOKEN_PATH = /(\/notifications\/devices\/)[^/?#]+/g;

export function requestLogPath(value: string): string {
  return value.replace(DEVICE_TOKEN_PATH, '$1[redacted]');
}
