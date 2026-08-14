import { Injectable } from '@nestjs/common';
import {
  VisualRecognitionJob,
  VisualRecognitionQueue,
} from './visual-recognition.queue';

@Injectable()
export class InMemoryVisualRecognitionQueue implements VisualRecognitionQueue {
  private handler?: (job: VisualRecognitionJob) => Promise<void>;
  private readonly pending = new Set<string>();

  setHandler(handler: (job: VisualRecognitionJob) => Promise<void>): void {
    this.handler = handler;
  }

  async enqueue(job: VisualRecognitionJob): Promise<void> {
    if (!this.handler || this.pending.has(job.analysisId)) return;
    this.pending.add(job.analysisId);
    setImmediate(() => void this.run(job, 0));
  }

  private async run(job: VisualRecognitionJob, attempt: number): Promise<void> {
    try {
      await this.handler?.(job);
      this.pending.delete(job.analysisId);
    } catch {
      if (attempt >= 2) {
        this.pending.delete(job.analysisId);
        return;
      }
      const delay = 250 * 2 ** attempt;
      setTimeout(() => void this.run(job, attempt + 1), delay);
    }
  }
}
