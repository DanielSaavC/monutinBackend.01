import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';

export interface ResolvedCode {
  kind: 'barcode' | 'internal_qr';
  normalizedCode: string;
  codeType: string;
  productId?: string;
  inventoryId?: string;
}

@Injectable()
export class CatalogCodeService {
  constructor(private readonly config: ConfigService) {}

  resolve(raw: unknown): ResolvedCode {
    const value = String(raw ?? '').trim();
    if (!value) throw new BadRequestException('El código es obligatorio.');
    if (value.startsWith('HAMUI1.')) return this.parseInternalQr(value);
    const normalizedCode = this.normalizeBarcode(value);
    const codeType = this.codeType(normalizedCode);
    if (!codeType) throw new BadRequestException('El código no es válido.');
    return { kind: 'barcode', normalizedCode, codeType };
  }

  createInternalQr(productId: string, inventoryId?: string): string {
    if (!this.uuid(productId) || (inventoryId && !this.uuid(inventoryId))) {
      throw new BadRequestException('Identificador QR inválido.');
    }
    const payload = Buffer.from(
      JSON.stringify({
        v: 1,
        p: productId,
        ...(inventoryId ? { i: inventoryId } : {}),
      }),
    ).toString('base64url');
    return `HAMUI1.${payload}.${this.sign(payload)}`;
  }

  normalizeBarcode(value: string): string {
    const trimmed = value.trim();
    if (/^[\d\s-]+$/.test(trimmed)) return trimmed.replace(/[\s-]/g, '');
    return trimmed.toUpperCase().replace(/\s+/g, '');
  }

  private parseInternalQr(value: string): ResolvedCode {
    const parts = value.split('.');
    if (parts.length !== 3 || parts[0] !== 'HAMUI1') {
      throw new BadRequestException('QR interno inválido.');
    }
    const expected = Buffer.from(this.sign(parts[1]), 'hex');
    const received = Buffer.from(parts[2], 'hex');
    if (
      expected.length !== received.length ||
      expected.length === 0 ||
      !timingSafeEqual(expected, received)
    ) {
      throw new BadRequestException('QR interno inválido.');
    }
    let payload: any;
    try {
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException('QR interno inválido.');
    }
    if (
      payload?.v !== 1 ||
      !this.uuid(payload.p) ||
      (payload.i && !this.uuid(payload.i))
    ) {
      throw new BadRequestException('QR interno inválido.');
    }
    return {
      kind: 'internal_qr',
      normalizedCode: value,
      codeType: 'HAMUI_QR',
      productId: payload.p,
      inventoryId: payload.i,
    };
  }

  private codeType(code: string): string | null {
    if (/^\d{8}$/.test(code) && this.validGtin(code)) return 'EAN_8';
    if (/^\d{12}$/.test(code) && this.validGtin(code)) return 'UPC_A';
    if (/^\d{13}$/.test(code) && this.validGtin(code)) return 'EAN_13';
    if (/^\d{6}$/.test(code)) return 'UPC_E';
    // A numeric value with the exact length of a GTIN must not silently fall
    // through as CODE_128 when its check digit is invalid.
    if (/^(?:\d{8}|\d{12}|\d{13})$/.test(code)) return null;
    if (/^[\x20-\x7E]{3,80}$/.test(code)) return 'CODE_128';
    return null;
  }

  private validGtin(code: string): boolean {
    const digits = [...code].map(Number);
    const check = digits.pop()!;
    const sum = digits
      .reverse()
      .reduce(
        (total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1),
        0,
      );
    return (10 - (sum % 10)) % 10 === check;
  }

  private sign(payload: string): string {
    const secret =
      this.config.get<string>('INTERNAL_QR_SIGNING_SECRET') ||
      this.config.get<string>('JWT_SECRET');
    if (!secret) throw new Error('INTERNAL_QR_SIGNING_SECRET_MISSING');
    return createHmac('sha256', secret).update(payload).digest('hex');
  }

  private uuid(value: unknown): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      String(value ?? ''),
    );
  }
}
