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
  Put,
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
import type { Response } from 'express';
import { firstValueFrom } from 'rxjs';
import { JwtRolesGuard } from './auth/jwt-roles.guard';
import { Roles } from './auth/roles.decorator';

@Controller()
export class CatalogController {
  constructor(
    @Inject('BUSINESS_SERVICE') private readonly business: ClientProxy,
  ) {}

  @Get('catalog/business-types') businessTypes() {
    return this.send('catalog_business_types', { activeOnly: true });
  }
  @Get('business-types') businessTypesAlias() {
    return this.businessTypes();
  }
  @Get('catalog-options') options(@Query('type') type?: string) {
    return this.send('catalog_options', { type, activeOnly: true });
  }
  @Get('categories/tree') categoryTree(
    @Query('businessTypeCode') businessTypeCode?: string,
  ) {
    return this.send('catalog_categories_tree', { businessTypeCode });
  }
  @Get('categories/:id/form-schema') formSchema(@Param('id') id: string) {
    return this.send('catalog_category_schema', { id });
  }
  @Get('vehicle-brands') brands() {
    return this.send('catalog_vehicle_brands', {});
  }
  @Get('vehicle-brands/:brandId/models') models(
    @Param('brandId') brandId: string,
  ) {
    return this.send('catalog_vehicle_models', { brandId });
  }
  @Post('products/resolve-code') resolveCode(@Body() input: any) {
    return this.send('catalog_resolve_code', {
      code: input?.code,
      query: input,
    });
  }
  @Get('products/code/:code') productCode(
    @Param('code') code: string,
    @Query() query: any,
  ) {
    return this.send('catalog_resolve_code', { code, query });
  }
  @Get('products/search') search(@Query() query: any) {
    return this.send('catalog_search', { query });
  }
  @Get('products/browse') browse(@Query() query: any) {
    return this.send('catalog_browse', { query });
  }
  @Get('products/:id/business-offers') productOffers(
    @Param('id') productId: string,
    @Query() query: any,
  ) {
    return this.send('catalog_product_offers', { productId, query });
  }
  @Get('private/catalog-images/:imageId')
  async image(
    @Param('imageId') imageId: string,
    @Query('expires') expires: string,
    @Query('signature') signature: string,
    @Query('thumbnail') thumbnail: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result: any = await this.send('catalog_read_signed_image', {
      imageId,
      expires: Number(expires),
      signature,
      thumbnail: thumbnail === 'true',
    });
    response.setHeader('Content-Type', result.mimeType ?? 'image/jpeg');
    response.setHeader('Cache-Control', 'private, max-age=60');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(
      Buffer.from(result.buffer?.data ?? result.buffer ?? []),
    );
  }

