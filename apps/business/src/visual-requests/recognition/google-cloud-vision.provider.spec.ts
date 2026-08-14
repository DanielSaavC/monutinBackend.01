import { ImageAnnotatorClient } from '@google-cloud/vision';
import { GoogleCloudVisionProvider } from './google-cloud-vision.provider';

const mockBatchAnnotateImages = jest.fn();

jest.mock('@google-cloud/vision', () => ({
  ImageAnnotatorClient: jest.fn().mockImplementation(() => ({
    batchAnnotateImages: mockBatchAnnotateImages,
  })),
}));

function config(values: Record<string, string>) {
  return {
    get: jest.fn((key: string, fallback?: string) => values[key] ?? fallback),
  } as any;
}

describe('GoogleCloudVisionProvider feature flag', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('does not resolve credentials or construct the Google client while disabled', async () => {
    const provider = new GoogleCloudVisionProvider(
      config({ GOOGLE_CLOUD_VISION_ENABLED: 'false' }),
    );

    const result = await provider.analyze({
      image: Buffer.from('local-only'),
      mimeType: 'image/jpeg',
    });

    expect(provider.enabled).toBe(false);
    expect(ImageAnnotatorClient).not.toHaveBeenCalled();
    expect(mockBatchAnnotateImages).not.toHaveBeenCalled();
    expect(result.provider).toBe('google_cloud_vision');
    expect(result.warnings.join(' ')).toContain('deshabilitado');
  });

  it('constructs the client lazily and remains activatable through the flag', async () => {
    mockBatchAnnotateImages.mockResolvedValueOnce([
      {
        responses: [
          {
            textAnnotations: [{ description: 'ABC 123', confidence: 0.9 }],
            labelAnnotations: [{ description: 'Tool', score: 0.8 }],
            safeSearchAnnotation: { adult: 'VERY_UNLIKELY' },
          },
        ],
      },
    ]);
    const provider = new GoogleCloudVisionProvider(
      config({
        GOOGLE_CLOUD_VISION_ENABLED: 'true',
        GOOGLE_CLOUD_PROJECT: 'future-project',
        VISION_WEB_DETECTION_ENABLED: 'false',
      }),
    );

    expect(ImageAnnotatorClient).not.toHaveBeenCalled();
    const result = await provider.analyze({
      image: Buffer.from('test-image'),
      mimeType: 'image/jpeg',
    });

    expect(ImageAnnotatorClient).toHaveBeenCalledTimes(1);
    expect(ImageAnnotatorClient).toHaveBeenCalledWith({
      projectId: 'future-project',
    });
    expect(mockBatchAnnotateImages).toHaveBeenCalledTimes(1);
    expect(result.detectedTexts[0]?.value).toBe('ABC 123');
    expect(result.safeSearch.adult).toBe('VERY_UNLIKELY');
  });
});
