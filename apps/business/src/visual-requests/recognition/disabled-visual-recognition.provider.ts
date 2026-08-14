import { Injectable } from '@nestjs/common';
import {
  emptyRecognitionResult,
  VisualRecognitionInput,
  VisualRecognitionProvider,
  VisualRecognitionResult,
} from './visual-recognition.provider';

@Injectable()
export class DisabledVisualRecognitionProvider implements VisualRecognitionProvider {
  readonly name = 'disabled';
  readonly enabled = false;

  analyze(_: VisualRecognitionInput): Promise<VisualRecognitionResult> {
    return Promise.resolve(
      emptyRecognitionResult(
        this.name,
        'No pudimos reconocer el producto automaticamente. Puedes completar la solicitud manualmente.',
      ),
    );
  }
}
