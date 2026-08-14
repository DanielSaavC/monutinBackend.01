import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VISUAL_REQUEST_ENTITIES } from './entities/visual-request.entity';
import { QuotationRequestsService } from './quotation-requests.service';
import { DisabledVisualRecognitionProvider } from './recognition/disabled-visual-recognition.provider';
import { GoogleCloudVisionProvider } from './recognition/google-cloud-vision.provider';
import { VISUAL_RECOGNITION_PROVIDER } from './recognition/visual-recognition.provider';
import { InMemoryVisualRecognitionQueue } from './queue/in-memory-visual-recognition.queue';
import { VISUAL_RECOGNITION_QUEUE } from './queue/visual-recognition.queue';
import { QuotationRealtimePublisher } from './quotation-realtime.publisher';
import { LocalPrivateImageStorage } from './storage/local-private-image.storage';
import { PRIVATE_IMAGE_STORAGE } from './storage/private-image.storage';
import { VisualRecognitionService } from './visual-recognition.service';
import { VisualRequestsMessageController } from './visual-requests-message.controller';

@Module({
  imports: [TypeOrmModule.forFeature(VISUAL_REQUEST_ENTITIES)],
  controllers: [VisualRequestsMessageController],
  providers: [
    VisualRecognitionService,
    QuotationRequestsService,
    QuotationRealtimePublisher,
    GoogleCloudVisionProvider,
    DisabledVisualRecognitionProvider,
    LocalPrivateImageStorage,
    InMemoryVisualRecognitionQueue,
    {
      provide: VISUAL_RECOGNITION_PROVIDER,
      inject: [
        ConfigService,
        GoogleCloudVisionProvider,
        DisabledVisualRecognitionProvider,
      ],
      useFactory: (
        config: ConfigService,
        google: GoogleCloudVisionProvider,
        disabled: DisabledVisualRecognitionProvider,
      ) =>
        config.get<string>('GOOGLE_CLOUD_VISION_ENABLED', 'false') === 'true'
          ? google
          : disabled,
    },
    { provide: PRIVATE_IMAGE_STORAGE, useExisting: LocalPrivateImageStorage },
    {
      provide: VISUAL_RECOGNITION_QUEUE,
      useExisting: InMemoryVisualRecognitionQueue,
    },
  ],
  exports: [PRIVATE_IMAGE_STORAGE, VisualRecognitionService],
})
export class VisualRequestsModule {}
