import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ImageAnnotatorClient } from '@google-cloud/vision';
import {
  emptyRecognitionResult,
  normalizeRecognitionText,
  VisualRecognitionInput,
  VisualRecognitionProvider,
  VisualRecognitionResult,
} from './visual-recognition.provider';

@Injectable()
export class GoogleCloudVisionProvider implements VisualRecognitionProvider {
  readonly name = 'google_cloud_vision';
  readonly enabled: boolean;
  private client?: ImageAnnotatorClient;

  constructor(private readonly config: ConfigService) {
    this.enabled =
      this.config.get<string>('GOOGLE_CLOUD_VISION_ENABLED', 'false') ===
      'true';
  }

  async analyze(
    input: VisualRecognitionInput,
  ): Promise<VisualRecognitionResult> {
    if (!this.enabled) {
      return emptyRecognitionResult(
        this.name,
        'El reconocimiento en la nube esta deshabilitado.',
      );
    }
    // Instantiate lazily only after the feature flag has been enabled. This
    // guarantees a disabled deployment never resolves ADC or opens a network
    // channel. ADC remains the sole credential mechanism.
    const client =
      this.client ??
      (this.client = new ImageAnnotatorClient({
        projectId: this.config.get<string>('GOOGLE_CLOUD_PROJECT') || undefined,
      }));

    const features = [
      { type: 'TEXT_DETECTION' },
      { type: 'LABEL_DETECTION', maxResults: 20 },
      { type: 'OBJECT_LOCALIZATION', maxResults: 20 },
      { type: 'LOGO_DETECTION', maxResults: 10 },
      { type: 'SAFE_SEARCH_DETECTION' },
    ];
    const options = {
      timeout: Number(this.config.get<string>('VISION_TIMEOUT_MS', '15000')),
    };
    const [response] = await client.batchAnnotateImages(
      {
        requests: [{ image: { content: input.image }, features } as any],
      },
      options,
    );
    const annotation: any = response.responses?.[0] ?? {};
    if (annotation.error?.message) {
      throw new Error(`VISION_PROVIDER_ERROR:${annotation.error.code ?? ''}`);
    }

    const initialText = String(
      annotation.fullTextAnnotation?.text ??
        annotation.textAnnotations?.[0]?.description ??
        '',
    ).trim();
    let detectedTexts = (annotation.textAnnotations ?? [])
      .slice(0, 50)
      .map((entry: any) => ({
        value: String(entry.description ?? '').trim(),
        confidence: this.score(entry.confidence),
      }))
      .filter((entry: any) => entry.value);

    const documentThreshold = Number(
      this.config.get<string>('VISION_DOCUMENT_TEXT_THRESHOLD', '800'),
    );
    if (initialText.length >= documentThreshold) {
      const [documentResponse] = await client.batchAnnotateImages(
        {
          requests: [
            {
              image: { content: input.image },
              features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
            } as any,
          ],
        },
        options,
      );
      const documentText = String(
        documentResponse.responses?.[0]?.fullTextAnnotation?.text ?? '',
      ).trim();
      if (documentText) {
        detectedTexts = [{ value: documentText, confidence: 0 }];
      }
    }

    const result: VisualRecognitionResult = {
      provider: this.name,
      detectedTexts,
      labels: (annotation.labelAnnotations ?? []).map((entry: any) => ({
        name: String(entry.description ?? ''),
        normalizedName: normalizeRecognitionText(entry.description),
        confidence: this.score(entry.score),
      })),
      objects: (annotation.localizedObjectAnnotations ?? []).map(
        (entry: any) => ({
          name: String(entry.name ?? ''),
          normalizedName: normalizeRecognitionText(entry.name),
          confidence: this.score(entry.score),
        }),
      ),
      logos: (annotation.logoAnnotations ?? []).map((entry: any) => ({
        name: String(entry.description ?? ''),
        confidence: this.score(entry.score),
      })),
      webEntities: [],
      safeSearch: Object.fromEntries(
        Object.entries(annotation.safeSearchAnnotation ?? {}).map(
          ([key, value]) => [key, String(value)],
        ),
      ),
      warnings: [],
    };

    const weakSignals =
      result.labels.every((entry) => entry.confidence < 0.65) &&
      result.objects.every((entry) => entry.confidence < 0.65) &&
      result.detectedTexts.length === 0;
    if (
      input.allowWebDetection &&
      !input.localBarcode?.value &&
      weakSignals &&
      this.config.get<string>('VISION_WEB_DETECTION_ENABLED', 'false') ===
        'true'
    ) {
      const [webResponse] = await client.batchAnnotateImages(
        {
          requests: [
            {
              image: { content: input.image },
              features: [{ type: 'WEB_DETECTION', maxResults: 10 }],
            } as any,
          ],
        },
        options,
      );
      const web: any = webResponse.responses?.[0]?.webDetection;
      result.webEntities = (web?.webEntities ?? [])
        .filter((entry: any) => entry.description)
        .map((entry: any) => ({
          description: String(entry.description),
          score: this.score(entry.score),
        }));
    }
    return result;
  }

  private score(value: unknown): number {
    const score = Number(value ?? 0);
    return Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0;
  }
}
