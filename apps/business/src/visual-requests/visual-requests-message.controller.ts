import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { QuotationRequestsService } from './quotation-requests.service';
import { VisualRecognitionService } from './visual-recognition.service';

@Controller()
export class VisualRequestsMessageController {
  constructor(
    private readonly recognition: VisualRecognitionService,
    private readonly quotations: QuotationRequestsService,
  ) {}

  @MessagePattern({ cmd: 'visual_create_analysis' }) createAnalysis(
    @Payload() data: any,
  ) {
    return this.recognition.createAnalysis(data.customerId, data.input);
  }
  @MessagePattern({ cmd: 'visual_add_image' }) addImage(@Payload() data: any) {
    return this.recognition.addImage(
      data.customerId,
      data.analysisId,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'visual_start_analysis' }) startAnalysis(
    @Payload() data: any,
  ) {
    return this.recognition.start(
      data.customerId,
      data.analysisId,
      data.allowExpandedWebSearch,
    );
  }
  @MessagePattern({ cmd: 'visual_get_analysis' }) getAnalysis(
    @Payload() data: any,
  ) {
    return this.recognition.get(data.customerId, data.analysisId);
  }
  @MessagePattern({ cmd: 'visual_confirm_analysis' }) confirmAnalysis(
    @Payload() data: any,
  ) {
    return this.recognition.confirm(
      data.customerId,
      data.analysisId,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'visual_read_image' }) readImage(
    @Payload() data: any,
  ) {
    return this.recognition.readOwnedImage(
      data.customerId,
      data.imageId,
      data.thumbnail,
    );
  }
  @MessagePattern({ cmd: 'visual_read_signed_quotation_image' })
  readSignedQuotationImage(@Payload() data: any) {
    return this.recognition.readSignedRequestImage(data);
  }
  @MessagePattern({ cmd: 'visual_dynamic_fields' }) dynamicFields(
    @Payload() data: any,
  ) {
    return this.recognition.listDynamicFields(
      data.categoryId,
      data.subcategoryId,
    );
  }

  @MessagePattern({ cmd: 'quotation_create' }) createRequest(
    @Payload() data: any,
  ) {
    return this.quotations.create(data.customerId, data.input);
  }
  @MessagePattern({ cmd: 'quotation_my' }) myRequests(@Payload() data: any) {
    return this.quotations.listMine(data.customerId, data.query);
  }
  @MessagePattern({ cmd: 'quotation_get' }) getRequest(@Payload() data: any) {
    return this.quotations.customerDetail(data.customerId, data.requestId);
  }
  @MessagePattern({ cmd: 'quotation_update' }) updateRequest(
    @Payload() data: any,
  ) {
    return this.quotations.update(data.customerId, data.requestId, data.input);
  }
  @MessagePattern({ cmd: 'quotation_publish' }) publishRequest(
    @Payload() data: any,
  ) {
    return this.quotations.publish(data.customerId, data.requestId, data.input);
  }
  @MessagePattern({ cmd: 'quotation_cancel' }) cancelRequest(
    @Payload() data: any,
  ) {
    return this.quotations.cancel(data.customerId, data.requestId, data.reason);
  }
  @MessagePattern({ cmd: 'quotation_republish' }) republishRequest(
    @Payload() data: any,
  ) {
    return this.quotations.republish(
      data.customerId,
      data.requestId,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'quotation_offers' }) customerOffers(
    @Payload() data: any,
  ) {
    return this.quotations.offersForCustomer(
      data.customerId,
      data.requestId,
      data.query,
    );
  }
  @MessagePattern({ cmd: 'quotation_accept_offer' }) acceptOffer(
    @Payload() data: any,
  ) {
    return this.quotations.acceptOffer(
      data.customerId,
      data.requestId,
      data.offerId,
      data.fulfillment,
    );
  }
  @MessagePattern({ cmd: 'quotation_mark_converted' }) markConverted(
    @Payload() data: any,
  ) {
    return this.quotations.markConverted(
      data.customerId,
      data.requestId,
      data.orderId,
    );
  }

  @MessagePattern({ cmd: 'partner_quotation_list' }) partnerList(
    @Payload() data: any,
  ) {
    return this.quotations.partnerList(data.businessIds, data.query);
  }
  @MessagePattern({ cmd: 'partner_quotation_get' }) partnerGet(
    @Payload() data: any,
  ) {
    return this.quotations.partnerDetail(
      data.businessIds,
      data.requestId,
      data.businessId,
    );
  }
  @MessagePattern({ cmd: 'partner_quotation_offer' }) partnerOffer(
    @Payload() data: any,
  ) {
    return this.quotations.createPartnerOffer(
      data.businessIds,
      data.requestId,
      data.businessId,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'partner_quotation_update_offer' }) partnerUpdateOffer(
    @Payload() data: any,
  ) {
    return this.quotations.updatePartnerOffer(
      data.businessIds,
      data.offerId,
      data.businessId,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'partner_quotation_withdraw' }) partnerWithdraw(
    @Payload() data: any,
  ) {
    return this.quotations.withdrawPartnerOffer(
      data.businessIds,
      data.offerId,
      data.businessId,
      data.reason,
    );
  }
  @MessagePattern({ cmd: 'partner_quotation_recipient_action' }) partnerAction(
    @Payload() data: any,
  ) {
    return this.quotations.markRecipient(
      data.businessIds,
      data.requestId,
      data.businessId,
      data.action,
      data.reason,
    );
  }

  @MessagePattern({ cmd: 'admin_uncovered_demand' }) adminDemand(
    @Payload() data: any,
  ) {
    return this.quotations.adminDemand(data.query);
  }
  @MessagePattern({ cmd: 'admin_uncovered_demand_get' }) adminDemandGet(
    @Payload() data: any,
  ) {
    return this.quotations.adminDemandDetail(data.id);
  }
  @MessagePattern({ cmd: 'admin_uncovered_demand_stats' }) adminDemandStats() {
    return this.quotations.adminDemandStats();
  }
  @MessagePattern({ cmd: 'admin_uncovered_demand_update' }) adminDemandUpdate(
    @Payload() data: any,
  ) {
    return this.quotations.updateDemand(data.id, data.action, data.input);
  }
  @MessagePattern({ cmd: 'admin_recognition_rules' }) rules(
    @Payload() data: any,
  ) {
    return this.recognition.listRules(data.kind);
  }
  @MessagePattern({ cmd: 'admin_recognition_rule_create' }) createRule(
    @Payload() data: any,
  ) {
    return this.recognition.createRule(data.kind, data.input);
  }
  @MessagePattern({ cmd: 'admin_recognition_rule_update' }) updateRule(
    @Payload() data: any,
  ) {
    return this.recognition.updateRule(data.kind, data.id, data.input);
  }
  @MessagePattern({ cmd: 'admin_recognition_rule_delete' }) deleteRule(
    @Payload() data: any,
  ) {
    return this.recognition.deleteRule(data.kind, data.id);
  }
  @MessagePattern({ cmd: 'admin_dynamic_field_save' }) saveField(
    @Payload() data: any,
  ) {
    return this.recognition.saveDynamicField(data.input, data.id);
  }
}
