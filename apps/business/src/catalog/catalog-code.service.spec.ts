import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CatalogCodeService } from './catalog-code.service';

describe('CatalogCodeService', () => {
  const productId = '10000000-0000-4000-8000-000000000001';
  const inventoryId = '20000000-0000-4000-8000-000000000002';
  let service: CatalogCodeService;

  beforeEach(() => {
    service = new CatalogCodeService(
      new ConfigService({
        INTERNAL_QR_SIGNING_SECRET: 'catalog-code-test-secret',
      }),
    );
  });

  it('normalizes and validates a GTIN code', () => {
    expect(service.resolve('4006 3813-33931')).toEqual({
      kind: 'barcode',
      normalizedCode: '4006381333931',
      codeType: 'EAN_13',
    });
  });

  it('rejects a GTIN-length numeric code with an invalid check digit', () => {
    expect(() => service.resolve('4006381333932')).toThrow(BadRequestException);
  });

  it('round-trips a signed internal product and inventory QR', () => {
    const qr = service.createInternalQr(productId, inventoryId);

    expect(service.resolve(qr)).toEqual({
      kind: 'internal_qr',
      normalizedCode: qr,
      codeType: 'HAMUI_QR',
      productId,
      inventoryId,
    });
  });

  it('rejects a manipulated internal QR', () => {
    const qr = service.createInternalQr(productId, inventoryId);
    const replacement = qr.endsWith('0') ? '1' : '0';
    const tampered = `${qr.slice(0, -1)}${replacement}`;

    expect(() => service.resolve(tampered)).toThrow(BadRequestException);
  });
});
