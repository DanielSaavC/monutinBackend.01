import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { PrivateImageStorage } from '../visual-requests/storage/private-image.storage';
import { CatalogCodeService } from './catalog-code.service';
import { CatalogService } from './catalog.service';
import { GlobalProduct, ProductCode } from './entities/catalog.entity';

describe('CatalogService exact code lookup', () => {
  const normalizedCode = '4006381333931';

  function fixture(product: GlobalProduct | null) {
    const productCodes = {
      findOne: jest.fn().mockResolvedValue(
        product
          ? {
              normalizedCode,
              isActive: true,
              product,
            }
          : null,
      ),
    };
    const dataSource = {
      getRepository: jest.fn((entity) => {
        if (entity === ProductCode) return productCodes;
        return {};
      }),
    };
    const config = new ConfigService({
      INTERNAL_QR_SIGNING_SECRET: 'catalog-lookup-test-secret',
    });
    const service = new CatalogService(
      dataSource as unknown as DataSource,
      config,
      new CatalogCodeService(config),
      {} as PrivateImageStorage,
    );
    return { service, productCodes };
  }

  it('returns a clear not-found result without inventing a product', async () => {
    const { service, productCodes } = fixture(null);
    const offers = jest.spyOn(service, 'offers');

    await expect(service.resolveCode(normalizedCode)).resolves.toEqual({
      found: false,
      code: normalizedCode,
      codeType: 'EAN_13',
      canCreateRequest: true,
      businessOffers: [],
    });
    expect(productCodes.findOne).toHaveBeenCalledWith({
      where: { normalizedCode, isActive: true },
      relations: { product: true },
    });
    expect(offers).not.toHaveBeenCalled();
  });

  it('returns the approved active product and its real business offers', async () => {
    const product = {
      id: 'product-1',
      name: 'Producto existente',
      normalizedName: 'producto existente',
      status: 'approved',
      isActive: true,
    } as GlobalProduct;
    const { service } = fixture(product);
    const publicView = { id: product.id, name: product.name };
    const businessOffers = [{ id: 'inventory-1', businessId: 'business-1' }];
    jest.spyOn(service as any, 'publicProduct').mockResolvedValue(publicView);
    const offerResult: Awaited<ReturnType<CatalogService['offers']>> = {
      items: businessOffers,
      total: businessOffers.length,
      limit: 20,
      offset: 0,
      page: 1,
      pageSize: 20,
    } as Awaited<ReturnType<CatalogService['offers']>>;
    const offers = jest.spyOn(service, 'offers').mockResolvedValue(offerResult);

    await expect(
      service.resolveCode(normalizedCode, { delivery: true }),
    ).resolves.toEqual({
      found: true,
      code: normalizedCode,
      codeType: 'EAN_13',
      canCreateRequest: false,
      product: publicView,
      businessOffers,
    });
    expect(offers).toHaveBeenCalledWith(product.id, { delivery: true });
  });
});
