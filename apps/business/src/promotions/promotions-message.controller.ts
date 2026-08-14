import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { Actor, PromotionsService } from './promotions.service';

type PartnerPayload = {
  actor: Actor;
  id: string;
  input: Record<string, unknown>;
  query: Record<string, unknown>;
};

@Controller()
export class PromotionsMessageController {
  constructor(private readonly promotions: PromotionsService) {}

  @MessagePattern({ cmd: 'promotions_public_list' })
  publicList(@Payload() payload: { query?: Record<string, unknown> }) {
    return this.promotions.publicList(payload?.query ?? {});
  }

  @MessagePattern({ cmd: 'promotions_public_detail' })
  publicDetail(
    @Payload()
    payload: {
      id: string;
      query?: Record<string, unknown>;
    },
  ) {
    return this.promotions.publicDetail(payload.id, payload.query ?? {});
  }

  @MessagePattern({ cmd: 'promotions_partner_list' })
  partnerList(
    @Payload()
    payload: Pick<PartnerPayload, 'actor'> & {
      query?: Record<string, unknown>;
    },
  ) {
    return this.promotions.partnerList(payload.actor, payload.query ?? {});
  }

  @MessagePattern({ cmd: 'promotions_partner_detail' })
  partnerDetail(@Payload() payload: Pick<PartnerPayload, 'actor' | 'id'>) {
    return this.promotions.partnerDetail(payload.actor, payload.id);
  }

  @MessagePattern({ cmd: 'promotions_partner_create' })
  create(@Payload() payload: Pick<PartnerPayload, 'actor' | 'input'>) {
    return this.promotions.create(payload.actor, payload.input);
  }

  @MessagePattern({ cmd: 'promotions_partner_update' })
  update(@Payload() payload: Pick<PartnerPayload, 'actor' | 'id' | 'input'>) {
    return this.promotions.update(payload.actor, payload.id, payload.input);
  }

  @MessagePattern({ cmd: 'promotions_partner_validate' })
  validate(@Payload() payload: Pick<PartnerPayload, 'actor' | 'input'>) {
    return this.promotions.validateDraft(payload.actor, payload.input);
  }

  @MessagePattern({ cmd: 'promotions_partner_pause' })
  pause(@Payload() payload: Pick<PartnerPayload, 'actor' | 'id'>) {
    return this.promotions.pause(payload.actor, payload.id);
  }

  @MessagePattern({ cmd: 'promotions_partner_activate' })
  activate(@Payload() payload: Pick<PartnerPayload, 'actor' | 'id'>) {
    return this.promotions.activate(payload.actor, payload.id);
  }

  @MessagePattern({ cmd: 'promotions_partner_end' })
  end(@Payload() payload: Pick<PartnerPayload, 'actor' | 'id'>) {
    return this.promotions.end(payload.actor, payload.id);
  }

  @MessagePattern({ cmd: 'promotions_partner_duplicate' })
  duplicate(
    @Payload() payload: Pick<PartnerPayload, 'actor' | 'id' | 'input'>,
  ) {
    return this.promotions.duplicate(payload.actor, payload.id, payload.input);
  }

  @MessagePattern({ cmd: 'promotions_partner_stats' })
  stats(@Payload() payload: Pick<PartnerPayload, 'actor' | 'id'>) {
    return this.promotions.stats(payload.actor, payload.id);
  }
}
