import { DisabledVisualRecognitionProvider } from './disabled-visual-recognition.provider';
import { MockVisualRecognitionProvider } from './mock-visual-recognition.provider';

describe('Visual recognition providers', () => {
  it('keeps the manual flow available when cloud recognition is disabled', async () => {
    const provider = new DisabledVisualRecognitionProvider();
    const result = await provider.analyze({
      image: Buffer.from('unused'),
      mimeType: 'image/jpeg',
    });

    expect(provider.enabled).toBe(false);
    expect(result.provider).toBe('disabled');
    expect(result.warnings.join(' ')).toContain('manualmente');
  });

  it('uses the deterministic mock only when explicitly constructed by a test', async () => {
    const expected = {
      provider: 'mock',
      detectedTexts: [{ value: 'ABC-123' }],
      labels: [],
      objects: [],
      logos: [],
      webEntities: [],
      safeSearch: {},
      warnings: [],
    };
    const provider = new MockVisualRecognitionProvider(expected);

    await expect(
      provider.analyze({ image: Buffer.alloc(0), mimeType: 'image/jpeg' }),
    ).resolves.toEqual(expected);
  });
});
