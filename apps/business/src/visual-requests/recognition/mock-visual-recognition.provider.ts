import {
  VisualRecognitionInput,
  VisualRecognitionProvider,
  VisualRecognitionResult,
} from './visual-recognition.provider';

/** Test-only provider. It is deliberately not registered by the runtime module. */
export class MockVisualRecognitionProvider implements VisualRecognitionProvider {
  readonly name = 'mock';
  readonly enabled = true;

  constructor(private readonly result: VisualRecognitionResult) {}

  analyze(_: VisualRecognitionInput): Promise<VisualRecognitionResult> {
    return Promise.resolve(structuredClone(this.result));
  }
}
