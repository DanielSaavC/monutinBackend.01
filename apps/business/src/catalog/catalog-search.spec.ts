import { CatalogService } from './catalog.service';
import {
  BusinessInventoryItem,
  CatalogImage,
  GlobalProduct,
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
    'innerJoin',
    'innerJoinAndSelect',
    'leftJoinAndSelect',
    'select',
    'addSelect',
    'setParameters',
    'groupBy',
  ]) {
    qb[method] = jest.fn().mockReturnValue(qb);
  }
  qb.getManyAndCount = jest.fn();
  qb.getRawMany = jest.fn();
  return qb;
};

const product = (id: string, name: string): GlobalProduct =>
  ({
    id,
    name,
    normalizedName: name.toLowerCase(),
    commercialName: name,
    brand: 'ACME',
    description: '',
    categoryId: 'category-1',
    subcategoryId: 'subcategory-1',
    categoryName: 'Repuestos',
    subcategoryName: 'Motor',
    images: [],
    presentation: '',
    unit: 'unit',
    measure: null,
    technicalAttributes: {},
  }) as GlobalProduct;

describe('CatalogService.search', () => {
  let service: CatalogService;
  let productQb: ReturnType<typeof queryBuilder>;
  let legacyProductQb: ReturnType<typeof queryBuilder>;
  let inventoryQb: ReturnType<typeof queryBuilder>;
  let codeFind: jest.Mock;
  let imageFind: jest.Mock;

  beforeEach(() => {
    productQb = queryBuilder();
    legacyProductQb = queryBuilder();
    inventoryQb = queryBuilder();
    productQb.getManyAndCount.mockResolvedValue([[], 0]);
    legacyProductQb.getManyAndCount.mockResolvedValue([[], 0]);
    inventoryQb.getRawMany.mockResolvedValue([]);
    codeFind = jest.fn().mockResolvedValue([]);
    imageFind = jest.fn().mockResolvedValue([]);
    const productRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(productQb),
    };
    const inventoryRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(inventoryQb),
    };
    const legacyProductRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(legacyProductQb),
    };
    const codeRepository = { find: codeFind };
    const imageRepository = { find: imageFind };
    const dataSource = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === GlobalProduct) return productRepository;
        if (entity === BusinessInventoryItem) return inventoryRepository;
        if (entity === Product) return legacyProductRepository;
        if (entity === ProductCode) return codeRepository;
        if (entity === CatalogImage) return imageRepository;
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

  it('pagina en SQL todo el catálogo y carga agregados, códigos e imágenes por lote', async () => {
    const first = product('product-1', 'Filtro de aceite');
    const second = product('product-2', 'Filtro de aire');
    productQb.getManyAndCount.mockResolvedValue([[first, second], 412]);
    inventoryQb.getRawMany.mockResolvedValue([
      {
        productId: first.id,
        businessOfferCount: '3',
        minimumPrice: '12.50',
        businessId: 'business-1',
        businessName: 'Farmacorp',
        businessImageUrl: 'https://example.com/farmacorp.png',
        businessCategory: 'Farmacias',
        businessIsOpen: true,
      },
    ]);
    codeFind.mockResolvedValue([
      {
        globalProductId: first.id,
        normalizedCode: '7501234567893',
        codeType: 'EAN_13',
        isPrimary: true,
      },
    ]);
    const offers = jest.spyOn(service, 'offers');

    const result = await service.search({
      q: 'filtro aceite',
      categoryId: 'category-1',
      subcategoryId: 'subcategory-1',
      brand: 'ACME',
      includeBusinessProducts: true,
      page: 1,
      pageSize: 2,
    });

    expect(productQb.skip).toHaveBeenCalledWith(0);
    expect(productQb.take).toHaveBeenCalledWith(2);
    expect(legacyProductQb.skip).toHaveBeenCalledWith(0);
    expect(legacyProductQb.take).toHaveBeenCalledWith(2);
    expect(productQb.getManyAndCount).toHaveBeenCalledTimes(1);
    expect(productQb.andWhere).toHaveBeenCalledWith(
      'product.categoryId = :categoryId',
      { categoryId: 'category-1' },
    );
    expect(productQb.andWhere).toHaveBeenCalledWith(
      'product.subcategoryId = :subcategoryId',
      { subcategoryId: 'subcategory-1' },
    );
    expect(inventoryQb.where).toHaveBeenCalledWith(
      'inventory.globalProductId IN (:...productIds)',
      { productIds: [first.id, second.id] },
    );
    expect(offers).not.toHaveBeenCalled();
    expect(codeFind).toHaveBeenCalledTimes(1);
    expect(imageFind).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      total: 412,
      page: 1,
      pageSize: 2,
      limit: 2,
      offset: 0,
      items: [
        {
          id: first.id,
          barcode: '7501234567893',
          source: 'catalog',
          price: 12.5,
          businessOfferCount: 3,
          minimumPrice: 12.5,
          businessId: 'business-1',
          businessName: 'Farmacorp',
          businessImageUrl: 'https://example.com/farmacorp.png',
          businessCategory: 'Farmacias',
          businessIsOpen: true,
        },
        {
          id: second.id,
          source: 'catalog',
          price: null,
          businessOfferCount: 0,
          minimumPrice: null,
        },
      ],
    });
  });

  it('aplica disponibilidad y filtros de oferta antes de paginar when onlyAvailable', async () => {
    const item = product('product-1', 'Llave combinada');
    productQb.getManyAndCount.mockResolvedValue([[item], 301]);
    inventoryQb.getRawMany.mockResolvedValue([
      {
        productId: item.id,
        businessOfferCount: '1',
        minimumPrice: '20',
      },
    ]);

    await service.search({
      onlyAvailable: true,
      inStock: true,
      includeBusinessProducts: true,
      pickup: true,
      delivery: true,
      openNow: true,
      businessTypeCode: 'REPAIRS_TOOLS',
      minPrice: 10,
      maxPrice: 50,
      radiusKm: 8,
      lat: -17.39,
      lng: -66.16,
      limit: 10,
    });

    const existsCall = productQb.andWhere.mock.calls.find(
      ([condition]) =>
        typeof condition === 'string' && condition.includes('EXISTS'),
    );
    expect(existsCall).toBeDefined();
    expect(existsCall![0]).toEqual(
      expect.stringContaining('"search_inventory"."stock" IS NULL'),
    );
    expect(existsCall![0]).toEqual(
      expect.stringContaining('"search_inventory"."pickupAvailable" = true'),
    );
    expect(existsCall![0]).toEqual(
      expect.stringContaining('"search_business"."isApproved" = true'),
    );
    expect(existsCall![0]).toEqual(expect.stringContaining('6371 * 2'));
    expect(existsCall![1]).toMatchObject({
      catalogBusinessTypeCode: 'REPAIRS_TOOLS',
      catalogMinPrice: 10,
      catalogMaxPrice: 50,
      catalogLatitude: -17.39,
      catalogLongitude: -66.16,
      catalogMaxDistanceKm: 8,
    });
    expect(
      inventoryQb.andWhere.mock.calls.map(([condition]) => condition),
    ).toEqual(
      expect.arrayContaining([
        '"inventory"."isActive" = true',
        '"business"."isActive" = true',
        '"business"."isApproved" = true',
        '("inventory"."stock" IS NULL OR "inventory"."stock" > 0)',
        '"inventory"."pickupAvailable" = true',
        '"inventory"."deliveryAvailable" = true',
        '"business"."isOpen" = true',
      ]),
    );
    expect(
      legacyProductQb.andWhere.mock.calls.map(([condition]) => condition),
    ).toEqual(
      expect.arrayContaining([
        'legacyBusiness.isActive = true',
        'legacyBusiness.isApproved = true',
        'legacyProduct.isAvailable = true',
        '(legacyProduct.stock IS NULL OR legacyProduct.stock > 0)',
      ]),
    );
  });

  it('busca sin tildes y parcialmente en todos los campos públicos', async () => {
    await service.search({
      q: '  Farmacía   infantil  ',
      includeBusinessProducts: true,
    });

    const catalogConditions = productQb.andWhere.mock.calls
      .map(([condition]) => String(condition))
      .join('\n');
    expect(catalogConditions).toEqual(
      expect.stringContaining('"product"."description"'),
    );
    expect(catalogConditions).toEqual(
      expect.stringContaining('"product"."categoryName"'),
    );
    expect(catalogConditions).toEqual(
      expect.stringContaining('"product"."subcategoryName"'),
    );
    expect(catalogConditions).toEqual(
      expect.stringContaining('"product"."keywords"'),
    );
    expect(catalogConditions).toEqual(
      expect.stringContaining('"product"."synonyms"'),
    );
    expect(productQb.andWhere).toHaveBeenCalledWith(expect.any(String), {
      catalogSearch0: '%farmacia%',
    });
    expect(productQb.andWhere).toHaveBeenCalledWith(expect.any(String), {
      catalogSearch1: '%infantil%',
    });

    const legacyConditions = legacyProductQb.andWhere.mock.calls
      .map(([condition]) => String(condition))
      .join('\n');
    expect(legacyConditions).toEqual(
      expect.stringContaining('"legacyProduct"."description"'),
    );
    expect(legacyConditions).toEqual(
      expect.stringContaining('"legacyProduct"."categoryName"'),
    );
    expect(legacyConditions).toEqual(
      expect.stringContaining('"legacyProduct"."keywords"'),
    );
    expect(legacyProductQb.andWhere).toHaveBeenCalledWith(expect.any(String), {
      legacySearch0: '%farmacia%',
    });
  });

  it('incluye platos legacy con datos de negocio y precio', async () => {
    legacyProductQb.getManyAndCount.mockResolvedValue([
      [
        {
          id: 'legacy-1',
          name: 'Silpancho especial',
          description: 'Plato cochabambino',
          price: 42,
          imageUrl: 'https://example.com/silpancho.jpg',
          businessType: 'Restaurantes',
          categoryName: 'Platos',
          subcategoryName: 'Tradicionales',
          barcode: null,
          brand: '',
          keywords: ['comida', 'boliviana'],
          business: {
            id: 'business-legacy',
            name: 'Pampeño',
            category: 'Restaurantes',
            imageUrl: 'https://example.com/pampeno.png',
            mainImagePath: '',
            isOpen: true,
          },
          category: { id: 'category-legacy', name: 'Platos' },
        },
      ],
      1,
    ]);

    const result = await service.search({
      q: 'silpancho',
      includeBusinessProducts: true,
    });

    expect(result).toMatchObject({
      total: 1,
      items: [
        {
          id: 'legacy-1',
          source: 'business',
          name: 'Silpancho especial',
          price: 42,
          minimumPrice: 42,
          businessOfferCount: 1,
          businessId: 'business-legacy',
          businessName: 'Pampeño',
          businessImageUrl: 'https://example.com/pampeno.png',
          businessCategory: 'Restaurantes',
          businessIsOpen: true,
        },
      ],
    });
    expect(legacyProductQb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('"linked_inventory"."legacyProductId"'),
    );
  });

  it('conserva el total aunque la página solicitada esté vacía', async () => {
    productQb.getManyAndCount.mockResolvedValue([[], 330]);

    const result = await service.search({ page: 34, limit: 10 });

    expect(result).toMatchObject({
      items: [],
      total: 330,
      page: 34,
      pageSize: 10,
      offset: 330,
    });
    expect(inventoryQb.getRawMany).not.toHaveBeenCalled();
    expect(legacyProductQb.getManyAndCount).not.toHaveBeenCalled();
    expect(codeFind).not.toHaveBeenCalled();
    expect(imageFind).not.toHaveBeenCalled();
  });
});
