import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { CatalogService } from './catalog.service';

@Controller()
export class CatalogMessageController {
  constructor(private readonly catalog: CatalogService) {}

  @MessagePattern({ cmd: 'catalog_business_types' }) businessTypes(
    @Payload() data: any,
  ) {
    return this.catalog.businessTypes(data?.activeOnly !== false);
  }
  @MessagePattern({ cmd: 'catalog_options' }) options(@Payload() data: any) {
    return this.catalog.catalogOptions(data?.type, data?.activeOnly !== false);
  }
  @MessagePattern({ cmd: 'catalog_categories_tree' }) categories(
    @Payload() data: any,
  ) {
    return this.catalog.categoryTree(
      data?.businessTypeCode,
      Boolean(data?.includeInactive),
    );
  }
  @MessagePattern({ cmd: 'catalog_category_schema' }) schema(
    @Payload() data: any,
  ) {
    return this.catalog.formSchema(data.id);
  }
  @MessagePattern({ cmd: 'catalog_vehicle_brands' }) brands(
    @Payload() data: any,
  ) {
    return this.catalog.vehicleBrands(Boolean(data?.includeInactive));
  }
  @MessagePattern({ cmd: 'catalog_vehicle_models' }) models(
    @Payload() data: any,
  ) {
    return this.catalog.vehicleModels(
      data.brandId,
      Boolean(data?.includeInactive),
    );
  }
  @MessagePattern({ cmd: 'catalog_resolve_code' }) resolveCode(
    @Payload() data: any,
  ) {
    return this.catalog.resolveCode(data.code, data.query);
  }
  @MessagePattern({ cmd: 'catalog_search' }) search(@Payload() data: any) {
    return this.catalog.search(data.query);
  }
  @MessagePattern({ cmd: 'catalog_browse' }) browse(@Payload() data: any) {
    return this.catalog.browse(data?.query);
  }
  @MessagePattern({ cmd: 'catalog_product_offers' }) offers(
    @Payload() data: any,
  ) {
    return this.catalog.offers(data.productId, data.query);
  }
  @MessagePattern({ cmd: 'catalog_order_products' }) orderProducts(
    @Payload() data: any,
  ) {
    return this.catalog.orderProducts(data.businessId, data.productIds);
  }
  @MessagePattern({ cmd: 'catalog_read_signed_image' }) readImage(
    @Payload() data: any,
  ) {
    return this.catalog.readSignedImage(data);
  }

  @MessagePattern({ cmd: 'partner_catalog_resolve_code' }) partnerResolve(
    @Payload() data: any,
  ) {
    return this.catalog.partnerResolveCode(
      data.businessIds,
      data.actorId,
      data.code,
    );
  }
  @MessagePattern({ cmd: 'partner_catalog_search' }) partnerSearch(
    @Payload() data: any,
  ) {
    return this.catalog.partnerProductSearch(
      data.businessIds,
      data.actorId,
      data.query,
    );
  }
  @MessagePattern({ cmd: 'partner_inventory_list' }) inventory(
    @Payload() data: any,
  ) {
    return this.catalog.partnerInventory(data.businessIds, data.query);
  }
  @MessagePattern({ cmd: 'partner_inventory_create' }) createInventory(
    @Payload() data: any,
  ) {
    return this.catalog.createInventory(
      data.businessIds,
      data.actorId,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'partner_inventory_update' }) updateInventory(
    @Payload() data: any,
  ) {
    return this.catalog.updateInventory(
      data.businessIds,
      data.actorId,
      data.id,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'partner_catalog_update_pending_product' })
  updatePendingProduct(@Payload() data: any) {
    return this.catalog.updatePendingProduct(
      data.businessIds,
      data.actorId,
      data.id,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'partner_inventory_delete' }) deleteInventory(
    @Payload() data: any,
  ) {
    return this.catalog.deleteInventory(
      data.businessIds,
      data.actorId,
      data.id,
    );
  }
  @MessagePattern({ cmd: 'partner_inventory_qr' }) inventoryQr(
    @Payload() data: any,
  ) {
    return this.catalog.inventoryQr(data.businessIds, data.id);
  }
  @MessagePattern({ cmd: 'partner_inventory_upload_image' }) uploadImage(
    @Payload() data: any,
  ) {
    return this.catalog.uploadImage(
      data.businessIds,
      data.actorId,
      data.id,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'partner_offer_upload_image' }) uploadOfferImage(
    @Payload() data: any,
  ) {
    return this.catalog.uploadOfferImage(
      data.businessIds,
      data.actorId,
      data.offerId,
      data.input,
    );
  }
  @MessagePattern({ cmd: 'partner_inventory_delete_image' }) deleteImage(
    @Payload() data: any,
  ) {
    return this.catalog.deleteImage(
      data.businessIds,
      data.actorId,
      data.inventoryId,
      data.imageId,
    );
  }
  @MessagePattern({ cmd: 'partner_specialties_list' }) specialties(
    @Payload() data: any,
  ) {
    return this.catalog.specialties(data.businessIds, data.businessId);
  }
  @MessagePattern({ cmd: 'partner_specialties_save' }) saveSpecialties(
    @Payload() data: any,
  ) {
    return this.catalog.saveSpecialties(
      data.businessIds,
      data.actorId,
      data.input,
    );
  }

  @MessagePattern({ cmd: 'admin_catalog_list' }) adminList(
    @Payload() data: any,
  ) {
    return this.catalog.adminList(data.entity, data.query);
  }
  @MessagePattern({ cmd: 'admin_catalog_save' }) adminSave(
    @Payload() data: any,
  ) {
    return this.catalog.adminSave(
      data.entity,
      { id: data.actorId, role: 'admin' },
      data.input,
      data.id,
    );
  }
  @MessagePattern({ cmd: 'admin_catalog_pending_products' }) pending(
    @Payload() data: any,
  ) {
    return this.catalog.pendingProducts(data.query);
  }
  @MessagePattern({ cmd: 'admin_catalog_product_search' }) adminProductSearch(
    @Payload() data: any,
  ) {
    return this.catalog.adminProductSearch(data.query);
  }
  @MessagePattern({ cmd: 'admin_catalog_review_product' }) review(
    @Payload() data: any,
  ) {
    return this.catalog.reviewProduct(
      data.id,
      { id: data.actorId, role: 'admin' },
      data.input,
    );
  }
  @MessagePattern({ cmd: 'admin_catalog_product_codes' }) productCodes(
    @Payload() data: any,
  ) {
    return this.catalog.updateProductCodes(
      data.id,
      { id: data.actorId, role: 'admin' },
      data.input,
    );
  }
  @MessagePattern({ cmd: 'admin_catalog_associate_request' }) associateRequest(
    @Payload() data: any,
  ) {
    return this.catalog.associateRequestProduct(
      { id: data.actorId, role: 'admin' },
      data.input,
    );
  }
  @MessagePattern({ cmd: 'admin_catalog_duplicate_products' }) duplicates(
    @Payload() data: any,
  ) {
    return this.catalog.duplicateProducts(data.query);
  }
  @MessagePattern({ cmd: 'admin_catalog_merge_products' }) merge(
    @Payload() data: any,
  ) {
    return this.catalog.mergeProducts(
      { id: data.actorId, role: 'admin' },
      data.input,
    );
  }
}
