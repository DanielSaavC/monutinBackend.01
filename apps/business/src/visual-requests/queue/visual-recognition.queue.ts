export interface VisualRecognitionJob {
  analysisId: string;
}

export interface VisualRecognitionQueue {
  setHandler(handler: (job: VisualRecognitionJob) => Promise<void>): void;
  enqueue(job: VisualRecognitionJob): Promise<void>;
}

export const VISUAL_RECOGNITION_QUEUE = Symbol('VISUAL_RECOGNITION_QUEUE');
