import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { FileInterceptor } from '@nestjs/platform-express';
import { firstValueFrom } from 'rxjs';
import type { Response } from 'express';
import { JwtRolesGuard } from './auth/jwt-roles.guard';
import { Roles } from './auth/roles.decorator';
import {
  AcceptBusinessQuotationDto,
  ConfirmVisualAnalysisDto,
  CreateQuotationRequestDto,
  CreateVisualAnalysisDto,
  PartnerQuotationOfferDto,
  PublishQuotationRequestDto,
  RecognitionRuleDto,
} from './dto/visual-request.dto';

@Controller()
export class VisualRequestsController {
  constructor(
    @Inject('BUSINESS_SERVICE') private readonly business: ClientProxy,
    @Inject('ORDERS_SERVICE') private readonly orders: ClientProxy,
  ) {}

  @Get('private/quotation-images/:imageId')
  async signedQuotationImage(
    @Param('imageId') imageId: string,
    @Query('requestId') requestId: string,
    @Query('audience') audience: string,
    @Query('expires') expires: string,
    @Query('signature') signature: string,
    @Query('thumbnail') thumbnail: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result: any = await this.send(
      this.business,
      'visual_read_signed_quotation_image',
      {
        requestId,
        imageId,
        audience,
        expires: Number(expires),
        signature,
        thumbnail: thumbnail === 'true',
      },
    );
    res.setHeader('Content-Type', result.mimeType ?? 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(
      Buffer.from(result.buffer?.data ?? result.buffer ?? []),
    );
  }

  @Post('visual-recognition/analyses')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  createAnalysis(@Req() req: any, @Body() input: CreateVisualAnalysisDto) {
    return this.send(this.business, 'visual_create_analysis', {
      customerId: req.user.sub,
      input,
    });
  }

  @Post('visual-recognition/analyses/:id/images')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 8 * 1024 * 1024, files: 1 },
    }),
  )
  addImage(
    @Req() req: any,
    @Param('id') analysisId: string,
    @UploadedFile() file: any,
    @Body() body: any,
  ) {
    return this.send(this.business, 'visual_add_image', {
      customerId: req.user.sub,
      analysisId,
      input: {
        buffer: file?.buffer,
        mimeType: file?.mimetype,
        sortOrder:
          body.sortOrder === undefined ? undefined : Number(body.sortOrder),
        isPrimary: String(body.isPrimary) === 'true',
      },
    });
  }

  @Post('visual-recognition/analyses/:id/start')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  start(
    @Req() req: any,
    @Param('id') analysisId: string,
    @Body('allowExpandedWebSearch') allowExpandedWebSearch?: boolean,
  ) {
    return this.send(this.business, 'visual_start_analysis', {
      customerId: req.user.sub,
      analysisId,
      allowExpandedWebSearch: allowExpandedWebSearch === true,
    });
  }

  @Get('visual-recognition/analyses/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  getAnalysis(@Req() req: any, @Param('id') analysisId: string) {
    return this.send(this.business, 'visual_get_analysis', {
      customerId: req.user.sub,
      analysisId,
    });
  }

  @Post('visual-recognition/analyses/:id/confirm')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  confirm(
    @Req() req: any,
    @Param('id') analysisId: string,
    @Body() body: ConfirmVisualAnalysisDto,
  ) {
    return this.send(this.business, 'visual_confirm_analysis', {
      customerId: req.user.sub,
      analysisId,
      input: body.confirmedResult,
    });
  }

  @Get('visual-recognition/images/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  async image(
    @Req() req: any,
    @Param('id') imageId: string,
    @Query('thumbnail') thumbnail: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result: any = await this.send(this.business, 'visual_read_image', {
      customerId: req.user.sub,
      imageId,
      thumbnail: thumbnail === 'true',
    });
    res.setHeader('Content-Type', result.mimeType ?? 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=60');
    return new StreamableFile(
      Buffer.from(result.buffer?.data ?? result.buffer ?? []),
    );
  }

  @Get('visual-recognition/dynamic-fields')
  @UseGuards(JwtRolesGuard)
  @Roles('user', 'business', 'admin')
  dynamicFields(
    @Query('categoryId') categoryId?: string,
    @Query('subcategoryId') subcategoryId?: string,
  ) {
    return this.send(this.business, 'visual_dynamic_fields', {
      categoryId,
      subcategoryId,
    });
  }

  @Post('quotation-requests')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  createRequest(@Req() req: any, @Body() input: CreateQuotationRequestDto) {
    return this.send(this.business, 'quotation_create', {
      customerId: req.user.sub,
      input,
    });
  }

  @Get('quotation-requests/my')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  myRequests(@Req() req: any, @Query() query: any) {
    return this.send(this.business, 'quotation_my', {
      customerId: req.user.sub,
      query,
    });
  }

  @Get('quotation-requests/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  getRequest(@Req() req: any, @Param('id') requestId: string) {
    return this.send(this.business, 'quotation_get', {
      customerId: req.user.sub,
      requestId,
    });
  }

  @Patch('quotation-requests/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  updateRequest(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body() input: CreateQuotationRequestDto,
  ) {
    return this.send(this.business, 'quotation_update', {
      customerId: req.user.sub,
      requestId,
      input,
    });
  }

  @Post('quotation-requests/:id/publish')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  publish(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body() input: PublishQuotationRequestDto,
  ) {
    return this.send(this.business, 'quotation_publish', {
      customerId: req.user.sub,
      requestId,
      input,
    });
  }

  @Post('quotation-requests/:id/cancel')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  cancel(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body('reason') reason?: string,
  ) {
    return this.send(this.business, 'quotation_cancel', {
      customerId: req.user.sub,
      requestId,
      reason,
    });
  }

  @Post('quotation-requests/:id/republish')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  republish(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body() input: PublishQuotationRequestDto,
  ) {
    return this.send(this.business, 'quotation_republish', {
      customerId: req.user.sub,
      requestId,
      input,
    });
  }

  @Get('quotation-requests/:id/offers')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  offers(@Req() req: any, @Param('id') requestId: string, @Query() query: any) {
    return this.send(this.business, 'quotation_offers', {
      customerId: req.user.sub,
      requestId,
      query,
    });
  }

  @Post('quotation-requests/:id/offers/:offerId/accept')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  async accept(
    @Req() req: any,
    @Param('id') requestId: string,
    @Param('offerId') offerId: string,
    @Body() input: AcceptBusinessQuotationDto,
  ) {
    let deliveryDetails: Record<string, unknown> = {};
    if (input.fulfillment === 'delivery') {
      const address = String(input.deliveryAddress ?? '').trim();
      if (
        !address ||
        !Number.isFinite(input.latitude) ||
        !Number.isFinite(input.longitude)
      ) {
        throw new BadRequestException(
          'Confirma la direccion y ubicacion de entrega.',
        );
      }
      deliveryDetails = {
        deliveryAddress: address,
        userLatitude: input.latitude,
        userLongitude: input.longitude,
        latitude: input.latitude,
        longitude: input.longitude,
      };
    }
    const selection: any = await this.send(
      this.business,
      'quotation_accept_offer',
      {
        customerId: req.user.sub,
        requestId,
        offerId,
        fulfillment: input.fulfillment,
      },
    );
    if (selection.alreadyConverted) return selection;
    if (input.fulfillment === 'delivery') {
      selection.orderInput = {
        ...selection.orderInput,
        ...deliveryDetails,
      };
    }
    const order: any = await this.send(
      this.orders,
      'create_order_from_quotation',
      selection.orderInput,
    );
    await this.send(this.business, 'quotation_mark_converted', {
      customerId: req.user.sub,
      requestId,
      orderId: order.id,
    });
    return { ...selection, order, orderInput: undefined };
  }

  @Post('quotation-requests/:id/convert-to-order')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  convert(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body() body: AcceptBusinessQuotationDto & { offerId: string },
  ) {
    return this.accept(req, requestId, body.offerId, body);
  }

  @Post('quotation-orders/:id/confirm-pickup')
  @UseGuards(JwtRolesGuard)
  @Roles('user')
  confirmPickup(
    @Req() req: any,
    @Param('id') id: string,
    @Body() input: { token?: string; code?: string },
  ) {
    return this.send(this.orders, 'confirm_customer_pickup', {
      id,
      userId: req.user.sub,
      ...input,
    });
  }

  @Get('partner/quotation-requests')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerList(@Req() req: any, @Query() query: any) {
    const businessId = this.partnerBusinessId(
      req.user,
      query?.businessId,
      false,
    );
    return this.send(this.business, 'partner_quotation_list', {
      businessIds: this.businessIds(req.user),
      query: { ...query, ...(businessId ? { businessId } : {}) },
    });
  }

  @Get('partner/quotation-requests/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerGet(
    @Req() req: any,
    @Param('id') requestId: string,
    @Query('businessId') requestedBusinessId?: string,
  ) {
    const businessId = this.partnerBusinessId(req.user, requestedBusinessId);
    return this.send(this.business, 'partner_quotation_get', {
      businessIds: this.businessIds(req.user),
      requestId,
      businessId,
    });
  }

  @Post('partner/quotation-requests/:id/offers')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerOffer(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body() input: PartnerQuotationOfferDto,
  ) {
    const businessId = this.partnerBusinessId(req.user, input.businessId);
    return this.send(this.business, 'partner_quotation_offer', {
      businessIds: this.businessIds(req.user),
      businessId,
      requestId,
      input,
    });
  }

  @Patch('partner/offers/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerUpdateOffer(
    @Req() req: any,
    @Param('id') offerId: string,
    @Body() input: PartnerQuotationOfferDto,
  ) {
    const businessId = this.partnerBusinessId(req.user, input.businessId);
    return this.send(this.business, 'partner_quotation_update_offer', {
      businessIds: this.businessIds(req.user),
      businessId,
      offerId,
      input,
    });
  }

  @Post('partner/offers/:id/withdraw')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerWithdraw(
    @Req() req: any,
    @Param('id') offerId: string,
    @Body() input: any,
  ) {
    const businessId = this.partnerBusinessId(req.user, input?.businessId);
    return this.send(this.business, 'partner_quotation_withdraw', {
      businessIds: this.businessIds(req.user),
      businessId,
      offerId,
      reason: input?.reason,
    });
  }

  @Post('partner/quotation-requests/:id/unavailable')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerUnavailable(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body() input: { businessId?: string; reason?: string },
  ) {
    return this.partnerAction(
      req,
      requestId,
      'unavailable',
      input?.reason,
      input?.businessId,
    );
  }

  @Post('partner/quotation-requests/:id/needs-info')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerNeedsInfo(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body() input: { businessId?: string; message?: string },
  ) {
    const message = input?.message;
    if (!String(message ?? '').trim()) {
      throw new BadRequestException('Escribe la información que necesitas.');
    }
    return this.partnerAction(
      req,
      requestId,
      'needs_more_info',
      message,
      input?.businessId,
    );
  }

  @Post('partner/quotation-requests/:id/report')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerReport(
    @Req() req: any,
    @Param('id') requestId: string,
    @Body() input: { businessId?: string; reason?: string },
  ) {
    return this.partnerAction(
      req,
      requestId,
      'report',
      input?.reason,
      input?.businessId,
    );
  }

  @Get('admin/uncovered-demand/stats')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  demandStats() {
    return this.send(this.business, 'admin_uncovered_demand_stats', {});
  }

  @Get('admin/uncovered-demand')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  demand(@Query() query: any) {
    return this.send(this.business, 'admin_uncovered_demand', { query });
  }

  @Get('admin/uncovered-demand/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  demandGet(@Param('id') id: string) {
    return this.send(this.business, 'admin_uncovered_demand_get', { id });
  }

  @Post('admin/uncovered-demand/:id/assign-category')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  assignDemand(@Param('id') id: string, @Body() input: any) {
    return this.demandAction(id, 'assign-category', input);
  }

  @Post('admin/uncovered-demand/:id/create-category')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  async createCategory(@Param('id') id: string, @Body() input: any) {
    const category: any = await this.send(
      this.business,
      'create_category',
      input,
    );
    return this.demandAction(id, 'assign-category', {
      categoryId: category.id,
      categoryName: category.name,
    });
  }

  @Post('admin/uncovered-demand/:id/reject')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  rejectDemand(@Param('id') id: string, @Body() input: any) {
    return this.demandAction(id, 'reject', input);
  }

  @Post('admin/uncovered-demand/:id/reprocess')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  reprocessDemand(@Param('id') id: string, @Body() input: any) {
    return this.demandAction(id, 'reprocess', input);
  }

  @Get('admin/recognition-rules')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  rules(@Query('kind') kind = 'keyword') {
    return this.send(this.business, 'admin_recognition_rules', { kind });
  }

  @Post('admin/recognition-rules')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  createRule(@Query('kind') kind: string, @Body() input: RecognitionRuleDto) {
    return this.send(this.business, 'admin_recognition_rule_create', {
      kind: kind || 'keyword',
      input,
    });
  }

  @Patch('admin/recognition-rules/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  updateRule(
    @Param('id') id: string,
    @Query('kind') kind: string,
    @Body() input: RecognitionRuleDto,
  ) {
    return this.send(this.business, 'admin_recognition_rule_update', {
      kind: kind || 'keyword',
      id,
      input,
    });
  }

  @Delete('admin/recognition-rules/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  @HttpCode(200)
  deleteRule(@Param('id') id: string, @Query('kind') kind: string) {
    return this.send(this.business, 'admin_recognition_rule_delete', {
      kind: kind || 'keyword',
      id,
    });
  }

  @Post('admin/dynamic-category-fields')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  saveField(@Body() input: any) {
    return this.send(this.business, 'admin_dynamic_field_save', { input });
  }

  @Patch('admin/dynamic-category-fields/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  updateField(@Param('id') id: string, @Body() input: any) {
    return this.send(this.business, 'admin_dynamic_field_save', { id, input });
  }

  private partnerAction(
    req: any,
    requestId: string,
    action: string,
    reason?: string,
    requestedBusinessId?: string,
  ) {
    const businessId = this.partnerBusinessId(req.user, requestedBusinessId);
    return this.send(this.business, 'partner_quotation_recipient_action', {
      businessIds: this.businessIds(req.user),
      businessId,
      requestId,
      action,
      reason,
    });
  }
  private demandAction(id: string, action: string, input: any) {
    return this.send(this.business, 'admin_uncovered_demand_update', {
      id,
      action,
      input,
    });
  }
  private businessIds(user: any): string[] {
    return [
      ...new Set(
        [user.businessId, ...(user.businessIds ?? [])].filter(Boolean),
      ),
    ];
  }
  private partnerBusinessId(
    user: any,
    requested?: unknown,
    requiredForMultiple = true,
  ): string | undefined {
    const ids = this.businessIds(user);
    if (!ids.length) {
      throw new ForbiddenException('No tienes un negocio asignado.');
    }
    const businessId = String(requested ?? '').trim();
    if (businessId) {
      if (!ids.includes(businessId)) {
        throw new ForbiddenException('No puedes administrar este negocio.');
      }
      return businessId;
    }
    if (ids.length === 1) return ids[0];
    if (requiredForMultiple) {
      throw new BadRequestException('Selecciona el negocio que responderá.');
    }
    return undefined;
  }
  private async send(
    client: ClientProxy,
    cmd: string,
    payload: any,
  ): Promise<any> {
    return firstValueFrom(client.send({ cmd }, payload));
  }
}
