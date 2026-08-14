import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { StoriesService, StoryActor } from './stories.service';

type ActorPayload = { actor: StoryActor };
type ListPayload = ActorPayload & { query?: Record<string, unknown> };
type IdPayload = ActorPayload & { id: string };
type WritePayload = IdPayload & { input: Record<string, unknown> };
type CreatePayload = ActorPayload & { input: Record<string, unknown> };
type SchedulePayload = ActorPayload & {
  businessId: string;
  query?: Record<string, unknown>;
  input?: Record<string, unknown>;
};

@Controller()
export class StoriesMessageController {
  constructor(private readonly stories: StoriesService) {}

  @MessagePattern({ cmd: 'stories_public_list' })
  publicList(@Payload() payload: { query?: Record<string, unknown> }) {
    return this.stories.publicList(payload?.query ?? {});
  }

  @MessagePattern({ cmd: 'stories_public_detail' })
  publicDetail(@Payload() payload: { id: string }) {
    return this.stories.publicDetail(payload.id);
  }

  @MessagePattern({ cmd: 'stories_partner_list' })
  partnerList(@Payload() payload: ListPayload) {
    return this.stories.partnerList(payload.actor, payload.query ?? {});
  }

  @MessagePattern({ cmd: 'stories_partner_detail' })
  partnerDetail(@Payload() payload: IdPayload) {
    return this.stories.partnerDetail(payload.actor, payload.id);
  }

  @MessagePattern({ cmd: 'stories_partner_create' })
  create(@Payload() payload: CreatePayload) {
    return this.stories.create(payload.actor, payload.input);
  }

  @MessagePattern({ cmd: 'stories_partner_update' })
  update(@Payload() payload: WritePayload) {
    return this.stories.update(payload.actor, payload.id, payload.input);
  }

  @MessagePattern({ cmd: 'stories_partner_publish' })
  publish(@Payload() payload: IdPayload) {
    return this.stories.publish(payload.actor, payload.id);
  }

  @MessagePattern({ cmd: 'stories_partner_pause' })
  pause(@Payload() payload: IdPayload) {
    return this.stories.pause(payload.actor, payload.id);
  }

  @MessagePattern({ cmd: 'stories_partner_end' })
  end(@Payload() payload: IdPayload) {
    return this.stories.end(payload.actor, payload.id);
  }

  @MessagePattern({ cmd: 'business_schedules_partner_get' })
  schedules(@Payload() payload: SchedulePayload) {
    return this.stories.getSchedules(
      payload.actor,
      payload.businessId,
      payload.query ?? {},
    );
  }

  @MessagePattern({ cmd: 'business_schedules_partner_put' })
  putSchedules(@Payload() payload: SchedulePayload) {
    return this.stories.putSchedules(
      payload.actor,
      payload.businessId,
      payload.input ?? {},
    );
  }
}
