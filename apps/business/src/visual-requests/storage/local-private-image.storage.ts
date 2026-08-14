import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'crypto';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { resolve, sep } from 'path';
import sharp from 'sharp';
import { PrivateImageStorage, StoredImage } from './private-image.storage';

@Injectable()
export class LocalPrivateImageStorage implements PrivateImageStorage {
  private readonly root: string;
  private readonly maxBytes: number;
  private readonly maxPixels: number;

  constructor(config: ConfigService) {
    this.root = resolve(
      config.get<string>('VISUAL_PRIVATE_STORAGE_DIR') ??
        '.private/visual-requests',
    );
    this.maxBytes =
      Number(config.get<string>('VISION_IMAGE_MAX_SIZE_MB', '8')) * 1024 * 1024;
    this.maxPixels = Number(
      config.get<string>('VISION_IMAGE_MAX_PIXELS', '40000000'),
    );
  }

  async upload(input: {
    buffer: Buffer;
    declaredMimeType?: string;
  }): Promise<StoredImage> {
    const buffer = Buffer.isBuffer(input.buffer)
      ? input.buffer
      : Buffer.from((input.buffer as any)?.data ?? input.buffer);
    if (!buffer.length || buffer.length > this.maxBytes) {
      throw new BadRequestException('La imagen esta vacia o supera el limite.');
    }
    const magicMime = this.magicMime(buffer);
    if (!magicMime) {
      throw new BadRequestException('El archivo no es una imagen compatible.');
    }
    if (
      input.declaredMimeType &&
      input.declaredMimeType !== 'application/octet-stream' &&
      input.declaredMimeType !== magicMime
    ) {
      throw new BadRequestException('El tipo real de la imagen no coincide.');
    }

    const processor = sharp(buffer, {
      failOn: 'error',
      limitInputPixels: this.maxPixels,
    }).rotate();
    const metadata = await processor.metadata();
    const processed = await processor
      .clone()
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer();
    const thumbnail = await processor
      .clone()
      .resize({
        width: 420,
        height: 420,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 76, mozjpeg: true })
      .toBuffer();
    const id = randomUUID();
    const storageKey = `${id}/image.jpg`;
    const thumbnailKey = `${id}/thumbnail.jpg`;
    await mkdir(resolve(this.root, id), { recursive: true });
    await Promise.all([
      writeFile(this.resolveKey(storageKey), processed),
      writeFile(this.resolveKey(thumbnailKey), thumbnail),
    ]);
    return {
      storageKey,
      thumbnailKey,
      sha256: createHash('sha256').update(processed).digest('hex'),
      mimeType: 'image/jpeg',
      byteSize: processed.length,
      width: metadata.autoOrient.width,
      height: metadata.autoOrient.height,
    };
  }

  read(storageKey: string): Promise<Buffer> {
    return readFile(this.resolveKey(storageKey));
  }

  async delete(storageKey: string): Promise<void> {
    await rm(this.resolveKey(storageKey), { force: true });
  }

  private resolveKey(key: string): string {
    const path = resolve(this.root, key);
    if (path !== this.root && !path.startsWith(`${this.root}${sep}`)) {
      throw new BadRequestException('Ruta de imagen invalida.');
    }
    return path;
  }

  private magicMime(buffer: Buffer): string | null {
    if (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    ) {
      return 'image/jpeg';
    }
    if (
      buffer.length >= 8 &&
      buffer
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    ) {
      return 'image/png';
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
    return null;
  }
}