  @Post('partner/products/resolve-code')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerResolve(@Req() req: any, @Body() input: any) {
    return this.send('partner_catalog_resolve_code', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      code: input?.code,
    });
  }
  @Get('partner/products/search')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerSearch(@Req() req: any, @Query() query: any) {
    return this.send('partner_catalog_search', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      query,
    });
  }
  @Patch('partner/products/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  partnerUpdateProduct(
    @Req() req: any,
    @Param('id') id: string,
    @Body() input: any,
  ) {
    return this.send('partner_catalog_update_pending_product', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      id,
      input,
    });
  }
  @Get('partner/inventory')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  inventory(@Req() req: any, @Query() query: any) {
    const businessId = this.partnerBusinessId(
      req.user,
      query?.businessId,
      false,
    );
    return this.send('partner_inventory_list', {
      businessIds: this.businessIds(req.user),
      query: { ...query, ...(businessId ? { businessId } : {}) },
    });
  }
  @Post('partner/inventory')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  createInventory(@Req() req: any, @Body() input: any) {
    const businessId = this.partnerBusinessId(req.user, input?.businessId);
    return this.send('partner_inventory_create', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      input: { ...input, businessId },
    });
  }
  @Patch('partner/inventory/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  updateInventory(
    @Req() req: any,
    @Param('id') id: string,
    @Body() input: any,
  ) {
    return this.send('partner_inventory_update', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      id,
      input,
    });
  }
  @Delete('partner/inventory/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  @HttpCode(200)
  deleteInventory(@Req() req: any, @Param('id') id: string) {
    return this.send('partner_inventory_delete', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      id,
    });
  }
  @Post('partner/inventory/:id/internal-qr')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  inventoryQr(@Req() req: any, @Param('id') id: string) {
    return this.send('partner_inventory_qr', {
      businessIds: this.businessIds(req.user),
      id,
    });
  }
  @Post('partner/inventory/:id/images')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 8 * 1024 * 1024, files: 1 },
    }),
  )
  uploadInventoryImage(
    @Req() req: any,
    @Param('id') id: string,
    @UploadedFile() file: any,
    @Body('scope') scope?: string,
  ) {
    if (!file?.buffer) throw new BadRequestException('Selecciona una imagen.');
    return this.send('partner_inventory_upload_image', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      id,
      input: { buffer: file.buffer, mimeType: file.mimetype, scope },
    });
  }
  @Delete('partner/inventory/:id/images/:imageId')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  @HttpCode(200)
  deleteInventoryImage(
    @Req() req: any,
    @Param('id') inventoryId: string,
    @Param('imageId') imageId: string,
  ) {
    return this.send('partner_inventory_delete_image', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      inventoryId,
      imageId,
    });
  }
  @Get('partner/specialties')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  specialties(
    @Req() req: any,
    @Query('businessId') requestedBusinessId?: string,
  ) {
    const businessId = this.partnerBusinessId(
      req.user,
      requestedBusinessId,
      false,
    );
    return this.send('partner_specialties_list', {
      businessIds: this.businessIds(req.user),
      businessId,
    });
  }
  @Put('partner/specialties')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  saveSpecialties(@Req() req: any, @Body() input: any) {
    const businessId = this.partnerBusinessId(req.user, input?.businessId);
    const normalizedInput = {
      ...input,
      businessId,
      ...(Array.isArray(input?.items)
        ? {
            items: input.items.map((item: any) => ({
              ...(item && typeof item === 'object' ? item : {}),
              businessId,
            })),
          }
        : {}),
    };
    return this.send('partner_specialties_save', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      input: normalizedInput,
    });
  }
  @Post('partner/offers/:id/image')
  @UseGuards(JwtRolesGuard)
  @Roles('business')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 8 * 1024 * 1024, files: 1 },
    }),
  )
  uploadOfferImage(
    @Req() req: any,
    @Param('id') offerId: string,
    @UploadedFile() file: any,
  ) {
    if (!file?.buffer) throw new BadRequestException('Selecciona una imagen.');
    return this.send('partner_offer_upload_image', {
      businessIds: this.businessIds(req.user),
      actorId: req.user.sub,
      offerId,
      input: { buffer: file.buffer, mimeType: file.mimetype },
    });
  }

  @Get('admin/catalog/products/search')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  adminProductSearch(@Query() query: any) {
    return this.send('admin_catalog_product_search', { query });
  }
  @Get('admin/catalog/products/pending')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  pending(@Query() query: any) {
    return this.send('admin_catalog_pending_products', { query });
  }
  @Get('admin/catalog/products/duplicates')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  duplicates(@Query() query: any) {
    return this.send('admin_catalog_duplicate_products', { query });
  }
  @Patch('admin/catalog/products/:id/review')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  review(@Req() req: any, @Param('id') id: string, @Body() input: any) {
    return this.send('admin_catalog_review_product', {
      actorId: req.user.sub,
      id,
      input,
    });
  }
  @Patch('admin/catalog/products/:id/codes')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  productCodes(@Req() req: any, @Param('id') id: string, @Body() input: any) {
    return this.send('admin_catalog_product_codes', {
      actorId: req.user.sub,
      id,
      input,
    });
  }
  @Post('admin/catalog/requests/associate-product')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  associateRequest(@Req() req: any, @Body() input: any) {
    return this.send('admin_catalog_associate_request', {
      actorId: req.user.sub,
      input,
    });
  }
  @Post('admin/catalog/products/merge')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  merge(@Req() req: any, @Body() input: any) {
    return this.send('admin_catalog_merge_products', {
      actorId: req.user.sub,
      input,
    });
  }
  @Get('admin/catalog/:entity')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  adminList(@Param('entity') entity: string, @Query() query: any) {
    return this.send('admin_catalog_list', { entity, query });
  }
  @Post('admin/catalog/:entity')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  adminCreate(
    @Req() req: any,
    @Param('entity') entity: string,
    @Body() input: any,
  ) {
    return this.send('admin_catalog_save', {
      entity,
      actorId: req.user.sub,
      input,
    });
  }
  @Patch('admin/catalog/:entity/:id')
  @UseGuards(JwtRolesGuard)
  @Roles('admin')
  adminUpdate(
    @Req() req: any,
    @Param('entity') entity: string,
    @Param('id') id: string,
    @Body() input: any,
  ) {
    return this.send('admin_catalog_save', {
      entity,
      actorId: req.user.sub,
      id,
      input,
    });
  }

  private businessIds(user: any): string[] {
    return [
      ...new Set(
        [user.businessId, ...(user.businessIds ?? [])]
          .filter(Boolean)
          .map(String),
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
      throw new BadRequestException('Selecciona el negocio del inventario.');
    }
    return undefined;
  }
  private send(cmd: string, payload: any) {
    return firstValueFrom(this.business.send({ cmd }, payload));
  }
}
