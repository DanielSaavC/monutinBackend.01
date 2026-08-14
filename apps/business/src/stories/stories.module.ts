import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  Business,
  BusinessSchedule,
  Product,
} from '../entities/business.entity';
import { STORY_ENTITIES } from './entities/story.entity';
import { StoriesMessageController } from './stories-message.controller';
import { StoryScheduleService } from './story-schedule.service';
import { StoryLocationService } from './story-location.service';
import { StoriesService } from './stories.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ...STORY_ENTITIES,
      Business,
      BusinessSchedule,
      Product,
    ]),
  ],
  controllers: [StoriesMessageController],
  providers: [StoriesService, StoryScheduleService, StoryLocationService],
  exports: [StoriesService, StoryScheduleService, StoryLocationService],
})
export class StoriesModule {}
