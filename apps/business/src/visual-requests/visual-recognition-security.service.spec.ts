import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  QuotationRequest,
  VisualRecognitionImage,
} from './entities/visual-request.entity';
import type { VisualRecognitionQueue } from './queue/visual-recognition.queue';
import type { VisualRecognitionProvider } from './recognition/visual-recognition.provider';
import type { PrivateImageStorage } from './storage/private-image.storage';
import { VisualRecognitionService } from './visual-recognition.service';

describe('VisualRecognitionService private request images', () => {
  const request = { id: 'request-1', analysisId: 'analysis-1' };
  const image = {
    id: 'image-1',
    analysisId: 'analysis-1',
    analysis: { customerId: 'customer-1' },
    storageKey: 'private/original-image-1',
    thumbnailKey: 'private/thumb-image-1',
    mimeType: 'image/jpeg',
    isPrimary: true,
    sortOrder: 0,
  };

  function fixture() {
    const requestRepository = {
      findOneBy: jest.fn((where: { id?: string }) =>
        Promise.resolve(where.id === request.id ? request : null),
      ),
    };
    const imageRepository = {
      find: jest.fn().mockResolvedValue([image]),
      findOne: jest.fn().mockResolvedValue(image),
      findOneBy: jest.fn((where: { id?: string; analysisId?: string }) =>
        Promise.resolve(
          where.id === image.id && where.analysisId === image.analysisId
            ? image
            : null,
        ),
      ),
    };
    const dataSource = {
      getRepository: jest.fn((entity) => {
        if (entity === QuotationRequest) return requestRepository;
        if (entity === VisualRecognitionImage) return imageRepository;
        return {};
      }),
    };
    const storage = {
      read: jest.fn().mockResolvedValue(Buffer.from('private-image')),
    };
    const service = new VisualRecognitionService(
      dataSource as unknown as DataSource,
      new ConfigService({
        PRIVATE_IMAGE_SIGNING_SECRET: 'image-signing-test-secret',
        PUBLIC_API_BASE_URL: 'https://api.hamui.test/api',
        SIGNED_URL_TTL_SECONDS: 300,
      }),
      { enabled: false } as unknown as VisualRecognitionProvider,
      storage as unknown as PrivateImageStorage,
      {} as VisualRecognitionQueue,
    );
    return { service, storage, requestRepository, imageRepository };
  }

  function signedInput(url: string) {
    const parsed = new URL(url);
    return {
      requestId: parsed.searchParams.get('requestId')!,
      imageId: parsed.pathname.split('/').pop()!,
      audience: parsed.searchParams.get('audience')!,
      expires: Number(parsed.searchParams.get('expires')),
      signature: parsed.searchParams.get('signature')!,
      thumbnail: parsed.searchParams.get('thumbnail') === 'true',
    };
  }

  it('generates a scoped signed URL and reads only the image linked to its request', async () => {
    const { service, storage, imageRepository } = fixture();
    const views = await service.signedRequestImages(request.id, 'customer');
    const input = signedInput(views[0].readUrl);

    await expect(service.readSignedRequestImage(input)).resolves.toEqual({
      buffer: Buffer.from('private-image'),
      mimeType: 'image/jpeg',
    });
    expect(input).toEqual(
      expect.objectContaining({
        requestId: request.id,
        imageId: image.id,
        audience: 'customer',
        thumbnail: false,
      }),
    );
    expect(imageRepository.findOneBy).toHaveBeenCalledWith({
      id: image.id,
      analysisId: request.analysisId,
    });
    expect(storage.read).toHaveBeenCalledWith(image.storageKey);
  });

  it('rejects audience tampering because the audience is part of the signature', async () => {
    const { service, storage } = fixture();
    const views = await service.signedRequestImages(request.id, 'partner');
    const input = signedInput(views[0].readUrl);

    await expect(
      service.readSignedRequestImage({ ...input, audience: 'admin' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.read).not.toHaveBeenCalled();
  });

  it('hides an owned analysis image from a different customer', async () => {
    const { service, storage } = fixture();

    await expect(
      service.readOwnedImage('customer-2', image.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(storage.read).not.toHaveBeenCalled();
  });
});
