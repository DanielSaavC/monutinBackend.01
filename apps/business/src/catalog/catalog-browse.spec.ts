import { CatalogService } from './catalog.service';
import {
  BusinessInventoryItem,
  CatalogImage,
  ProductCode,
} from './entities/catalog.entity';
import { Product } from '../entities/business.entity';

const queryBuilder = () => {
  const qb: Record<string, jest.Mock> = {};
  for (const method of [
    'where',
    'andWhere',
    'orderBy',
    'addOrderBy',
    'skip',
    'take',
    'innerJoinAndSelect',
    'leftJoinAndSelect',
  ]) {
    qb[method] = jest.fn().mockReturnValue(qb);
  }
  qb.getManyAndCount = jest.fn();
  return qb;
};

describe('CatalogService.browse', () => {
  let service: CatalogService;
  let inventoryQb: ReturnType<typeof queryBuilder>;
  let legacyQb: ReturnType<typeof queryBuilder>;
  let codeFind: jest.Mock;
  let imageFind: jest.Mock;

  beforeEach(() => {
    inventoryQb = queryBuilder();
    legacyQb = queryBuilder();
    const business = {
      id: 'business-1',
      name: 'Pampeño',
      category: 'Restaurantes',
      businessTypeCode: 'RESTAURANTS',
      mainImagePath: '',
      imageUrl: 'https://example.com/pampeno.jpg',
      zone: 'Centro',
      address: 'Plaza principal',
      isOpen: true,
      rating: 4.8,
      isActive: true,
      isApproved: true,
    };
    inventoryQb.getManyAndCount.mockResolvedValue([
      [
        {
          id: 'inventory-1',
          sku: 'HAM-1',
          price: 35,
          previousPrice: null,
          currency: 'BOB',
          stock: 10,
          availability: 'available',
          saleUnit: 'unit',
          promotion: null,
          preparationMinutes: 15,
          pickupAvailable: true,
          deliveryAvailable: true,
          businessImageUrl: null,
          createdAt: new Date('2026-07-01T00:00:00Z'),
          updatedAt: new Date('2026-08-01T00:00:00Z'),
          business,
          product: {
            id: 'global-1',
            name: 'Hamburguesa clásica',
            normalizedName: 'hamburguesa clasica',
            commercialName: 'Hamburguesa clásica',
            brand: '',
            description: 'Carne y queso',
            categoryId: 'category-1',
            subcategoryId: null,
            categoryName: 'Hamburguesas',
            subcategoryName: null,
            images: ['https://example.com/hamburguesa.jpg'],
            presentation: '',
            unit: 'unit',
            measure: null,
            technicalAttributes: {},
            keywords: ['hamburguesa'],
            synonyms: [],
            createdAt: new Date('2026-07-01T00:00:00Z'),
            updatedAt: new Date('2026-07-30T00:00:00Z'),
          },
        },
      ],
      1,
    ]);
    legacyQb.getManyAndCount.mockResolvedValue([
      [
        {
          id: 'legacy-1',
          name: 'Hamburguesa doble',
          description: 'Doble carne',
          price: 42,
          imageUrl: 'https://example.com/doble.jpg',
          businessType: 'Restaurantes',
          categoryName: 'Hamburguesas',
          subcategoryName: 'Dobles',
          barcode: null,
          brand: '',
          keywords: [],
          stock: 5,
          isAvailable: true,
          isActive: true,
          category: null,
          business: { ...business, id: 'business-2', name: 'Kingdom' },
          createdAt: new Date('2026-06-01T00:00:00Z'),
          updatedAt: new Date('2026-07-20T00:00:00Z'),
        },
      ],
      1,
    ]);
    codeFind = jest.fn().mockResolvedValue([]);
    imageFind = jest.fn().mockResolvedValue([]);
    const dataSource = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === BusinessInventoryItem) {
          return { createQueryBuilder: jest.fn().mockReturnValue(inventoryQb) };
        }
        if (entity === Product) {
          return { createQueryBuilder: jest.fn().mockReturnValue(legacyQb) };
        }
        if (entity === ProductCode) return { find: codeFind };
        if (entity === CatalogImage) return { find: imageFind };
        throw new Error('Unexpected repository');
      }),
    };
    service = new CatalogService(
      dataSource as any,
      { get: jest.fn() } as any,
      {} as any,
      {} as any,
    );
  });

  it('returns one directly purchasable row per inventory or legacy product', async () => {
    const offers = jest.spyOn(service, 'offers');

    const result = await service.browse({
      q: 'hamburguesa',
      categoryId: 'category-1',
      businessTypeCode: 'RESTAURANTS',
      zone: 'Centro',
      catalogMode: 'PERECEDEROS',
      sort: 'recent',
      limit: 20,
      offset: 0,
    });

    expect(result).toMatchObject({
      total: 2,
      page: 1,
      pageSize: 20,
      items: [
        {
          product: {
            id: 'global-1',
            categoryId: 'category-1',
            categoryName: 'Hamburguesas',
          },
          offer: {
            id: 'inventory-1',
            inventoryId: 'inventory-1',
            productId: 'global-1',
            businessId: 'business-1',
            businessName: 'Pampeño',
            businessTypeCode: 'RESTAURANTS',
            price: 35,
            currency: 'BOB',
            stock: 10,
            availability: 'available',
          },
        },
        {
          product: { id: 'legacy-1', source: 'business' },
          offer: {
            inventoryId: 'legacy-1',
            businessId: 'business-2',
            businessName: 'Kingdom',
            availability: 'available',
          },
        },
      ],
    });
    expect(offers).not.toHaveBeenCalled();
    expect(codeFind).toHaveBeenCalledTimes(1);
    expect(imageFind).toHaveBeenCalledTimes(2);
    expect(inventoryQb.where).toHaveBeenCalledWith(
      'browseInventory.isActive = true',
    );
    expect(
      inventoryQb.andWhere.mock.calls.map(([condition]) => String(condition)),
    ).toEqual(
      expect.arrayContaining([
        '(browseInventory.stock IS NULL OR browseInventory.stock > 0)',
        'browseBusiness.isActive = true',
        'browseBusiness.isApproved = true',
      ]),
    );
    expect(
      legacyQb.andWhere.mock.calls
        .map(([condition]) => String(condition))
        .join('\n'),
    ).toEqual(expect.stringContaining('browse_linked_inventory'));
    expect(
      inventoryQb.andWhere.mock.calls
        .map(([condition]) => String(condition))
        .join('\n'),
    ).toEqual(expect.stringContaining('browseInventoryModeBusinessTypes'));
  });

  it('maps MATERIALES to every business type outside the perishable set', async () => {
    await service.browse({ catalogMode: 'MATERIALES' });

    expect(
      inventoryQb.andWhere.mock.calls
        .map(([condition]) => String(condition))
        .join('\n'),
    ).toEqual(
      expect.stringContaining('NOT IN (:...browseInventoryModeBusinessTypes)'),
    );
    expect(inventoryQb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('NOT IN (:...browseInventoryModeBusinessTypes)'),
      {
        browseInventoryModeBusinessTypes: [
          'RESTAURANTS',
          'PASTRY',
          'MARKETS',
          'LIQUOR',
        ],
      },
    );
  });

  it('rejects unsupported browse sorting instead of returning unstable pages', async () => {
    await expect(service.browse({ sort: 'price' })).rejects.toThrow(
      'El orden de productos no es válido.',
    );
    expect(inventoryQb.getManyAndCount).not.toHaveBeenCalled();
  });
});
