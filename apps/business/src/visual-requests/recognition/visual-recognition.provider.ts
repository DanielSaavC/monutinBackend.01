export interface VisualRecognitionInput {
  image: Buffer;
  mimeType: string;
  localBarcode?: { value: string; format?: string } | null;
  localTexts?: Array<{ value: string; confidence?: number }>;
  allowWebDetection?: boolean;
}

export interface VisualRecognitionResult {
  provider: string;
  detectedTexts: Array<{ value: string; confidence?: number }>;
  labels: Array<{ name: string; normalizedName: string; confidence: number }>;
  objects: Array<{ name: string; normalizedName: string; confidence: number }>;
  logos: Array<{ name: string; confidence: number }>;
  webEntities: Array<{ description: string; score?: number }>;
  safeSearch: Record<string, string>;
  warnings: string[];
}

export interface VisualRecognitionProvider {
  readonly name: string;
  readonly enabled: boolean;
  analyze(input: VisualRecognitionInput): Promise<VisualRecognitionResult>;
}

export const VISUAL_RECOGNITION_PROVIDER = Symbol(
  'VISUAL_RECOGNITION_PROVIDER',
);

export const normalizeRecognitionText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const emptyRecognitionResult = (
  provider: string,
  warning?: string,
): VisualRecognitionResult => ({
  provider,
  detectedTexts: [],
  labels: [],
  objects: [],
  logos: [],
  webEntities: [],
  safeSearch: {},
  warnings: warning ? [warning] : [],
});
