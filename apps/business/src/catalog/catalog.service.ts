import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import { DataSource, In, Repository } from 'typeorm';
import { Business, Category, Product } from '../entities/business.entity';
import {
  BusinessQuotation,
  DynamicCategoryField,
  QuotationRequest,
  UncoveredDemandReport,
  UncoveredDemandStatus,
} from '../visual-requests/entities/visual-request.entity';
import { PRIVATE_IMAGE_STORAGE } from '../visual-requests/storage/private-image.storage';
import type { PrivateImageStorage } from '../visual-requests/storage/private-image.storage';
import { CatalogCodeService, ResolvedCode } from './catalog-code.service';
import {
  BusinessInventoryItem,
  BusinessSpecialty,
  BusinessTypeDefinition,
  CatalogAuditEvent,
  CatalogImage,
  CatalogOption,
  GlobalProduct,
  ProductCode,
  VehicleBrand,
  VehicleModel,
} from './entities/catalog.entity';
import {
  catalogDistanceKm,
  normalizeCatalogText,
  sortCatalogOffers,
} from './catalog.util';

type Actor = { id: string; role: string };

const BROWSE_PERISHABLE_BUSINESS_TYPES = [
  'RESTAURANTS',
  'PASTRY',
  'MARKETS',
  'LIQUOR',
] as const;

type CatalogBrowseMode = 'PERECEDEROS' | 'MATERIALES';

@Injectable()
export class CatalogService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly codes: CatalogCodeService,
    @Inject(PRIVATE_IMAGE_STORAGE)
    private readonly storage: PrivateImageStorage,
  ) {}

  async businessTypes(activeOnly = true) {
    const items = await this.repo(BusinessTypeDefinition).find({
      where: activeOnly ? { isActive: true } : {},
      order: { displayOrder: 'ASC', name: 'ASC' },
    });
    return { items, total: items.length };
  }

  async catalogOptions(type?: string, activeOnly = true) {
    const qb = this.repo(CatalogOption)
      .createQueryBuilder('option')
      .orderBy('option.catalogType', 'ASC')
      .addOrderBy('option.sortOrder', 'ASC')
      .addOrderBy('option.label', 'ASC');
    if (type) qb.andWhere('option.catalogType = :type', { type });
    if (activeOnly) qb.andWhere('option.isActive = true');
    const items = await qb.getMany();
    return { items, total: items.length };
  }

  async categoryTree(businessTypeCode?: string, includeInactive = false) {
    const normalizedBusinessTypeCode = String(businessTypeCode ?? '')
      .trim()
      .toUpperCase();
    const qb = this.repo(Category)
      .createQueryBuilder('category')
      .orderBy('category.level', 'ASC')
      .addOrderBy('category.sortOrder', 'ASC')
      .addOrderBy('category.name', 'ASC');
    if (!includeInactive) qb.andWhere('category.isActive = true');
    if (normalizedBusinessTypeCode && includeInactive) {
      qb.andWhere('category.businessTypeCode = :businessTypeCode', {
        businessTypeCode: normalizedBusinessTypeCode,
      });
    }
    let categories = await qb.getMany();
    if (normalizedBusinessTypeCode && !includeInactive) {
      const usedCategoryQb = this.repo(Category)
        .createQueryBuilder('usedCategory')
        .where('usedCategory.isActive = true')
        .andWhere('usedCategory.businessTypeCode IS NULL');
      const inventoryBusinessType = this.browseBusinessTypeExpression(
        'used_inventory_business',
      );
      const legacyBusinessType = this.browseBusinessTypeExpression(
        'used_legacy_business',
      );
      const usedCategoryName = `BTRIM(${this.normalizedSearchExpression(
        'usedCategory',
        ['name'],
      )})`;
      const globalCategoryName = `BTRIM(${this.normalizedSearchExpression(
        'used_global_product',
        ['categoryName'],
      )})`;
      const globalSubcategoryName = `BTRIM(${this.normalizedSearchExpression(
        'used_global_product',
        ['subcategoryName'],
      )})`;
      const legacyCategoryName = `BTRIM(${this.normalizedSearchExpression(
        'used_legacy_product',
        ['categoryName'],
      )})`;
      const legacySubcategoryName = `BTRIM(${this.normalizedSearchExpression(
        'used_legacy_product',
        ['subcategoryName'],
      )})`;
      usedCategoryQb.andWhere(
        `(
          EXISTS (
            SELECT 1
            FROM "global_products" "used_global_product"
            INNER JOIN "business_inventory_items" "used_inventory"
              ON "used_inventory"."globalProductId" = "used_global_product"."id"
            INNER JOIN "businesses" "used_inventory_business"
              ON "used_inventory_business"."id" = "used_inventory"."businessId"
            WHERE "used_global_product"."isActive" = true
              AND "used_global_product"."status" = 'approved'
              AND "used_inventory"."isActive" = true
              AND "used_inventory"."availability" IN ('available', 'limited', 'on_order')
              AND ("used_inventory"."stock" IS NULL OR "used_inventory"."stock" > 0)
              AND "used_inventory_business"."isActive" = true
              AND "used_inventory_business"."isApproved" = true
              AND ${inventoryBusinessType} = :usedCategoryBusinessTypeCode
              AND (
                "used_global_product"."categoryId" = "usedCategory"."id"::text
                OR "used_global_product"."subcategoryId" = "usedCategory"."id"::text
                OR ${globalCategoryName} = ${usedCategoryName}
                OR ${globalSubcategoryName} = ${usedCategoryName}
              )
          )
          OR EXISTS (
            SELECT 1
            FROM "products" "used_legacy_product"
            INNER JOIN "businesses" "used_legacy_business"
              ON "used_legacy_business"."id" = "used_legacy_product"."businessId"
            WHERE "used_legacy_product"."isActive" = true
              AND "used_legacy_product"."isAvailable" = true
              AND ("used_legacy_product"."stock" IS NULL OR "used_legacy_product"."stock" > 0)
              AND "used_legacy_business"."isActive" = true
              AND "used_legacy_business"."isApproved" = true
              AND ${legacyBusinessType} = :usedCategoryBusinessTypeCode
              AND (
                "used_legacy_product"."categoryId" = "usedCategory"."id"
                OR ${legacyCategoryName} = ${usedCategoryName}
                OR ${legacySubcategoryName} = ${usedCategoryName}
              )
          )
        )`,
        { usedCategoryBusinessTypeCode: normalizedBusinessTypeCode },
      );
      const usedUntypedCategories = await usedCategoryQb.getMany();
      const byId = new Map(
        categories.map((category) => [category.id, category]),
      );
      const includedIds = new Set(
        categories
          .filter(
            (category) =>
              category.businessTypeCode === normalizedBusinessTypeCode,
          )
          .map((category) => category.id),
      );
      for (const category of usedUntypedCategories) {
        includedIds.add(category.id);
      }
      for (const categoryId of [...includedIds]) {
        let cursor = byId.get(categoryId);
        const visited = new Set<string>();
        while (cursor?.parentId && !visited.has(cursor.parentId)) {
          visited.add(cursor.parentId);
          const parent = byId.get(cursor.parentId);
          if (!parent) break;
          includedIds.add(parent.id);
          cursor = parent;
        }
      }
      categories = categories.filter((category) =>
        includedIds.has(category.id),
      );
    }
    const byParent = new Map<string | null, Category[]>();
    for (const category of categories) {
      const key = category.parentId ?? null;
      byParent.set(key, [...(byParent.get(key) ?? []), category]);
    }
    const build = (category: Category): any => ({
      ...category,
      children: (byParent.get(category.id) ?? []).map(build),
    });
    const items = (byParent.get(null) ?? []).map(build);
    return { items, total: categories.length };
  }

  async formSchema(categoryId: string) {
    const category = await this.repo(Category).findOneBy({ id: categoryId });
    if (!category || !category.isActive) {
      throw new NotFoundException('Categoría no encontrada.');
    }
    const ancestorIds: string[] = [];
    let cursor: Category | null = category;
    while (cursor && !ancestorIds.includes(cursor.id)) {
      ancestorIds.unshift(cursor.id);
      cursor = cursor.parentId
        ? await this.repo(Category).findOneBy({ id: cursor.parentId })
        : null;
    }
    const fields = await this.repo(DynamicCategoryField).find({
      where: [
        { categoryId: In(ancestorIds) },
        { subcategoryId: In(ancestorIds) },
      ],
      order: { sortOrder: 'ASC' },
    });
    const fieldByKey = new Map<string, DynamicCategoryField>();
    for (const ancestorId of ancestorIds) {
      for (const field of fields.filter(
        (candidate) =>
          candidate.categoryId === ancestorId ||
          candidate.subcategoryId === ancestorId,
      )) {
        fieldByKey.set(field.fieldKey, field);
      }
    }
    const enriched = await Promise.all(
      [...fieldByKey.values()]
        .filter((field) => field.visible)
        .map(async (field) => {
          const dataSource = this.fieldDataSource(field.fieldKey);
          let options: unknown[] = field.options?.length ? field.options : [];
          if (!options.length && dataSource === 'vehicle-brands') {
            options = (await this.vehicleBrands(false)).items.map((brand) => ({
              value: brand.id,
              label: brand.name,
              code: brand.code,
            }));
          } else if (
            !options.length &&
            dataSource &&
            dataSource !== 'vehicle-models'
          ) {
            options = (await this.catalogOptions(dataSource, true)).items.map(
              (option) => ({
                value: option.code,
                label: option.label,
                parentCode: option.parentCode,
                metadata: option.metadata,
              }),
            );
          }
          return { ...field, dataSource, options };
        }),
    );
    return {
      category,
      fields: enriched,
      steps: enriched.map((field, index) => ({
        number: index + 1,
        total: enriched.length,
        fieldKey: field.fieldKey,
        title: field.label,
      })),
    };
  }

  async vehicleBrands(includeInactive = false) {
    return this.pagedList(
      await this.repo(VehicleBrand).find({
        where: includeInactive ? {} : { isActive: true },
        order: { sortOrder: 'ASC', name: 'ASC' },
      }),
      0,
      1000,
    );
  }

  async vehicleModels(brandId: string, includeInactive = false) {
    const brand = await this.repo(VehicleBrand).findOneBy({ id: brandId });
    if (!brand) throw new NotFoundException('Marca no encontrada.');
    return this.pagedList(
      await this.repo(VehicleModel).find({
        where: { brandId, ...(includeInactive ? {} : { isActive: true }) },
        order: { sortOrder: 'ASC', name: 'ASC' },
      }),
      0,
      1000,
    );
  }

  async resolveCode(raw: unknown, query: any = {}) {
    const resolved = this.codes.resolve(raw);
    const product = await this.productForResolvedCode(resolved, false);
    if (!product) {
      return {
        found: false,
        code: resolved.normalizedCode,
        codeType: resolved.codeType,
        canCreateRequest: true,
        businessOffers: [],
      };
    }
    const offers = await this.offers(product.id, query);
    return {
      found: true,
      code: resolved.normalizedCode,
      codeType: resolved.codeType,
      canCreateRequest: offers.total === 0,
      product: await this.publicProduct(product),
      businessOffers: offers.items,
    };
  }

  async search(query: any = {}) {
    const q = normalizeCatalogText(query.q);
    const offset = this.offset(query);
    const limit = this.limit(query);
    const windowSize = offset + limit;
    const availableOnly =
      this.boolean(query.inStock) || this.boolean(query.onlyAvailable);
    const includeBusinessProducts = this.boolean(query.includeBusinessProducts);
    const catalogQb = this.repo(GlobalProduct)
      .createQueryBuilder('product')
      .where('product.isActive = true')
      .andWhere('product.status = :status', { status: 'approved' })
      .orderBy('product.normalizedName', 'ASC')
      .addOrderBy('product.id', 'ASC');
    this.applyNormalizedSearch(
      catalogQb,
      'product',
      [
        'normalizedName',
        'name',
        'commercialName',
        'brand',
        'description',
        'categoryName',
        'subcategoryName',
        'keywords',
        'synonyms',
      ],
      q,
      'catalogSearch',
    );
    if (query.categoryId)
      catalogQb.andWhere('product.categoryId = :categoryId', {
        categoryId: String(query.categoryId),
      });
    if (query.subcategoryId)
      catalogQb.andWhere('product.subcategoryId = :subcategoryId', {
        subcategoryId: String(query.subcategoryId),
      });
    if (query.brand)
      catalogQb.andWhere(
        `${this.normalizedSearchExpression('product', ['brand'])} = :brand`,
        { brand: normalizeCatalogText(query.brand) },
      );

    if (availableOnly) {
      const available = this.catalogOfferConditions(
        query,
        'search_inventory',
        'search_business',
      );
      catalogQb.andWhere(
        `EXISTS (
          SELECT 1
          FROM "business_inventory_items" "search_inventory"
          INNER JOIN "businesses" "search_business"
            ON "search_business"."id" = "search_inventory"."businessId"
          WHERE "search_inventory"."globalProductId" = "product"."id"
            AND ${available.conditions.join('\n            AND ')}
        )`,
        available.parameters,
      );
    }

    const legacyQb = this.repo(Product)
      .createQueryBuilder('legacyProduct')
      .innerJoinAndSelect('legacyProduct.business', 'legacyBusiness')
      .leftJoinAndSelect('legacyProduct.category', 'legacyCategory')
      .where('legacyProduct.isActive = true')
      .andWhere('legacyBusiness.isActive = true')
      .andWhere('legacyBusiness.isApproved = true')
      .andWhere(
        `NOT EXISTS (
          SELECT 1
          FROM "business_inventory_items" "linked_inventory"
          WHERE "linked_inventory"."legacyProductId" = "legacyProduct"."id"
            AND "linked_inventory"."isActive" = true
        )`,
      )
      .orderBy(
        this.normalizedSearchExpression('legacyProduct', ['name']),
        'ASC',
      )
      .addOrderBy('legacyProduct.id', 'ASC');
    this.applyNormalizedSearch(
      legacyQb,
      'legacyProduct',
      [
        'name',
        'brand',
        'description',
        'businessType',
        'categoryName',
        'subcategoryName',
        'keywords',
      ],
      q,
      'legacySearch',
    );
    if (query.categoryId) {
      legacyQb.andWhere('legacyCategory.id = :legacyCategoryId', {
        legacyCategoryId: String(query.categoryId),
      });
    }
    if (query.subcategoryId) {
      // Legacy products only persist the subcategory display name. They do
      // not have a stable subcategory id and therefore cannot satisfy this
      // catalog-specific filter.
      legacyQb.andWhere('1 = 0');
    }
    if (query.brand) {
      legacyQb.andWhere(
        `${this.normalizedSearchExpression('legacyProduct', ['brand'])} = :legacyBrand`,
        { legacyBrand: normalizeCatalogText(query.brand) },
      );
    }
    if (availableOnly) {
      legacyQb.andWhere('legacyProduct.isAvailable = true');
      if (this.boolean(query.inStock)) {
        legacyQb.andWhere(
          '(legacyProduct.stock IS NULL OR legacyProduct.stock > 0)',
        );
      }
    }

    const legacySearch = includeBusinessProducts
      ? legacyQb.skip(0).take(windowSize).getManyAndCount()
      : Promise.resolve([[], 0] as [Product[], number]);
    const [[products, catalogTotal], [legacyProducts, legacyTotal]] =
      await Promise.all([
        catalogQb.skip(0).take(windowSize).getManyAndCount(),
        legacySearch,
      ]);

    const productIds = products.map((product) => product.id);
    const aggregates = productIds.length
      ? await this.catalogSearchAggregates(productIds, query)
      : [];
    const aggregateByProduct = new Map(
      aggregates.map((row) => [String(row.productId), row]),
    );
    const publicProducts = await this.publicProductsBatch(products);
    const catalogItems = publicProducts.map((product, index) => {
      const aggregate = aggregateByProduct.get(product.id);
      const businessOfferCount = Math.max(
        0,
        Number(aggregate?.businessOfferCount ?? 0) || 0,
      );
      const parsedMinimum =
        aggregate?.minimumPrice == null ? null : Number(aggregate.minimumPrice);
      return {
        ...product,
        source: 'catalog',
        keywords: products[index]?.keywords ?? [],
        synonyms: products[index]?.synonyms ?? [],
        price:
          parsedMinimum != null && Number.isFinite(parsedMinimum)
            ? parsedMinimum
            : null,
        businessOfferCount,
        minimumPrice:
          parsedMinimum != null && Number.isFinite(parsedMinimum)
            ? parsedMinimum
            : null,
        businessId: String(aggregate?.businessId ?? ''),
        businessName: String(aggregate?.businessName ?? ''),
        businessImageUrl: String(aggregate?.businessImageUrl ?? ''),
        businessCategory: String(aggregate?.businessCategory ?? ''),
        businessIsOpen: this.databaseBoolean(aggregate?.businessIsOpen),
      };
    });
    const legacyItems = legacyProducts.map((product) => {
      const business = product.business;
      const price = Number(product.price);
      return {
        id: product.id,
        name: product.name,
        commercialName: product.name,
        normalizedName: normalizeCatalogText(product.name),
        brand: product.brand,
        description: product.description,
        barcode: product.barcode,
        codeType: null,
        categoryId: product.category?.id ?? null,
        subcategoryId: null,
        categoryName: product.categoryName || product.category?.name || null,
        subcategoryName: product.subcategoryName || null,
        images: product.imageUrl ? [product.imageUrl] : [],
        presentation: '',
        unit: 'unit',
        measure: null,
        keywords: product.keywords ?? [],
        synonyms: [],
        technicalAttributes: {},
        source: 'business',
        price: Number.isFinite(price) ? price : null,
        minimumPrice: Number.isFinite(price) ? price : null,
        businessOfferCount: 1,
        businessId: business?.id ?? '',
        businessName: business?.name ?? '',
        businessImageUrl: business?.mainImagePath || business?.imageUrl || '',
        businessCategory: business?.category ?? product.businessType ?? '',
        businessIsOpen: business?.isOpen === true,
      };
    });
    const items = [...catalogItems, ...legacyItems]
      .sort((left, right) => {
        const byName = normalizeCatalogText(left.name).localeCompare(
          normalizeCatalogText(right.name),
        );
        if (byName) return byName;
        const bySource = left.source.localeCompare(right.source);
        return bySource || String(left.id).localeCompare(String(right.id));
      })
      .slice(offset, offset + limit);
    return this.paged(items, catalogTotal + legacyTotal, query);
  }

  async browse(query: any = {}) {
    this.assertBrowseSort(query.sort);
    const q = normalizeCatalogText(query.q);
    const categoryId = String(query.categoryId ?? '').trim();
    const businessTypeCode = String(query.businessTypeCode ?? '')
      .trim()
      .toUpperCase();
    const zone = normalizeCatalogText(query.zone);
    const catalogMode = this.catalogBrowseMode(query.catalogMode);
    const offset = this.offset(query);
    const limit = this.limit(query);
    const windowSize = offset + limit;

    const inventoryQb = this.repo(BusinessInventoryItem)
      .createQueryBuilder('browseInventory')
      .innerJoinAndSelect('browseInventory.product', 'browseProduct')
      .innerJoinAndSelect('browseInventory.business', 'browseBusiness')
      .where('browseInventory.isActive = true')
      .andWhere(
        "browseInventory.availability IN ('available', 'limited', 'on_order')",
      )
      .andWhere('(browseInventory.stock IS NULL OR browseInventory.stock > 0)')
      .andWhere('browseProduct.isActive = true')
      .andWhere('browseProduct.status = :browseProductStatus', {
        browseProductStatus: 'approved',
      })
      .andWhere('browseBusiness.isActive = true')
      .andWhere('browseBusiness.isApproved = true');

    this.applyBrowseSearch(
      inventoryQb,
      'browseProduct',
      [
        'normalizedName',
        'name',
        'commercialName',
        'brand',
        'description',
        'categoryName',
        'subcategoryName',
        'keywords',
        'synonyms',
      ],
      'browseBusiness',
      q,
      'browseInventorySearch',
    );
    this.applyBrowseBusinessFilters(
      inventoryQb,
      'browseBusiness',
      businessTypeCode,
      zone,
      catalogMode,
      'browseInventory',
    );
    if (categoryId) {
      const categoryName = `BTRIM(${this.normalizedSearchExpression(
        'browseProduct',
        ['categoryName'],
      )})`;
      const subcategoryName = `BTRIM(${this.normalizedSearchExpression(
        'browseProduct',
        ['subcategoryName'],
      )})`;
      const selectedName = `BTRIM(${this.normalizedSearchExpression(
        'browse_selected_category',
        ['name'],
      )})`;
      inventoryQb.andWhere(
        `(
          browseProduct.categoryId = :browseInventoryCategoryId
          OR browseProduct.subcategoryId = :browseInventoryCategoryId
          OR EXISTS (
            SELECT 1
            FROM "categories" "browse_selected_category"
            WHERE "browse_selected_category"."id"::text = :browseInventoryCategoryId
              AND "browse_selected_category"."isActive" = true
              AND (
                ${categoryName} = ${selectedName}
                OR ${subcategoryName} = ${selectedName}
              )
          )
        )`,
        { browseInventoryCategoryId: categoryId },
      );
    }
    inventoryQb
      .orderBy('browseInventory.updatedAt', 'DESC')
      .addOrderBy('browseInventory.id', 'DESC');

    const legacyQb = this.repo(Product)
      .createQueryBuilder('browseLegacyProduct')
      .innerJoinAndSelect(
        'browseLegacyProduct.business',
        'browseLegacyBusiness',
      )
      .leftJoinAndSelect('browseLegacyProduct.category', 'browseLegacyCategory')
      .where('browseLegacyProduct.isActive = true')
      .andWhere('browseLegacyProduct.isAvailable = true')
      .andWhere(
        '(browseLegacyProduct.stock IS NULL OR browseLegacyProduct.stock > 0)',
      )
      .andWhere('browseLegacyBusiness.isActive = true')
      .andWhere('browseLegacyBusiness.isApproved = true')
      .andWhere(
        `NOT EXISTS (
          SELECT 1
          FROM "business_inventory_items" "browse_linked_inventory"
          WHERE "browse_linked_inventory"."legacyProductId" = "browseLegacyProduct"."id"
            AND "browse_linked_inventory"."isActive" = true
        )`,
      );

    this.applyBrowseSearch(
      legacyQb,
      'browseLegacyProduct',
      [
        'name',
        'brand',
        'description',
        'businessType',
        'categoryName',
        'subcategoryName',
        'keywords',
      ],
      'browseLegacyBusiness',
      q,
      'browseLegacySearch',
    );
    this.applyBrowseBusinessFilters(
      legacyQb,
      'browseLegacyBusiness',
      businessTypeCode,
      zone,
      catalogMode,
      'browseLegacy',
    );
    if (categoryId) {
      const categoryName = `BTRIM(${this.normalizedSearchExpression(
        'browseLegacyProduct',
        ['categoryName'],
      )})`;
      const subcategoryName = `BTRIM(${this.normalizedSearchExpression(
        'browseLegacyProduct',
        ['subcategoryName'],
      )})`;
      const selectedName = `BTRIM(${this.normalizedSearchExpression(
        'browse_selected_category',
        ['name'],
      )})`;
      legacyQb.andWhere(
        `(
          "browseLegacyCategory"."id"::text = :browseLegacyCategoryId
          OR EXISTS (
            SELECT 1
            FROM "categories" "browse_selected_category"
            WHERE "browse_selected_category"."id"::text = :browseLegacyCategoryId
              AND "browse_selected_category"."isActive" = true
              AND (
                ${categoryName} = ${selectedName}
                OR ${subcategoryName} = ${selectedName}
              )
          )
        )`,
        { browseLegacyCategoryId: categoryId },
      );
    }
    legacyQb
      .orderBy('browseLegacyProduct.updatedAt', 'DESC')
      .addOrderBy('browseLegacyProduct.id', 'DESC');

    const [inventoryResult, legacyResult] = await Promise.all([
      inventoryQb.skip(0).take(windowSize).getManyAndCount(),
      legacyQb.skip(0).take(windowSize).getManyAndCount(),
    ]);
    const [inventoryItems, inventoryTotal] = inventoryResult;
    const [legacyProducts, legacyTotal] = legacyResult;

    const globalProducts = [
      ...new Map(
        inventoryItems.map((item) => [item.product.id, item.product]),
      ).values(),
    ];
    const [publicProducts, inventoryImages] = await Promise.all([
      this.publicProductsBatch(globalProducts),
      this.imagesForOwnersBatch(
        'business_inventory',
        inventoryItems.map((item) => item.id),
      ),
    ]);
    const publicProductById = new Map(
      publicProducts.map((product) => [String(product.id), product]),
    );

    const inventoryRows = inventoryItems.map((item) => {
      const catalogProduct = item.product;
      const business = item.business;
      const publicProduct: any = publicProductById.get(catalogProduct.id) ?? {};
      const productImages = Array.isArray(publicProduct.images)
        ? publicProduct.images
        : [];
      const imageUrl =
        inventoryImages.get(item.id)?.[0]?.readUrl ||
        item.businessImageUrl ||
        this.publicImageUrl(productImages[0]);
      const businessImageUrl =
        business.mainImagePath || business.imageUrl || '';
      const resolvedBusinessTypeCode = this.browseBusinessTypeCode(business);
      return {
        key: item.id,
        sortAt: this.browseTimestamp(item.updatedAt ?? item.createdAt),
        value: {
          product: {
            ...publicProduct,
            id: catalogProduct.id,
            source: 'catalog',
            keywords: catalogProduct.keywords ?? [],
            synonyms: catalogProduct.synonyms ?? [],
            imageUrl: this.publicImageUrl(productImages[0]),
            updatedAt: catalogProduct.updatedAt,
          },
          offer: {
            id: item.id,
            inventoryId: item.id,
            productId: catalogProduct.id,
            source: 'catalog',
            productName: catalogProduct.commercialName || catalogProduct.name,
            productImageUrl: imageUrl,
            imageUrl,
            brand: catalogProduct.brand,
            presentation: catalogProduct.presentation,
            sku: item.sku,
            businessId: business.id,
            businessName: business.name,
            businessType: business.category,
            businessTypeCode: resolvedBusinessTypeCode,
            businessCategory: business.category,
            businessImageUrl,
            businessZone: business.zone,
            zone: business.zone,
            businessAddress: business.address,
            price: item.price,
            previousPrice: item.previousPrice,
            currency: item.currency,
            stock: item.stock,
            availability: item.availability,
            available: true,
            isAvailable: true,
            saleUnit: item.saleUnit,
            promotion: item.promotion,
            preparationMinutes: item.preparationMinutes,
            pickupAvailable: item.pickupAvailable,
            deliveryAvailable: item.deliveryAvailable,
            isOpen: business.isOpen,
            rating: business.rating,
            businessRating: business.rating,
            updatedAt: item.updatedAt,
            business: {
              id: business.id,
              name: business.name,
              category: business.category,
              businessTypeCode: resolvedBusinessTypeCode,
              imageUrl: businessImageUrl,
              zone: business.zone,
              address: business.address,
              isOpen: business.isOpen,
              rating: business.rating,
            },
          },
        },
      };
    });

    const legacyRows = legacyProducts.map((product) => {
      const business = product.business;
      const imageUrl = product.imageUrl ?? '';
      const businessImageUrl =
        business.mainImagePath || business.imageUrl || '';
      const resolvedBusinessTypeCode = this.browseBusinessTypeCode(business);
      return {
        key: product.id,
        sortAt: this.browseTimestamp(product.updatedAt ?? product.createdAt),
        value: {
          product: {
            id: product.id,
            name: product.name,
            commercialName: product.name,
            normalizedName: normalizeCatalogText(product.name),
            source: 'business',
            brand: product.brand,
            description: product.description,
            barcode: product.barcode,
            codeType: null,
            categoryId: product.category?.id ?? null,
            categoryName:
              product.categoryName || product.category?.name || null,
            subcategoryId: null,
            subcategoryName: product.subcategoryName || null,
            images: imageUrl ? [imageUrl] : [],
            imageUrl,
            presentation: '',
            unit: 'unit',
            measure: null,
            keywords: product.keywords ?? [],
            synonyms: [],
            technicalAttributes: {},
            updatedAt: product.updatedAt,
          },
          offer: {
            id: product.id,
            inventoryId: product.id,
            productId: product.id,
            source: 'business',
            productName: product.name,
            productImageUrl: imageUrl,
            imageUrl,
            brand: product.brand,
            presentation: '',
            sku: null,
            businessId: business.id,
            businessName: business.name,
            businessType: business.category || product.businessType,
            businessTypeCode: resolvedBusinessTypeCode,
            businessCategory: business.category,
            businessImageUrl,
            businessZone: business.zone,
            zone: business.zone,
            businessAddress: business.address,
            price: product.price,
            previousPrice: null,
            currency: 'BOB',
            stock: product.stock,
            availability: 'available',
            available: true,
            isAvailable: true,
            saleUnit: 'unit',
            promotion: null,
            preparationMinutes: 0,
            pickupAvailable: true,
            deliveryAvailable: true,
            isOpen: business.isOpen,
            rating: business.rating,
            businessRating: business.rating,
            updatedAt: product.updatedAt,
            business: {
              id: business.id,
              name: business.name,
              category: business.category,
              businessTypeCode: resolvedBusinessTypeCode,
              imageUrl: businessImageUrl,
              zone: business.zone,
              address: business.address,
              isOpen: business.isOpen,
              rating: business.rating,
            },
          },
        },
      };
    });

    const uniqueRows = new Map<
      string,
      { key: string; sortAt: number; value: any }
    >();
    for (const row of [...inventoryRows, ...legacyRows].sort((left, right) => {
      const byDate = right.sortAt - left.sortAt;
      return byDate || right.key.localeCompare(left.key);
    })) {
      if (!uniqueRows.has(row.key)) uniqueRows.set(row.key, row);
    }
    const items = [...uniqueRows.values()]
      .slice(offset, offset + limit)
      .map((row) => row.value);
    return this.paged(items, inventoryTotal + legacyTotal, query);
  }

  async offers(productId: string, query: any = {}) {
    const product = await this.repo(GlobalProduct).findOneBy({
      id: productId,
      isActive: true,
      status: 'approved',
    });
    if (!product) throw new NotFoundException('Producto no encontrado.');
    const qb = this.repo(BusinessInventoryItem)
      .createQueryBuilder('inventory')
      .innerJoinAndSelect('inventory.business', 'business')
      .where('inventory.globalProductId = :productId', { productId })
      .andWhere('inventory.isActive = true')
      .andWhere("inventory.availability <> 'unavailable'")
      .andWhere('business.isActive = true')
      .andWhere('business.isApproved = true');
    if (this.boolean(query.inStock)) {
      qb.andWhere('(inventory.stock IS NULL OR inventory.stock > 0)').andWhere(
        "inventory.availability IN ('available', 'limited', 'on_order')",
      );
    }
    if (this.boolean(query.pickup))
      qb.andWhere('inventory.pickupAvailable = true');
    if (this.boolean(query.delivery))
      qb.andWhere('inventory.deliveryAvailable = true');
    if (this.boolean(query.openNow)) qb.andWhere('business.isOpen = true');
    if (query.businessTypeCode) {
      qb.andWhere('business.businessTypeCode = :businessTypeCode', {
        businessTypeCode: String(query.businessTypeCode),
      });
    }
    if (Number.isFinite(Number(query.minPrice))) {
      qb.andWhere('inventory.price >= :minPrice', {
        minPrice: Number(query.minPrice),
      });
    }
    if (Number.isFinite(Number(query.maxPrice))) {
      qb.andWhere('inventory.price <= :maxPrice', {
        maxPrice: Number(query.maxPrice),
      });
    }
    const inventory = await qb.getMany();
    let rows = await Promise.all(
      inventory.map(async (item) => this.publicOffer(item, product, query)),
    );
    const distanceLimit =
      query.maxDistanceKm ?? query.radiusKm ?? query.distanceKm;
    if (
      distanceLimit !== undefined &&
      distanceLimit !== null &&
      distanceLimit !== ''
    ) {
      if (
        this.coordinateValue(query.latitude ?? query.lat, -90, 90) == null ||
        this.coordinateValue(query.longitude ?? query.lng, -180, 180) == null
      ) {
        throw new BadRequestException(
          'Se requiere ubicación válida para filtrar por distancia.',
        );
      }
      rows = rows.filter(
        (row) =>
          row.distanceKm != null && row.distanceKm <= Number(distanceLimit),
      );
    }
    rows = sortCatalogOffers(rows, this.sort(query.sort));
    const offset = this.offset(query);
    const limit = this.limit(query);
    return this.pagedList(rows, offset, limit);
  }

  async orderProducts(businessId: string, rawProductIds: unknown) {
    const productIds = this.stringList(rawProductIds);
    if (
      !productIds.length ||
      productIds.length > 100 ||
      productIds.some(
        (id) =>
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            id,
          ),
      )
    ) {
      throw new BadRequestException('La lista de productos no es válida.');
    }
    const [inventory, legacy] = await Promise.all([
      this.repo(BusinessInventoryItem).find({
        where: {
          id: In(productIds),
          businessId,
          isActive: true,
        },
        relations: { product: true },
      }),
      this.repo(Product)
        .createQueryBuilder('product')
        .innerJoinAndSelect('product.business', 'business')
        .where('product.id IN (:...productIds)', { productIds })
        .andWhere('business.id = :businessId', { businessId })
        .getMany(),
    ]);
    const rows = [
      ...inventory
        .filter(
          (item) =>
            item.product?.isActive && item.product.status === 'approved',
        )
        .map((item) => ({
          id: item.id,
          inventoryId: item.id,
          globalProductId: item.globalProductId,
          businessId: item.businessId,
          name: item.product.name,
          price: Number(item.price),
          stock: item.stock,
          availability: item.availability,
          isAvailable: item.availability !== 'unavailable',
          isActive: item.isActive,
          currency: item.currency,
          saleUnit: item.saleUnit,
          sourceType: 'business_inventory',
        })),
      ...legacy.map((product) => ({
        id: product.id,
        businessId,
        name: product.name,
        price: Number(product.price),
        stock: product.stock,
        isAvailable: product.isAvailable,
        isActive: product.isActive,
        currency: 'BOB',
        saleUnit: 'unit',
        sourceType: 'legacy_product',
      })),
    ];
    const byId = new Map(rows.map((row) => [row.id, row]));
    return productIds.map((id) => byId.get(id)).filter(Boolean);
  }

  async partnerResolveCode(
    businessIds: string[],
    actorId: string,
    raw: unknown,
  ) {
    this.assertBusinessIds(businessIds);
    const resolved = this.codes.resolve(raw);
    const product = await this.productForResolvedCode(resolved, true);
    const allowedProduct =
      product &&
      (product.status === 'approved' ||
        product.createdByUserId === actorId ||
        Boolean(
          await this.repo(BusinessInventoryItem).findOneBy({
            globalProductId: product.id,
            businessId: In(businessIds),
          }),
        ));
    if (!allowedProduct) {
      return {
        found: false,
        code: resolved.normalizedCode,
        codeType: resolved.codeType,
        canCreateGlobalProduct: true,
      };
    }
    const inventory = await this.repo(BusinessInventoryItem).findOne({
      where: {
        globalProductId: product.id,
        businessId: In(businessIds),
        isActive: true,
      },
    });
    return {
      found: true,
      code: resolved.normalizedCode,
      codeType: resolved.codeType,
      product: await this.partnerProduct(product),
      alreadyInBusinessInventory: Boolean(inventory),
      inventoryId: inventory?.id ?? null,
      inventory,
    };
  }

  async partnerProductSearch(
    businessIds: string[],
    actorId: string,
    query: any = {},
  ) {
    this.assertBusinessIds(businessIds);
    const q = normalizeCatalogText(query.q ?? query.code);
    const qb = this.repo(GlobalProduct)
      .createQueryBuilder('product')
      .leftJoinAndSelect('product.codes', 'code', 'code.isActive = true')
      .where('product.isActive = true')
      .andWhere(
        `(product.status = 'approved' OR product."createdByUserId" = :actorId OR EXISTS (
          SELECT 1 FROM business_inventory_items own
          WHERE own."globalProductId" = product.id
            AND own."businessId" IN (:...businessIds)
        ))`,
        { actorId, businessIds },
      )
      .orderBy('product.name', 'ASC');
    if (q) {
      qb.andWhere(
        '(LOWER(product.normalizedName) LIKE :q OR LOWER(product.name) LIKE :q OR LOWER(product.brand) LIKE :q OR LOWER(code.normalizedCode) LIKE :q)',
        { q: `%${q}%` },
      );
    }
    const [products, total] = await qb
      .skip(this.offset(query))
      .take(this.limit(query))
      .getManyAndCount();
    const inventories = products.length
      ? await this.repo(BusinessInventoryItem).findBy({
          globalProductId: In(products.map((product) => product.id)),
          businessId: In(businessIds),
          isActive: true,
        })
      : [];
    const ownByProduct = new Map(
      inventories.map((item) => [item.globalProductId, item]),
    );
    const items = await Promise.all(
      products.map(async (product) => {
        const item = ownByProduct.get(product.id);
        return {
          ...(await this.partnerProduct(product)),
          alreadyInBusinessInventory: Boolean(item),
          inventoryId: item?.id ?? null,
        };
      }),
    );
    return this.paged(items, total, query);
  }

  async partnerInventory(businessIds: string[], query: any = {}) {
    this.assertBusinessIds(businessIds);
    const qb = this.repo(BusinessInventoryItem)
      .createQueryBuilder('inventory')
      .innerJoinAndSelect('inventory.product', 'product')
      .where('inventory.businessId IN (:...businessIds)', { businessIds })
      .orderBy('inventory.updatedAt', 'DESC');
    if (!this.boolean(query.includeInactive))
      qb.andWhere('inventory.isActive = true');
    if (query.businessId) {
      if (!businessIds.includes(String(query.businessId)))
        throw new ForbiddenException();
      qb.andWhere('inventory.businessId = :businessId', {
        businessId: query.businessId,
      });
    }
    if (query.q) {
      qb.andWhere(
        '(product.name ILIKE :q OR product.brand ILIKE :q OR inventory.sku ILIKE :q)',
        {
          q: `%${String(query.q).trim()}%`,
        },
      );
    }
    const [items, total] = await qb
      .skip(this.offset(query))
      .take(this.limit(query))
      .getManyAndCount();
    return this.paged(
      await Promise.all(items.map((item) => this.partnerInventoryView(item))),
      total,
      query,
    );
  }

  async createInventory(businessIds: string[], actorId: string, input: any) {
    const businessId = this.ownedBusinessId(businessIds, input.businessId);
    return this.dataSource.transaction(async (manager) => {
      const business = await manager
        .getRepository(Business)
        .findOneBy({ id: businessId, isActive: true });
      if (!business) throw new NotFoundException('Negocio no encontrado.');
      let product: GlobalProduct | null = null;
      let resolved: ResolvedCode | null = null;
      if (input.code) {
        resolved = this.codes.resolve(input.code);
        if (resolved.kind === 'internal_qr') {
          product = await manager
            .getRepository(GlobalProduct)
            .findOneBy({ id: resolved.productId! });
        } else {
          const existingCode = await manager
            .getRepository(ProductCode)
            .findOne({
              where: {
                normalizedCode: resolved.normalizedCode,
                isActive: true,
              },
              relations: { product: true },
            });
          product = existingCode?.product ?? null;
        }
      }
      if (input.globalProductId) {
        const selected = await manager.getRepository(GlobalProduct).findOneBy({
          id: String(input.globalProductId),
          isActive: true,
        });
        if (!selected)
          throw new NotFoundException('Producto global no encontrado.');
        if (
          selected.status !== 'approved' &&
          selected.createdByUserId !== actorId
        ) {
          throw new NotFoundException('Producto global no encontrado.');
        }
        if (product && product.id !== selected.id) {
          throw new ConflictException(
            'El código ya pertenece a otro producto.',
          );
        }
        product = selected;
      }
      if (!product) {
        const data = input.globalProduct ?? input;
        const name = String(data.name ?? '').trim();
        if (!name)
          throw new BadRequestException('El producto requiere nombre.');
        const category = data.categoryId
          ? await manager
              .getRepository(Category)
              .findOneBy({ id: String(data.categoryId), isActive: true })
          : null;
        const subcategory = data.subcategoryId
          ? await manager
              .getRepository(Category)
              .findOneBy({ id: String(data.subcategoryId), isActive: true })
          : null;
        if (
          !category ||
          !subcategory ||
          !(await this.categoryDescendsFrom(
            manager.getRepository(Category),
            category,
            subcategory,
          ))
        ) {
          throw new BadRequestException(
            'Selecciona una categoría y subcategoría válidas.',
          );
        }
        const description = this.requiredText(data.description, 4000);
        const presentation = this.requiredText(data.presentation, 120);
        const unit = this.requiredCode(data.unit);
        product = await manager.getRepository(GlobalProduct).save(
          manager.getRepository(GlobalProduct).create({
            normalizedName: normalizeCatalogText(name),
            name: name.slice(0, 180),
            commercialName: this.text(data.commercialName, 180),
            brand: this.text(data.brand, 120),
            description,
            categoryId: category.id,
            subcategoryId: subcategory.id,
            categoryName: category.name,
            subcategoryName: subcategory.name,
            images: [],
            presentation,
            unit,
            measure: this.nullText(data.measure, 80),
            keywords: this.stringList(data.keywords),
            synonyms: this.stringList(data.synonyms),
            technicalAttributes: this.object(data.technicalAttributes),
            status: 'pending',
            createdByUserId: actorId,
            isActive: true,
          }),
        );
      }
      if (resolved?.kind === 'barcode') {
        const existing = await manager.getRepository(ProductCode).findOneBy({
          normalizedCode: resolved.normalizedCode,
          isActive: true,
        });
        if (existing && existing.globalProductId !== product.id) {
          throw new ConflictException(
            'El código ya pertenece a otro producto.',
          );
        }
        if (!existing) {
          await manager.getRepository(ProductCode).save(
            manager.getRepository(ProductCode).create({
              globalProductId: product.id,
              normalizedCode: resolved.normalizedCode,
              codeType: resolved.codeType,
              isPrimary: true,
              isActive: true,
              createdByUserId: actorId,
            }),
          );
        }
      }
      const existingInventory = await manager
        .getRepository(BusinessInventoryItem)
        .findOneBy({
          businessId,
          globalProductId: product.id,
        });
      if (existingInventory?.isActive) {
        throw new ConflictException(
          `El producto ya está en el inventario:${existingInventory.id}`,
        );
      }
      const price = this.money(input.price);
      const inventory = await manager.getRepository(BusinessInventoryItem).save(
        manager.getRepository(BusinessInventoryItem).create({
          ...(existingInventory ?? {}),
          businessId,
          globalProductId: product.id,
          legacyProductId: existingInventory?.legacyProductId ?? null,
          sku: this.nullText(input.sku, 100),
          price,
          previousPrice:
            input.previousPrice == null
              ? null
              : this.money(input.previousPrice),
          currency: this.currency(input.currency),
          stock: this.stock(input.stock),
          availability: this.availability(input.availability),
          saleUnit: this.text(input.saleUnit || product.unit || 'unit', 40),
          promotion: this.nullText(input.promotion, 300),
          preparationMinutes: this.minutes(input.preparationMinutes),
          pickupAvailable:
            input.pickupAvailable === undefined
              ? true
              : this.strictBoolean(input.pickupAvailable, 'pickupAvailable'),
          deliveryAvailable:
            input.deliveryAvailable === undefined
              ? true
              : this.strictBoolean(
                  input.deliveryAvailable,
                  'deliveryAvailable',
                ),
          businessImageUrl: null,
          isActive: true,
          createdByUserId: actorId,
        }),
      );
      await manager.getRepository(CatalogAuditEvent).save(
        manager.getRepository(CatalogAuditEvent).create({
          entityType: 'business_inventory',
          entityId: inventory.id,
          action: 'created',
          actorId,
          actorRole: 'business',
          metadata: { businessId, globalProductId: product.id },
        }),
      );
      return this.partnerInventoryView({
        ...inventory,
        product,
      } as BusinessInventoryItem);
    });
  }

  async updateInventory(
    businessIds: string[],
    actorId: string,
    id: string,
    input: any,
  ) {
    const inventory = await this.ownedInventory(businessIds, id, true);
    const patch: Record<string, any> = {};
    if ('sku' in input) patch.sku = this.nullText(input.sku, 100);
    if ('price' in input) patch.price = this.money(input.price);
    if ('previousPrice' in input)
      patch.previousPrice =
        input.previousPrice == null ? null : this.money(input.previousPrice);
    if ('currency' in input) patch.currency = this.currency(input.currency);
    if ('stock' in input) patch.stock = this.stock(input.stock);
    if ('availability' in input)
      patch.availability = this.availability(input.availability);
    if ('saleUnit' in input) patch.saleUnit = this.text(input.saleUnit, 40);
    if ('promotion' in input)
      patch.promotion = this.nullText(input.promotion, 300);
    if ('preparationMinutes' in input)
      patch.preparationMinutes = this.minutes(input.preparationMinutes);
    if ('pickupAvailable' in input)
      patch.pickupAvailable = this.strictBoolean(
        input.pickupAvailable,
        'pickupAvailable',
      );
    if ('deliveryAvailable' in input)
      patch.deliveryAvailable = this.strictBoolean(
        input.deliveryAvailable,
        'deliveryAvailable',
      );
    if ('isActive' in input)
      patch.isActive = this.strictBoolean(input.isActive, 'isActive');
    await this.dataSource.transaction(async (manager) => {
      await manager
        .getRepository(BusinessInventoryItem)
        .update(id, patch as any);
      if (inventory.legacyProductId) {
        await manager.getRepository(Product).update(inventory.legacyProductId, {
          ...(patch.price != null ? { price: patch.price } : {}),
          ...(Object.prototype.hasOwnProperty.call(patch, 'stock')
            ? { stock: patch.stock as any }
            : {}),
          ...(patch.availability
            ? { isAvailable: patch.availability !== 'unavailable' }
            : {}),
          ...(patch.isActive != null ? { isActive: patch.isActive } : {}),
        });
      }
      await manager.getRepository(CatalogAuditEvent).save(
        manager.getRepository(CatalogAuditEvent).create({
          entityType: 'business_inventory',
          entityId: id,
          action: 'updated',
          actorId,
          actorRole: 'business',
          metadata: { fields: Object.keys(patch) },
        }),
      );
    });
    return this.partnerInventoryView(
      await this.ownedInventory(businessIds, id, true),
    );
  }

  async updatePendingProduct(
    businessIds: string[],
    actorId: string,
    productId: string,
    input: any,
  ) {
    this.assertBusinessIds(businessIds);
    const ownsInventory = await this.repo(BusinessInventoryItem).findOneBy({
      globalProductId: productId,
      businessId: In(businessIds),
    });
    const product = await this.repo(GlobalProduct).findOneBy({ id: productId });
    if (
      !ownsInventory ||
      !product ||
      product.status !== 'pending' ||
      product.createdByUserId !== actorId
    ) {
      throw new ForbiddenException(
        'Solo puedes editar productos pendientes creados por ti.',
      );
    }
    const categoryId = input.categoryId ?? product.categoryId;
    const subcategoryId = input.subcategoryId ?? product.subcategoryId;
    const [category, subcategory] = await Promise.all([
      this.repo(Category).findOneBy({ id: categoryId, isActive: true }),
      this.repo(Category).findOneBy({ id: subcategoryId, isActive: true }),
    ]);
    if (
      !category ||
      !subcategory ||
      !(await this.categoryDescendsFrom(
        this.repo(Category),
        category,
        subcategory,
      ))
    ) {
      throw new BadRequestException(
        'Selecciona una categoría y subcategoría válidas.',
      );
    }
    const patch: any = {
      categoryId: category.id,
      categoryName: category.name,
      subcategoryId: subcategory.id,
      subcategoryName: subcategory.name,
    };
    for (const [key, max] of Object.entries({
      name: 180,
      commercialName: 180,
      brand: 120,
      description: 4000,
      presentation: 120,
      unit: 40,
      measure: 80,
    })) {
      if (Object.prototype.hasOwnProperty.call(input, key)) {
        patch[key] = this.requiredText(input[key], max as number);
      }
    }
    if (input.keywords) patch.keywords = this.stringList(input.keywords);
    if (input.synonyms) patch.synonyms = this.stringList(input.synonyms);
    if (input.technicalAttributes) {
      patch.technicalAttributes = this.object(input.technicalAttributes);
    }
    if (patch.name) patch.normalizedName = normalizeCatalogText(patch.name);
    await this.repo(GlobalProduct).update(productId, patch);
    await this.audit(
      this.dataSource.manager,
      'global_product',
      productId,
      'partner_updated_pending',
      { id: actorId, role: 'business' },
      { fields: Object.keys(patch) },
    );
    return this.partnerProduct(
      (await this.repo(GlobalProduct).findOneBy({ id: productId }))!,
    );
  }

  async deleteInventory(businessIds: string[], actorId: string, id: string) {
    await this.updateInventory(businessIds, actorId, id, {
      isActive: false,
      availability: 'unavailable',
    });
    return { deleted: true, id };
  }

  async inventoryQr(businessIds: string[], id: string) {
    const inventory = await this.ownedInventory(businessIds, id);
    return {
      id,
      productId: inventory.globalProductId,
      qr: this.codes.createInternalQr(inventory.globalProductId, inventory.id),
    };
  }

  async specialties(businessIds: string[], requestedBusinessId?: string) {
    this.assertBusinessIds(businessIds);
    const selectedBusinessIds = requestedBusinessId
      ? [this.ownedBusinessId(businessIds, requestedBusinessId)]
      : businessIds;
    const items = await this.repo(BusinessSpecialty).find({
      where: { businessId: In(selectedBusinessIds) },
      order: { areaCode: 'ASC' },
    });
    return { items, total: items.length };
  }

  async saveSpecialties(businessIds: string[], actorId: string, input: any) {
    this.assertBusinessIds(businessIds);
    const values = Array.isArray(input?.items) ? input.items : [input];
    if (!values.length || values.length > 50)
      throw new BadRequestException('Especialidades inválidas.');
    return this.dataSource.transaction(async (manager) => {
      const saved: BusinessSpecialty[] = [];
      for (const value of values) {
        const businessId = this.ownedBusinessId(
          businessIds,
          value.businessId ?? input.businessId,
        );
        const areaCode = this.specialtyAreaCode(value.areaCode);
        const repo = manager.getRepository(BusinessSpecialty);
        const existing = await repo.findOneBy({ businessId, areaCode });
        const row = repo.create({
          ...(existing ?? {}),
          businessId,
          businessTypeCode: this.text(
            value.businessTypeCode || 'REPAIRS_TOOLS',
            60,
          ),
          areaCode,
          vehicleTypes: this.stringList(value.vehicleTypes),
          fuels: this.stringList(value.fuels),
          brandIds: this.stringList(value.brandIds),
          modelIds: this.stringList(value.modelIds),
          yearMin: this.year(value.yearMin),
          yearMax: this.year(value.yearMax),
          conditions: this.stringList(value.conditions),
          productCategories: this.stringList(value.productCategories),
          toolTypes: this.stringList(value.toolTypes),
          coverageRadiusKm: this.radius(value.coverageRadiusKm),
          pickupAvailable:
            value.pickupAvailable === undefined
              ? true
              : this.strictBoolean(value.pickupAvailable, 'pickupAvailable'),
          deliveryAvailable:
            value.deliveryAvailable === undefined
              ? true
              : this.strictBoolean(
                  value.deliveryAvailable,
                  'deliveryAvailable',
                ),
          isActive:
            value.isActive === undefined
              ? true
              : this.strictBoolean(value.isActive, 'isActive'),
        });
        if (row.yearMin && row.yearMax && row.yearMin > row.yearMax) {
          throw new BadRequestException('El rango de años no es válido.');
        }
        saved.push(await repo.save(row));
      }
      if (input?.replace === true) {
        const businessId = this.ownedBusinessId(businessIds, input.businessId);
        const keep = saved
          .filter((item) => item.businessId === businessId)
          .map((item) => item.areaCode);
        const qb = manager
          .getRepository(BusinessSpecialty)
          .createQueryBuilder()
          .update()
          .set({ isActive: false })
          .where('businessId = :businessId', { businessId });
        if (keep.length) qb.andWhere('areaCode NOT IN (:...keep)', { keep });
        await qb.execute();
      }
      await manager.getRepository(CatalogAuditEvent).save(
        manager.getRepository(CatalogAuditEvent).create({
          entityType: 'business_specialties',
          entityId: saved[0].businessId,
          action: 'upserted',
          actorId,
          actorRole: 'business',
          metadata: { count: saved.length },
        }),
      );
      return { items: saved, total: saved.length };
    });
  }

  async uploadImage(
    businessIds: string[],
    actorId: string,
    inventoryId: string,
    input: { buffer: Buffer; mimeType?: string; scope?: string },
  ) {
    const inventory = await this.ownedInventory(businessIds, inventoryId);
    const wantsGlobal = input.scope === 'global_product';
    if (wantsGlobal) {
      const product = await this.repo(GlobalProduct).findOneBy({
        id: inventory.globalProductId,
      });
      if (
        !product ||
        product.status !== 'pending' ||
        product.createdByUserId !== actorId
      ) {
        throw new ForbiddenException(
          'Solo puedes adjuntar fotos al producto global pendiente que creaste.',
        );
      }
    }
    const ownerType = wantsGlobal ? 'global_product' : 'business_inventory';
    const ownerId =
      ownerType === 'global_product' ? inventory.globalProductId : inventory.id;
    const count = await this.repo(CatalogImage).countBy({ ownerType, ownerId });
    if (count >= 8)
      throw new BadRequestException('Se alcanzó el límite de fotografías.');
    const stored = await this.storage.upload({
      buffer: input.buffer,
      declaredMimeType: input.mimeType,
    });
    const image = await this.repo(CatalogImage).save(
      this.repo(CatalogImage).create({
        ownerType,
        ownerId,
        ...stored,
        sortOrder: count,
        isPrimary: count === 0,
        uploadedByUserId: actorId,
      }),
    );
    await this.audit(
      this.dataSource.manager,
      'catalog_image',
      image.id,
      'uploaded',
      { id: actorId, role: 'business' },
      { ownerType, ownerId },
    );
    return this.catalogImageView(image);
  }

  async uploadOfferImage(
    businessIds: string[],
    actorId: string,
    offerId: string,
    input: { buffer: Buffer; mimeType?: string },
  ) {
    this.assertBusinessIds(businessIds);
    const offer = await this.repo(BusinessQuotation).findOneBy({ id: offerId });
    if (!offer || !businessIds.includes(offer.businessId)) {
      throw new NotFoundException('Oferta no encontrada.');
    }
    const previous = await this.repo(CatalogImage).find({
      where: { ownerType: 'business_offer', ownerId: offer.id },
    });
    const stored = await this.storage.upload({
      buffer: input.buffer,
      declaredMimeType: input.mimeType,
    });
    const image = await this.repo(CatalogImage).save(
      this.repo(CatalogImage).create({
        ownerType: 'business_offer',
        ownerId: offer.id,
        ...stored,
        sortOrder: 0,
        isPrimary: true,
        uploadedByUserId: actorId,
      }),
    );
    offer.imageStorageKey = image.id;
    await this.repo(BusinessQuotation).save(offer);
    for (const old of previous) {
      await Promise.all([
        this.storage.delete(old.storageKey),
        this.storage.delete(old.thumbnailKey),
      ]);
      await this.repo(CatalogImage).delete(old.id);
    }
    await this.audit(
      this.dataSource.manager,
      'business_offer',
      offer.id,
      'image_uploaded',
      { id: actorId, role: 'business' },
      { imageId: image.id },
    );
    return this.catalogImageView(image);
  }

  async deleteImage(
    businessIds: string[],
    actorId: string,
    inventoryId: string,
    imageId: string,
  ) {
    const image = await this.repo(CatalogImage).findOneBy({ id: imageId });
    if (!image) throw new NotFoundException('Imagen no encontrada.');
    const inventory =
      image.ownerType === 'business_inventory'
        ? await this.repo(BusinessInventoryItem).findOneBy({
            id: image.ownerId,
          })
        : await this.repo(BusinessInventoryItem).findOneBy({
            id: inventoryId,
            globalProductId: image.ownerId,
            businessId: In(businessIds),
          });
    if (
      !inventory ||
      inventory.id !== inventoryId ||
      !businessIds.includes(inventory.businessId)
    ) {
      throw new NotFoundException('Imagen no encontrada.');
    }
    await Promise.all([
      this.storage.delete(image.storageKey),
      this.storage.delete(image.thumbnailKey),
    ]);
    await this.repo(CatalogImage).delete(image.id);
    await this.audit(
      this.dataSource.manager,
      'catalog_image',
      image.id,
      'deleted',
      { id: actorId, role: 'business' },
      { ownerType: image.ownerType, ownerId: image.ownerId },
    );
    return { deleted: true, id: image.id };
  }

  async readSignedImage(input: any) {
    const image = await this.repo(CatalogImage).findOneBy({
      id: String(input.imageId),
    });
    if (!image || !this.validImageSignature(input, image.id))
      throw new NotFoundException('Imagen no encontrada.');
    return {
      buffer: await this.storage.read(
        this.boolean(input.thumbnail) ? image.thumbnailKey : image.storageKey,
      ),
      mimeType: image.mimeType,
    };
  }

  async adminList(entity: string, query: any = {}) {
    if (entity === 'business-types') return this.businessTypes(false);
    if (entity === 'categories')
      return this.categoryTree(query.businessTypeCode, true);
    if (entity === 'attributes') {
      const qb = this.repo(DynamicCategoryField)
        .createQueryBuilder('field')
        .withDeleted()
        .orderBy('field.sortOrder', 'ASC')
        .addOrderBy('field.label', 'ASC');
      if (query.categoryId) {
        qb.andWhere('field.categoryId = :categoryId', {
          categoryId: String(query.categoryId),
        });
      }
      if (query.subcategoryId) {
        qb.andWhere('field.subcategoryId = :subcategoryId', {
          subcategoryId: String(query.subcategoryId),
        });
      }
      if (query.visible !== undefined) {
        qb.andWhere('field.visible = :visible', {
          visible: this.boolean(query.visible),
        });
      }
      const [items, total] = await qb
        .skip(this.offset(query))
        .take(this.limit(query))
        .getManyAndCount();
      return this.paged(items, total, query);
    }
    if (entity === 'vehicle-brands') return this.vehicleBrands(true);
    if (entity === 'vehicle-models') {
      if (!query.brandId)
        throw new BadRequestException('brandId es obligatorio.');
      return this.vehicleModels(String(query.brandId), true);
    }
    if (entity === 'catalog-options')
      return this.catalogOptions(query.type, false);
    throw new BadRequestException('Catálogo no válido.');
  }

  async adminSave(entity: string, actor: Actor, input: any, id?: string) {
    if (entity === 'business-types')
      return this.saveBusinessType(actor, input, id);
    if (entity === 'categories') return this.saveCategory(actor, input, id);
    if (entity === 'attributes') return this.saveAttribute(actor, input, id);
    if (entity === 'vehicle-brands')
      return this.saveVehicleBrand(actor, input, id);
    if (entity === 'vehicle-models')
      return this.saveVehicleModel(actor, input, id);
    if (entity === 'catalog-options')
      return this.saveCatalogOption(actor, input, id);
    throw new BadRequestException('Catálogo no válido.');
  }

  async pendingProducts(query: any = {}) {
    const qb = this.repo(GlobalProduct)
      .createQueryBuilder('product')
      .leftJoinAndSelect('product.codes', 'code')
      .where('product.isActive = true')
      .andWhere('product.status = :status', { status: 'pending' })
      .orderBy('product.createdAt', 'DESC');
    if (query.q)
      qb.andWhere(
        '(product.name ILIKE :q OR product.brand ILIKE :q OR code.normalizedCode ILIKE :q)',
        { q: `%${String(query.q)}%` },
      );
    const [items, total] = await qb
      .skip(this.offset(query))
      .take(this.limit(query))
      .getManyAndCount();
    return this.paged(items, total, query);
  }

  async adminProductSearch(query: any = {}) {
    const qb = this.repo(GlobalProduct)
      .createQueryBuilder('product')
      .leftJoinAndSelect('product.codes', 'code', 'code.isActive = true')
      .where('product.isActive = true')
      .orderBy('product.updatedAt', 'DESC')
      .addOrderBy('product.name', 'ASC');
    const q = String(query.q ?? '').trim();
    if (q) {
      qb.andWhere(
        '(product.name ILIKE :q OR product.commercialName ILIKE :q OR product.brand ILIKE :q OR code.normalizedCode ILIKE :q)',
        { q: `%${q}%` },
      );
    }
    const status = String(query.status ?? '')
      .trim()
      .toLowerCase();
    if (status) {
      if (!['approved', 'pending', 'rejected'].includes(status)) {
        throw new BadRequestException('Estado de producto no válido.');
      }
      qb.andWhere('product.status = :status', { status });
    }
    const [products, total] = await qb
      .skip(this.offset(query))
      .take(this.limit(query))
      .getManyAndCount();
    return this.paged(
      await Promise.all(
        products.map((product) => this.partnerProduct(product)),
      ),
      total,
      query,
    );
  }

  async reviewProduct(id: string, actor: Actor, input: any) {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(GlobalProduct);
      const product = await repo.findOne({
        where: { id },
        relations: { codes: true },
      });
      if (!product) throw new NotFoundException('Producto no encontrado.');
      const corrections = input.corrections ?? input;
      for (const key of [
        'name',
        'commercialName',
        'brand',
        'description',
        'presentation',
        'unit',
        'measure',
      ] as const) {
        if (Object.prototype.hasOwnProperty.call(corrections, key))
          (product as any)[key] =
            corrections[key] == null
              ? null
              : this.text(corrections[key], key === 'description' ? 4000 : 180);
      }
      const categoryId = corrections.categoryId ?? product.categoryId;
      const subcategoryId = corrections.subcategoryId ?? product.subcategoryId;
      const [category, subcategory] = await Promise.all([
        categoryId
          ? manager.getRepository(Category).findOneBy({ id: categoryId })
          : null,
        subcategoryId
          ? manager.getRepository(Category).findOneBy({ id: subcategoryId })
          : null,
      ]);
      if (corrections.technicalAttributes)
        product.technicalAttributes = this.object(
          corrections.technicalAttributes,
        );
      if (corrections.keywords)
        product.keywords = this.stringList(corrections.keywords);
      if (corrections.synonyms)
        product.synonyms = this.stringList(corrections.synonyms);
      product.normalizedName = normalizeCatalogText(product.name);
      const action = String(
        input.action ?? input.reviewStatus ?? input.status ?? 'approve',
      ).toLowerCase();
      const validHierarchy = Boolean(
        category &&
        subcategory &&
        category.isActive &&
        subcategory.isActive &&
        (await this.categoryDescendsFrom(
          manager.getRepository(Category),
          category,
          subcategory,
        )),
      );
      if (action !== 'reject' && action !== 'rejected' && !validHierarchy) {
        throw new BadRequestException(
          'El producto requiere categoría y subcategoría válidas.',
        );
      }
      if (category && subcategory && validHierarchy) {
        product.categoryId = category.id;
        product.categoryName = category.name;
        product.subcategoryId = subcategory.id;
        product.subcategoryName = subcategory.name;
      }
      product.status =
        action === 'reject' || action === 'rejected' ? 'rejected' : 'approved';
      product.reviewedByUserId = actor.id;
      product.reviewedAt = new Date();
      await repo.save(product);
      if (input.code?.value)
        await this.replacePrimaryCode(manager, product, input.code, actor.id);
      await this.audit(
        manager,
        'global_product',
        product.id,
        `review_${product.status}`,
        actor,
        { notes: this.nullText(input.notes, 500) },
      );
      return repo.findOne({ where: { id }, relations: { codes: true } });
    });
  }

  async updateProductCodes(id: string, actor: Actor, input: any) {
    return this.dataSource.transaction(async (manager) => {
      const product = await manager
        .getRepository(GlobalProduct)
        .findOneBy({ id });
      if (!product) throw new NotFoundException('Producto no encontrado.');
      const repo = manager.getRepository(ProductCode);
      for (const codeId of this.stringList(input.deactivateIds)) {
        const code = await repo.findOneBy({ id: codeId, globalProductId: id });
        if (!code) throw new NotFoundException('Código no encontrado.');
        code.isActive = false;
        code.isPrimary = false;
        await repo.save(code);
      }
      const additions = Array.isArray(input.add) ? input.add : [];
      for (const value of additions) {
        const resolved = this.codes.resolve(value?.value ?? value);
        if (resolved.kind !== 'barcode') {
          throw new BadRequestException(
            'El QR interno no se guarda como código comercial.',
          );
        }
        const collision = await repo.findOneBy({
          normalizedCode: resolved.normalizedCode,
          isActive: true,
        });
        if (collision && collision.globalProductId !== id) {
          throw new ConflictException(
            'El código ya pertenece a otro producto.',
          );
        }
        if (!collision) {
          await repo.save(
            repo.create({
              globalProductId: id,
              normalizedCode: resolved.normalizedCode,
              codeType: value?.codeType ?? resolved.codeType,
              isPrimary: Boolean(value?.isPrimary),
              isActive: true,
              createdByUserId: actor.id,
            }),
          );
        }
      }
      if (input.primary?.value) {
        await this.replacePrimaryCode(
          manager,
          product,
          input.primary,
          actor.id,
        );
      }
      const active = await repo.findBy({ globalProductId: id, isActive: true });
      if (active.length && !active.some((code) => code.isPrimary)) {
        active[0].isPrimary = true;
        await repo.save(active[0]);
      }
      await this.audit(manager, 'global_product', id, 'codes_updated', actor, {
        added: additions.length,
        deactivated: this.stringList(input.deactivateIds).length,
      });
      return repo.find({
        where: { globalProductId: id },
        order: { isActive: 'DESC', isPrimary: 'DESC', createdAt: 'DESC' },
      });
    });
  }

  async associateRequestProduct(actor: Actor, input: any) {
    const requestId = String(input.requestId ?? '');
    const productId = String(input.productId ?? '');
    return this.dataSource.transaction(async (manager) => {
      const [request, product] = await Promise.all([
        manager.getRepository(QuotationRequest).findOneBy({ id: requestId }),
        manager
          .getRepository(GlobalProduct)
          .findOneBy({ id: productId, isActive: true }),
      ]);
      if (!request || !product) {
        throw new NotFoundException('Solicitud o producto no encontrado.');
      }
      request.globalProductId = product.id;
      (request as any).categoryId = product.categoryId;
      (request as any).categoryName = product.categoryName;
      (request as any).subcategoryId = product.subcategoryId;
      (request as any).subcategoryName = product.subcategoryName;
      await manager.getRepository(QuotationRequest).save(request);
      const report = await manager
        .getRepository(UncoveredDemandReport)
        .findOneBy({ requestId });
      if (report) {
        report.status = UncoveredDemandStatus.ASSIGNED;
        (report as any).adminNotes = this.nullText(input.notes, 500);
        await manager.getRepository(UncoveredDemandReport).save(report);
      }
      await this.audit(
        manager,
        'quotation_request',
        request.id,
        'associated_global_product',
        actor,
        { productId },
      );
      return { requestId, productId, associated: true };
    });
  }

  async duplicateProducts(query: any = {}) {
    const rows = await this.repo(GlobalProduct)
      .createQueryBuilder('product')
      .select('product.normalizedName', 'normalizedName')
      .addSelect('LOWER(product.brand)', 'brand')
      .addSelect('COUNT(*)', 'count')
      .addSelect(
        "json_agg(json_build_object('id', product.id, 'name', product.name, 'brand', product.brand, 'status', product.status))",
        'products',
      )
      .where('product.isActive = true')
      .groupBy('product.normalizedName')
      .addGroupBy('LOWER(product.brand)')
      .having('COUNT(*) > 1')
      .orderBy('COUNT(*)', 'DESC')
      .getRawMany();
    return this.pagedList(rows, this.offset(query), this.limit(query));
  }

  async mergeProducts(actor: Actor, input: any) {
    const sourceId = String(input.sourceProductId ?? '');
    const targetId = String(input.targetProductId ?? '');
    if (!sourceId || !targetId || sourceId === targetId)
      throw new BadRequestException('Productos de fusión inválidos.');
    return this.dataSource.transaction(async (manager) => {
      const products = manager.getRepository(GlobalProduct);
      const [source, target] = await Promise.all([
        products.findOneBy({ id: sourceId }),
        products.findOneBy({ id: targetId }),
      ]);
      if (!source || !target)
        throw new NotFoundException('Producto no encontrado.');
      const sourceInventory = await manager
        .getRepository(BusinessInventoryItem)
        .findBy({ globalProductId: sourceId });
      for (const item of sourceInventory) {
        const duplicate = await manager
          .getRepository(BusinessInventoryItem)
          .findOneBy({
            businessId: item.businessId,
            globalProductId: targetId,
          });
        if (duplicate) {
          item.isActive = false;
          item.availability = 'unavailable';
        } else item.globalProductId = targetId;
        await manager.getRepository(BusinessInventoryItem).save(item);
      }
      await manager
        .getRepository(ProductCode)
        .update({ globalProductId: sourceId }, { globalProductId: targetId });
      source.isActive = false;
      source.status = 'merged';
      source.sourceKey = `merged:${targetId}:${source.id}`;
      await products.save(source);
      await this.audit(manager, 'global_product', targetId, 'merged', actor, {
        sourceProductId: sourceId,
      });
      return {
        merged: true,
        sourceProductId: sourceId,
        targetProductId: targetId,
      };
    });
  }

  private async saveBusinessType(actor: Actor, input: any, id?: string) {
    const repo = this.repo(BusinessTypeDefinition);
    const current = id ? await repo.findOneBy({ id }) : null;
    if (id && !current)
      throw new NotFoundException('Tipo de negocio no encontrado.');
    const code = this.requiredCode(input.code ?? current?.code);
    const entity = repo.create({
      ...(current ?? {}),
      code,
      name: this.requiredText(input.name ?? current?.name, 120),
      iconKey: this.text(input.iconKey ?? current?.iconKey ?? 'store', 80),
      displayOrder: this.integer(
        input.displayOrder ?? current?.displayOrder,
        0,
        10000,
        100,
      ),
      isActive: input.isActive ?? current?.isActive ?? true,
    });
    const saved = await repo.save(entity);
    await this.audit(
      this.dataSource.manager,
      'business_type',
      saved.id,
      current ? 'updated' : 'created',
      actor,
    );
    return saved;
  }

  private async saveCategory(actor: Actor, input: any, id?: string) {
    const repo = this.repo(Category);
    const current = id ? await repo.findOneBy({ id }) : null;
    if (id && !current) throw new NotFoundException('Categoría no encontrada.');
    const parentId =
      input.parentId === undefined
        ? (current?.parentId ?? null)
        : input.parentId || null;
    const parent = parentId ? await repo.findOneBy({ id: parentId }) : null;
    if (parentId && !parent)
      throw new BadRequestException('Categoría padre no encontrada.');
    if (id && parentId === id)
      throw new BadRequestException(
        'Una categoría no puede ser su propio padre.',
      );
    if (id && parent) {
      let ancestor: Category | null = parent;
      const visited = new Set<string>();
      while (ancestor && !visited.has(ancestor.id)) {
        if (ancestor.id === id) {
          throw new BadRequestException(
            'La categoría padre no puede ser descendiente de la categoría editada.',
          );
        }
        visited.add(ancestor.id);
        ancestor = ancestor.parentId
          ? await repo.findOneBy({ id: ancestor.parentId })
          : null;
      }
    }
    const saved = await repo.save(
      repo.create({
        ...(current ?? {}),
        name: this.requiredText(input.name ?? current?.name, 180),
        code: this.requiredCode(
          input.code ?? current?.code ?? input.name ?? current?.name,
        ),
        parentId,
        level: parent ? parent.level + 1 : 0,
        businessTypeCode: this.nullText(
          input.businessTypeCode ?? current?.businessTypeCode,
          60,
        ),
        iconKey: this.text(input.iconKey ?? current?.iconKey ?? 'category', 80),
        sortOrder: this.integer(
          input.sortOrder ?? current?.sortOrder,
          0,
          10000,
          100,
        ),
        isActive: input.isActive ?? current?.isActive ?? true,
        allowPhoto: input.allowPhoto ?? current?.allowPhoto ?? true,
        allowCode: input.allowCode ?? current?.allowCode ?? true,
        generatesQuotation:
          input.generatesQuotation ?? current?.generatesQuotation ?? true,
        imageUrl: current?.imageUrl ?? null,
      } as any) as unknown as Category,
    );
    await this.audit(
      this.dataSource.manager,
      'category',
      saved.id,
      current ? 'updated' : 'created',
      actor,
    );
    const queue = [{ id: saved.id, level: saved.level }];
    while (queue.length) {
      const node = queue.shift()!;
      const children = await repo.findBy({ parentId: node.id });
      for (const child of children) {
        const level = node.level + 1;
        if (child.level !== level) {
          child.level = level;
          await repo.save(child);
        }
        queue.push({ id: child.id, level });
      }
    }
    return saved;
  }

  private async saveAttribute(actor: Actor, input: any, id?: string) {
    const repo = this.repo(DynamicCategoryField);
    const current = id ? await repo.findOneBy({ id }) : null;
    if (id && !current) throw new NotFoundException('Atributo no encontrado.');
    const validation = input.validation ?? {};
    const saved = await repo.save(
      repo.create({
        ...(current ?? {}),
        categoryId: input.categoryId ?? current?.categoryId ?? null,
        subcategoryId: input.subcategoryId ?? current?.subcategoryId ?? null,
        fieldKey: this.fieldKey(input.fieldKey ?? current?.fieldKey),
        label: this.requiredText(input.label ?? current?.label, 120),
        fieldType: this.fieldType(input.fieldType ?? current?.fieldType),
        required: input.required ?? current?.required ?? false,
        options: Array.isArray(input.options)
          ? input.options.slice(0, 500)
          : (current?.options ?? []),
        maxLength: this.nullInteger(
          input.maxLength ?? validation.maxLength ?? current?.maxLength,
          1,
          10000,
        ),
        minValue: this.nullNumber(
          input.minValue ?? validation.minValue ?? current?.minValue,
        ),
        maxValue: this.nullNumber(
          input.maxValue ?? validation.maxValue ?? current?.maxValue,
        ),
        unit: this.nullText(input.unit ?? current?.unit, 40),
        sortOrder: this.integer(
          input.sortOrder ?? current?.sortOrder,
          0,
          10000,
          0,
        ),
        helpText: this.nullText(input.helpText ?? current?.helpText, 1000),
        allowedRegex: this.nullText(
          input.allowedRegex ??
            validation.allowedRegex ??
            current?.allowedRegex,
          500,
        ),
        visible: input.visible ?? current?.visible ?? true,
        dependencies: input.dependencies ?? current?.dependencies ?? null,
      } as any) as unknown as DynamicCategoryField,
    );
    await this.audit(
      this.dataSource.manager,
      'dynamic_attribute',
      saved.id,
      current ? 'updated' : 'created',
      actor,
    );
    return saved;
  }

  private async saveVehicleBrand(actor: Actor, input: any, id?: string) {
    const repo = this.repo(VehicleBrand);
    const current = id ? await repo.findOneBy({ id }) : null;
    if (id && !current) throw new NotFoundException('Marca no encontrada.');
    const saved = await repo.save(
      repo.create({
        ...(current ?? {}),
        code: this.requiredCode(
          input.code ?? current?.code ?? input.name ?? current?.name,
        ),
        name: this.requiredText(input.name ?? current?.name, 120),
        sortOrder: this.integer(
          input.sortOrder ?? current?.sortOrder,
          0,
          10000,
          100,
        ),
        isActive: input.isActive ?? current?.isActive ?? true,
      }),
    );
    await this.audit(
      this.dataSource.manager,
      'vehicle_brand',
      saved.id,
      current ? 'updated' : 'created',
      actor,
    );
    return saved;
  }

  private async saveVehicleModel(actor: Actor, input: any, id?: string) {
    const repo = this.repo(VehicleModel);
    const current = id ? await repo.findOneBy({ id }) : null;
    if (id && !current) throw new NotFoundException('Modelo no encontrado.');
    const brandId = String(input.brandId ?? current?.brandId ?? '');
    if (!(await this.repo(VehicleBrand).findOneBy({ id: brandId })))
      throw new BadRequestException('Marca no encontrada.');
    const name = this.requiredText(input.name ?? current?.name, 120);
    const saved = await repo.save(
      repo.create({
        ...(current ?? {}),
        brandId,
        name,
        normalizedName: normalizeCatalogText(name),
        sortOrder: this.integer(
          input.sortOrder ?? current?.sortOrder,
          0,
          10000,
          100,
        ),
        isActive: input.isActive ?? current?.isActive ?? true,
      }),
    );
    await this.audit(
      this.dataSource.manager,
      'vehicle_model',
      saved.id,
      current ? 'updated' : 'created',
      actor,
    );
    return saved;
  }

  private async saveCatalogOption(actor: Actor, input: any, id?: string) {
    const repo = this.repo(CatalogOption);
    const current = id ? await repo.findOneBy({ id }) : null;
    if (id && !current) throw new NotFoundException('Opción no encontrada.');
    const saved = await repo.save(
      repo.create({
        ...(current ?? {}),
        catalogType: this.optionCode(input.catalogType ?? current?.catalogType),
        code: this.optionCode(input.code ?? current?.code),
        label: this.requiredText(input.label ?? current?.label, 120),
        parentCode:
          this.nullText(
            input.parentCode ?? current?.parentCode,
            80,
          )?.toLowerCase() ?? null,
        metadata: this.object(input.metadata ?? current?.metadata),
        sortOrder: this.integer(
          input.sortOrder ?? current?.sortOrder,
          0,
          10000,
          100,
        ),
        isActive: input.isActive ?? current?.isActive ?? true,
      }),
    );
    await this.audit(
      this.dataSource.manager,
      'catalog_option',
      saved.id,
      current ? 'updated' : 'created',
      actor,
    );
    return saved;
  }

  private async replacePrimaryCode(
    manager: any,
    product: GlobalProduct,
    codeInput: any,
    actorId: string,
  ) {
    const resolved = this.codes.resolve(codeInput.value);
    if (resolved.kind !== 'barcode')
      throw new BadRequestException(
        'Solo se puede corregir un código comercial.',
      );
    const repo = manager.getRepository(ProductCode) as ReturnType<
      DataSource['getRepository']
    >;
    const collision: any = await repo.findOneBy({
      normalizedCode: resolved.normalizedCode,
      isActive: true,
    });
    if (collision && collision.globalProductId !== product.id)
      throw new ConflictException('El código ya pertenece a otro producto.');
    await repo.update(
      { globalProductId: product.id, isPrimary: true },
      { isPrimary: false, isActive: false },
    );
    if (!collision)
      await repo.save(
        repo.create({
          globalProductId: product.id,
          normalizedCode: resolved.normalizedCode,
          codeType: codeInput.type || resolved.codeType,
          isPrimary: true,
          isActive: true,
          createdByUserId: actorId,
        }),
      );
    else await repo.update(collision.id, { isPrimary: true, isActive: true });
  }

  private async productForResolvedCode(
    resolved: ResolvedCode,
    includePending: boolean,
  ) {
    if (resolved.kind === 'internal_qr') {
      if (resolved.inventoryId) {
        const item = await this.repo(BusinessInventoryItem).findOneBy({
          id: resolved.inventoryId,
          globalProductId: resolved.productId!,
          isActive: true,
        });
        if (!item) throw new BadRequestException('QR interno inválido.');
      }
      return this.repo(GlobalProduct).findOneBy({
        id: resolved.productId!,
        isActive: true,
        ...(includePending ? {} : { status: 'approved' }),
      });
    }
    const code = await this.repo(ProductCode).findOne({
      where: { normalizedCode: resolved.normalizedCode, isActive: true },
      relations: { product: true },
    });
    if (
      !code?.product?.isActive ||
      (!includePending && code.product.status !== 'approved')
    )
      return null;
    return code.product;
  }

  private assertBrowseSort(value: unknown) {
    const sort = String(value ?? 'recent')
      .trim()
      .toLowerCase();
    if (sort && sort !== 'recent') {
      throw new BadRequestException('El orden de productos no es válido.');
    }
  }

  private catalogBrowseMode(value: unknown): CatalogBrowseMode | null {
    const mode = String(value ?? '')
      .trim()
      .toUpperCase();
    if (!mode) return null;
    if (mode === 'PERECEDEROS' || mode === 'MATERIALES') return mode;
    throw new BadRequestException('El modo de catálogo no es válido.');
  }

  private applyBrowseSearch(
    qb: any,
    productAlias: string,
    productFields: string[],
    businessAlias: string,
    normalizedQuery: string,
    parameterPrefix: string,
  ) {
    if (!normalizedQuery) return;
    const productExpression = this.normalizedSearchExpression(
      productAlias,
      productFields,
    );
    const businessExpression = this.normalizedSearchExpression(businessAlias, [
      'name',
      'category',
    ]);
    for (const [index, term] of normalizedQuery.split(' ').entries()) {
      const parameter = `${parameterPrefix}${index}`;
      qb.andWhere(
        `(${productExpression} LIKE :${parameter} OR ${businessExpression} LIKE :${parameter})`,
        { [parameter]: `%${term}%` },
      );
    }
  }

  private applyBrowseBusinessFilters(
    qb: any,
    businessAlias: string,
    businessTypeCode: string,
    zone: string,
    catalogMode: CatalogBrowseMode | null,
    parameterPrefix: string,
  ) {
    const businessTypeExpression =
      this.browseBusinessTypeExpression(businessAlias);
    if (businessTypeCode) {
      const parameter = `${parameterPrefix}BusinessTypeCode`;
      qb.andWhere(`${businessTypeExpression} = :${parameter}`, {
        [parameter]: businessTypeCode,
      });
    }
    if (catalogMode) {
      const parameter = `${parameterPrefix}ModeBusinessTypes`;
      const operator = catalogMode === 'PERECEDEROS' ? 'IN' : 'NOT IN';
      qb.andWhere(`${businessTypeExpression} ${operator} (:...${parameter})`, {
        [parameter]: [...BROWSE_PERISHABLE_BUSINESS_TYPES],
      });
    }
    if (zone) {
      const parameter = `${parameterPrefix}Zone`;
      const zoneExpression = `BTRIM(${this.normalizedSearchExpression(
        businessAlias,
        ['zone'],
      )})`;
      qb.andWhere(`${zoneExpression} = :${parameter}`, {
        [parameter]: zone,
      });
    }
  }

  private browseBusinessTypeExpression(alias: string) {
    const safeAlias = alias.replace(/[^A-Za-z0-9_]/g, '');
    const stored = `UPPER(BTRIM(COALESCE("${safeAlias}"."businessTypeCode", '')))`;
    const category = `BTRIM(${this.normalizedSearchExpression(safeAlias, [
      'category',
    ])})`;
    return `(CASE
      WHEN ${stored} <> '' THEN ${stored}
      WHEN ${category} IN ('restaurante', 'restaurantes', 'restaurant', 'restaurants') THEN 'RESTAURANTS'
      WHEN ${category} IN ('pasteleria', 'pastelerias', 'pastry') THEN 'PASTRY'
      WHEN ${category} IN ('mercado', 'mercados', 'market', 'markets', 'supermercado', 'supermercados', 'tienda', 'tiendas') THEN 'MARKETS'
      WHEN ${category} IN ('licoreria', 'licorerias', 'liquor') THEN 'LIQUOR'
      WHEN ${category} IN ('farmacia', 'farmacias', 'pharmacy') THEN 'PHARMACY'
      WHEN ${category} IN ('mascota', 'mascotas', 'pets') THEN 'PETS'
      WHEN ${category} IN ('encomienda', 'encomiendas', 'parcel', 'parcels') THEN 'PARCELS'
      WHEN ${category} IN ('detalle', 'detalles', 'gift', 'gifts') THEN 'GIFTS'
      WHEN ${category} IN ('repuesto y herramientas', 'repuestos y herramientas', 'repuestos', 'autorepuestos', 'ferreteria', 'ferreterias', 'repairs tools') THEN 'REPAIRS_TOOLS'
      ELSE UPPER(REGEXP_REPLACE(${category}, ' +', '_', 'g'))
    END)`;
  }

  private browseBusinessTypeCode(business: Business) {
    const raw = String(business.businessTypeCode || business.category || '');
    const value = normalizeCatalogText(raw);
    const aliases: Record<string, string> = {
      restaurante: 'RESTAURANTS',
      restaurantes: 'RESTAURANTS',
      restaurant: 'RESTAURANTS',
      restaurants: 'RESTAURANTS',
      pasteleria: 'PASTRY',
      pastelerias: 'PASTRY',
      pastry: 'PASTRY',
      mercado: 'MARKETS',
      mercados: 'MARKETS',
      market: 'MARKETS',
      markets: 'MARKETS',
      supermercado: 'MARKETS',
      supermercados: 'MARKETS',
      tienda: 'MARKETS',
      tiendas: 'MARKETS',
      licoreria: 'LIQUOR',
      licorerias: 'LIQUOR',
      liquor: 'LIQUOR',
      farmacia: 'PHARMACY',
      farmacias: 'PHARMACY',
      pharmacy: 'PHARMACY',
      mascota: 'PETS',
      mascotas: 'PETS',
      pets: 'PETS',
      encomienda: 'PARCELS',
      encomiendas: 'PARCELS',
      parcel: 'PARCELS',
      parcels: 'PARCELS',
      detalle: 'GIFTS',
      detalles: 'GIFTS',
      gift: 'GIFTS',
      gifts: 'GIFTS',
      'repuesto y herramientas': 'REPAIRS_TOOLS',
      'repuestos y herramientas': 'REPAIRS_TOOLS',
      repuestos: 'REPAIRS_TOOLS',
      autorepuestos: 'REPAIRS_TOOLS',
      ferreteria: 'REPAIRS_TOOLS',
      ferreterias: 'REPAIRS_TOOLS',
      'repairs tools': 'REPAIRS_TOOLS',
    };
    return aliases[value] ?? value.toUpperCase().replace(/\s+/g, '_');
  }

  private browseTimestamp(value: Date | string | null | undefined) {
    const timestamp = value == null ? 0 : new Date(value).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  }

  private publicImageUrl(value: any): string {
    if (typeof value === 'string') return value;
    return String(value?.readUrl ?? value?.thumbnailUrl ?? value?.url ?? '');
  }

  private normalizedSearchExpression(alias: string, fields: string[]) {
    const safeAlias = alias.replace(/[^A-Za-z0-9_]/g, '');
    const values = fields
      .map((field) => field.replace(/[^A-Za-z0-9_]/g, ''))
      .map((field) => `COALESCE("${safeAlias}"."${field}"::text, '')`)
      .join(', ');
    return `REGEXP_REPLACE(TRANSLATE(LOWER(CONCAT_WS(' ', ${values})), 'áàäâãåéèëêíìïîóòöôõúùüûñç', 'aaaaaaeeeeiiiiooooouuuunc'), '[^a-z0-9]+', ' ', 'g')`;
  }

  private applyNormalizedSearch(
    qb: any,
    alias: string,
    fields: string[],
    normalizedQuery: string,
    parameterPrefix: string,
  ) {
    if (!normalizedQuery) return;
    const expression = this.normalizedSearchExpression(alias, fields);
    for (const [index, term] of normalizedQuery.split(' ').entries()) {
      const parameter = `${parameterPrefix}${index}`;
      qb.andWhere(`${expression} LIKE :${parameter}`, {
        [parameter]: `%${term}%`,
      });
    }
  }

  private async catalogSearchAggregates(productIds: string[], query: any) {
    const offerConditions = this.catalogOfferConditions(
      query,
      'inventory',
      'business',
    );
    const aggregateQb = this.repo(BusinessInventoryItem)
      .createQueryBuilder('inventory')
      .innerJoin('inventory.business', 'business')
      .select('inventory.globalProductId', 'productId')
      .addSelect('COUNT(DISTINCT inventory.businessId)', 'businessOfferCount')
      .addSelect('MIN(inventory.price)', 'minimumPrice')
      .addSelect(
        `(ARRAY_AGG("business"."id" ORDER BY "inventory"."price" ASC, "inventory"."id" ASC))[1]`,
        'businessId',
      )
      .addSelect(
        `(ARRAY_AGG("business"."name" ORDER BY "inventory"."price" ASC, "inventory"."id" ASC))[1]`,
        'businessName',
      )
      .addSelect(
        `(ARRAY_AGG(COALESCE(NULLIF("business"."mainImagePath", ''), "business"."imageUrl", '') ORDER BY "inventory"."price" ASC, "inventory"."id" ASC))[1]`,
        'businessImageUrl',
      )
      .addSelect(
        `(ARRAY_AGG("business"."category" ORDER BY "inventory"."price" ASC, "inventory"."id" ASC))[1]`,
        'businessCategory',
      )
      .addSelect(
        `(ARRAY_AGG("business"."isOpen" ORDER BY "inventory"."price" ASC, "inventory"."id" ASC))[1]`,
        'businessIsOpen',
      )
      .where('inventory.globalProductId IN (:...productIds)', { productIds });
    for (const condition of offerConditions.conditions) {
      aggregateQb.andWhere(condition);
    }
    return aggregateQb
      .setParameters(offerConditions.parameters)
      .groupBy('inventory.globalProductId')
      .getRawMany<{
        productId: string;
        businessOfferCount: string | number;
        minimumPrice: string | number | null;
        businessId: string | null;
        businessName: string | null;
        businessImageUrl: string | null;
        businessCategory: string | null;
        businessIsOpen: boolean | string | number | null;
      }>();
  }

  private databaseBoolean(value: unknown) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value === 1;
    return ['true', 't', '1'].includes(String(value ?? '').toLowerCase());
  }

  private catalogOfferConditions(
    query: any,
    inventoryAlias: string,
    businessAlias: string,
  ) {
    const inventory = `"${inventoryAlias}"`;
    const business = `"${businessAlias}"`;
    const conditions = [
      `${inventory}."isActive" = true`,
      `${inventory}."availability" <> 'unavailable'`,
      `${business}."isActive" = true`,
      `${business}."isApproved" = true`,
    ];
    const parameters: Record<string, unknown> = {};
    if (this.boolean(query.inStock)) {
      conditions.push(
        `(${inventory}."stock" IS NULL OR ${inventory}."stock" > 0)`,
        `${inventory}."availability" IN ('available', 'limited', 'on_order')`,
      );
    }
    if (this.boolean(query.pickup)) {
      conditions.push(`${inventory}."pickupAvailable" = true`);
    }
    if (this.boolean(query.delivery)) {
      conditions.push(`${inventory}."deliveryAvailable" = true`);
    }
    if (this.boolean(query.openNow)) {
      conditions.push(`${business}."isOpen" = true`);
    }
    if (query.businessTypeCode) {
      conditions.push(
        `${business}."businessTypeCode" = :catalogBusinessTypeCode`,
      );
      parameters.catalogBusinessTypeCode = String(query.businessTypeCode);
    }
    if (Number.isFinite(Number(query.minPrice))) {
      conditions.push(`${inventory}."price" >= :catalogMinPrice`);
      parameters.catalogMinPrice = Number(query.minPrice);
    }
    if (Number.isFinite(Number(query.maxPrice))) {
      conditions.push(`${inventory}."price" <= :catalogMaxPrice`);
      parameters.catalogMaxPrice = Number(query.maxPrice);
    }

    const rawDistance =
      query.maxDistanceKm ?? query.radiusKm ?? query.distanceKm;
    if (
      rawDistance !== undefined &&
      rawDistance !== null &&
      rawDistance !== ''
    ) {
      const latitude = this.coordinateValue(
        query.latitude ?? query.lat,
        -90,
        90,
      );
      const longitude = this.coordinateValue(
        query.longitude ?? query.lng,
        -180,
        180,
      );
      const maximumDistance = Number(rawDistance);
      if (latitude == null || longitude == null) {
        throw new BadRequestException(
          'Se requiere ubicación válida para filtrar por distancia.',
        );
      }
      if (!Number.isFinite(maximumDistance) || maximumDistance < 0) {
        throw new BadRequestException('La distancia máxima no es válida.');
      }
      const haversine = `(
        POWER(SIN(RADIANS(${business}."latitude" - :catalogLatitude) / 2), 2)
        + COS(RADIANS(:catalogLatitude))
          * COS(RADIANS(${business}."latitude"))
          * POWER(SIN(RADIANS(${business}."longitude" - :catalogLongitude) / 2), 2)
      )`;
      conditions.push(
        `(6371 * 2 * ASIN(SQRT(LEAST(1, GREATEST(0, ${haversine}))))) <= :catalogMaxDistanceKm`,
      );
      parameters.catalogLatitude = latitude;
      parameters.catalogLongitude = longitude;
      parameters.catalogMaxDistanceKm = maximumDistance;
    }
    return { conditions, parameters };
  }

  private async publicProductsBatch(products: GlobalProduct[]) {
    if (!products.length) return [];
    const productIds = products.map((product) => product.id);
    const [codes, images] = await Promise.all([
      this.repo(ProductCode).find({
        where: { globalProductId: In(productIds), isActive: true },
        order: {
          globalProductId: 'ASC',
          isPrimary: 'DESC',
          createdAt: 'ASC',
        },
      }),
      this.repo(CatalogImage).find({
        where: {
          ownerType: 'global_product',
          ownerId: In(productIds),
        },
        order: { ownerId: 'ASC', sortOrder: 'ASC' },
      }),
    ]);
    const primaryCodeByProduct = new Map<string, ProductCode>();
    for (const code of codes) {
      if (!primaryCodeByProduct.has(code.globalProductId)) {
        primaryCodeByProduct.set(code.globalProductId, code);
      }
    }
    const imagesByProduct = new Map<string, CatalogImage[]>();
    for (const image of images) {
      imagesByProduct.set(image.ownerId, [
        ...(imagesByProduct.get(image.ownerId) ?? []),
        image,
      ]);
    }
    return products.map((product) => {
      const code = primaryCodeByProduct.get(product.id);
      const privateImages = (imagesByProduct.get(product.id) ?? []).map(
        (image) => this.catalogImageView(image),
      );
      return {
        id: product.id,
        name: product.name,
        commercialName: product.commercialName,
        brand: product.brand,
        description: product.description,
        barcode: code?.normalizedCode ?? null,
        codeType: code?.codeType ?? null,
        categoryId: product.categoryId,
        subcategoryId: product.subcategoryId,
        categoryName: product.categoryName,
        subcategoryName: product.subcategoryName,
        images: privateImages.length
          ? privateImages
          : this.safeExternalUrls(product.images),
        presentation: product.presentation,
        unit: product.unit,
        measure: product.measure,
        technicalAttributes: product.technicalAttributes,
      };
    });
  }

  private async publicProduct(product: GlobalProduct) {
    return (await this.publicProductsBatch([product]))[0];
  }

  private async partnerProduct(product: GlobalProduct) {
    return {
      ...(await this.publicProduct(product)),
      status: product.status,
      codes: (product.codes ?? []).map((code) => ({
        id: code.id,
        normalizedCode: code.normalizedCode,
        codeType: code.codeType,
        isPrimary: code.isPrimary,
        isActive: code.isActive,
      })),
      keywords: product.keywords,
      synonyms: product.synonyms,
      createdAt: product.createdAt,
      updatedAt: product.updatedAt,
    };
  }

  private async publicOffer(
    item: BusinessInventoryItem,
    product: GlobalProduct,
    query: any,
  ) {
    const business = item.business;
    const distanceKm = catalogDistanceKm(
      Number(query.latitude ?? query.lat),
      Number(query.longitude ?? query.lng),
      business.latitude,
      business.longitude,
    );
    const images = await this.imagesFor('business_inventory', item.id);
    return {
      id: item.id,
      inventoryId: item.id,
      productId: product.id,
      productName: product.name,
      productBrand: product.brand,
      productPresentation: product.presentation,
      productCode:
        (
          await this.repo(ProductCode).findOne({
            where: { globalProductId: product.id, isActive: true },
            order: { isPrimary: 'DESC' },
          })
        )?.normalizedCode ?? null,
      businessId: business.id,
      businessName: business.name,
      businessTypeCode: business.businessTypeCode,
      businessCategory: business.category,
      price: item.price,
      previousPrice: item.previousPrice,
      currency: item.currency,
      stock: item.stock,
      availability: item.availability,
      saleUnit: item.saleUnit,
      promotion: item.promotion,
      preparationMinutes: item.preparationMinutes,
      pickupAvailable: item.pickupAvailable,
      deliveryAvailable: item.deliveryAvailable,
      distanceKm,
      rating: business.rating,
      isOpen: business.isOpen,
      deliveryTime: business.deliveryTime,
      imageUrl:
        images[0]?.readUrl ??
        (await this.publicProduct(product)).images[0]?.readUrl ??
        null,
    };
  }

  private async partnerInventoryView(item: BusinessInventoryItem) {
    const product =
      item.product ??
      (await this.repo(GlobalProduct).findOneByOrFail({
        id: item.globalProductId,
      }));
    return {
      ...item,
      product: await this.partnerProduct(product),
      images: await this.imagesFor('business_inventory', item.id),
      internalQr: this.codes.createInternalQr(product.id, item.id),
    };
  }

  private async ownedInventory(
    businessIds: string[],
    id: string,
    includeInactive = false,
  ) {
    this.assertBusinessIds(businessIds);
    const inventory = await this.repo(BusinessInventoryItem).findOne({
      where: {
        id,
        businessId: In(businessIds),
        ...(includeInactive ? {} : { isActive: true }),
      },
      relations: { product: true },
    });
    if (!inventory)
      throw new NotFoundException('Producto de inventario no encontrado.');
    return inventory;
  }

  private async imagesFor(ownerType: string, ownerId: string) {
    const images = await this.repo(CatalogImage).find({
      where: { ownerType: ownerType as any, ownerId },
      order: { sortOrder: 'ASC' },
    });
    return images.map((image) => this.catalogImageView(image));
  }

  private async imagesForOwnersBatch(
    ownerType: CatalogImage['ownerType'],
    ownerIds: string[],
  ) {
    const uniqueOwnerIds = [...new Set(ownerIds.filter(Boolean))];
    const byOwner = new Map<string, any[]>();
    if (!uniqueOwnerIds.length) return byOwner;
    const images = await this.repo(CatalogImage).find({
      where: { ownerType, ownerId: In(uniqueOwnerIds) },
      order: { ownerId: 'ASC', sortOrder: 'ASC' },
    });
    for (const image of images) {
      byOwner.set(image.ownerId, [
        ...(byOwner.get(image.ownerId) ?? []),
        this.catalogImageView(image),
      ]);
    }
    return byOwner;
  }

  private catalogImageView(image: CatalogImage) {
    const expiresAt =
      Date.now() +
      Math.max(30, Number(this.config.get('SIGNED_URL_TTL_SECONDS', 300))) *
        1000;
    return {
      id: image.id,
      isPrimary: image.isPrimary,
      expiresAt,
      thumbnailUrl: this.catalogImageUrl(image.id, expiresAt, true),
      readUrl: this.catalogImageUrl(image.id, expiresAt, false),
    };
  }

  private catalogImageUrl(
    imageId: string,
    expires: number,
    thumbnail: boolean,
  ) {
    const signature = this.imageSignature(imageId, expires, thumbnail);
    const base = this.config
      .get<string>('PUBLIC_API_BASE_URL', 'http://localhost:3000/api')
      .replace(/\/$/, '');
    return `${base}/private/catalog-images/${encodeURIComponent(imageId)}?expires=${expires}&thumbnail=${thumbnail}&signature=${signature}`;
  }

  private validImageSignature(input: any, imageId: string) {
    const expires = Number(input.expires);
    if (!Number.isFinite(expires) || expires <= Date.now()) return false;
    const expected = Buffer.from(
      this.imageSignature(imageId, expires, this.boolean(input.thumbnail)),
      'hex',
    );
    const received = Buffer.from(String(input.signature ?? ''), 'hex');
    return (
      expected.length > 0 &&
      expected.length === received.length &&
      timingSafeEqual(expected, received)
    );
  }

  private imageSignature(imageId: string, expires: number, thumbnail: boolean) {
    const secret =
      this.config.get<string>('PRIVATE_IMAGE_SIGNING_SECRET') ||
      this.config.get<string>('JWT_SECRET');
    if (!secret) throw new Error('PRIVATE_IMAGE_SIGNING_SECRET_MISSING');
    return createHmac('sha256', secret)
      .update(`${imageId}|${expires}|${thumbnail}`)
      .digest('hex');
  }

  private async audit(
    manager: any,
    entityType: string,
    entityId: string,
    action: string,
    actor: Actor,
    metadata?: any,
  ) {
    return manager.getRepository(CatalogAuditEvent).save(
      manager.getRepository(CatalogAuditEvent).create({
        entityType,
        entityId,
        action,
        actorId: actor.id,
        actorRole: actor.role,
        metadata: metadata ?? null,
      }),
    );
  }

  private fieldDataSource(key: string): string | null {
    const map: Record<string, string> = {
      vehicleType: 'vehicle_type',
      vehicle_type: 'vehicle_type',
      fuelType: 'fuel',
      fuel_type: 'fuel',
      vehicleBrand: 'vehicle-brands',
      brand: 'vehicle-brands',
      vehicleModel: 'vehicle-models',
      model: 'vehicle-models',
      condition: 'condition',
      side: 'part_side',
      transmission: 'transmission',
      toolType: 'tool_type',
      unit: 'unit',
    };
    return map[key] ?? null;
  }

  private sort(value: any) {
    const key = String(value ?? 'price').toLowerCase();
    return (
      (
        {
          lowest_price: 'price',
          nearest: 'distance',
          best_rated: 'rating',
          fastest: 'speed',
          availability: 'stock',
        } as any
      )[key] ?? key
    );
  }
  private paged<T>(items: T[], total: number, query: any) {
    const limit = this.limit(query);
    const offset = this.offset(query);
    const page = query.page
      ? Math.max(1, Number(query.page))
      : Math.floor(offset / limit) + 1;
    return { items, total, page, pageSize: limit, limit, offset };
  }
  private pagedList<T>(rows: T[], offset: number, limit: number) {
    const items = rows.slice(offset, offset + limit);
    return {
      items,
      total: rows.length,
      page: Math.floor(offset / limit) + 1,
      pageSize: limit,
      limit,
      offset,
    };
  }
  private limit(query: any) {
    return Math.max(
      1,
      Math.min(100, Number(query.limit ?? query.pageSize ?? 20) || 20),
    );
  }
  private offset(query: any) {
    const limit = this.limit(query);
    return Math.max(
      0,
      Number(
        query.offset ?? (Math.max(1, Number(query.page ?? 1)) - 1) * limit,
      ) || 0,
    );
  }
  private boolean(value: any) {
    return value === true || value === 'true' || value === 1 || value === '1';
  }
  private strictBoolean(value: any, field: string) {
    if ([true, 'true', 1, '1'].includes(value)) return true;
    if ([false, 'false', 0, '0'].includes(value)) return false;
    throw new BadRequestException(`${field} no es válido.`);
  }
  private money(value: any) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > 1e9)
      throw new BadRequestException('Precio no válido.');
    return Number(number.toFixed(2));
  }
  private stock(value: any): number | null {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > 1e9)
      throw new BadRequestException('Stock no válido.');
    return number;
  }
  private minutes(value: any) {
    return this.integer(value, 0, 10080, 0);
  }
  private availability(value: any) {
    const text = String(value ?? 'available').toLowerCase();
    if (!['available', 'limited', 'on_order', 'unavailable'].includes(text))
      throw new BadRequestException('Disponibilidad no válida.');
    return text;
  }
  private currency(value: any) {
    const text = String(value ?? 'BOB').toUpperCase();
    if (!/^[A-Z]{3}$/.test(text))
      throw new BadRequestException('Moneda no válida.');
    return text;
  }
  private radius(value: any) {
    const number = Number(value ?? 10);
    if (!Number.isFinite(number) || number <= 0 || number > 500)
      throw new BadRequestException('Radio no válido.');
    return number;
  }
  private year(value: any): number | null {
    if (value === undefined || value === null || value === '') return null;
    return this.integer(value, 1886, new Date().getFullYear() + 2, 0);
  }
  private nullNumber(value: any): number | null {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number))
      throw new BadRequestException('Número no válido.');
    return number;
  }
  private nullInteger(value: any, min: number, max: number): number | null {
    if (value === undefined || value === null || value === '') return null;
    return this.integer(value, min, max, min);
  }
  private integer(value: any, min: number, max: number, fallback: number) {
    const number =
      value === undefined || value === null || value === ''
        ? fallback
        : Number(value);
    if (!Number.isInteger(number) || number < min || number > max)
      throw new BadRequestException('Número entero no válido.');
    return number;
  }
  private fieldType(value: any) {
    const type = String(value ?? 'text').toLowerCase();
    const allowed = [
      'text',
      'number',
      'single_select',
      'multi_select',
      'boolean',
      'date',
      'year',
      'brand',
      'model',
      'measurement',
      'color',
      'material',
      'additional_photo',
      'code',
    ];
    if (!allowed.includes(type))
      throw new BadRequestException('Tipo de campo no válido.');
    return type;
  }
  private text(value: any, max: number) {
    return String(value ?? '')
      .trim()
      .slice(0, max);
  }
  private nullText(value: any, max: number): string | null {
    const text = this.text(value, max);
    return text || null;
  }
  private requiredText(value: any, max: number) {
    const text = this.text(value, max);
    if (!text) throw new BadRequestException('El valor es obligatorio.');
    return text;
  }
  private requiredCode(value: any) {
    const code = String(value ?? '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
    if (!code) throw new BadRequestException('El código es obligatorio.');
    return code;
  }
  private fieldKey(value: any) {
    const key = String(value ?? '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(key))
      throw new BadRequestException('La clave del atributo no es válida.');
    return key;
  }
  private optionCode(value: any) {
    const code = String(value ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
    if (!code) throw new BadRequestException('El código es obligatorio.');
    return code;
  }
  private specialtyAreaCode(value: any) {
    const code = this.requiredCode(value);
    if (['CONSTRUCTION_MATERIALS', 'CONSTRUCTION_MATERIAL'].includes(code))
      return 'CONSTRUCTION';
    if (!['AUTOPARTS', 'TOOLS', 'CONSTRUCTION'].includes(code))
      throw new BadRequestException('Área de especialidad no válida.');
    return code;
  }
  private coordinateValue(value: any, min: number, max: number) {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max
      ? number
      : null;
  }
  private stringList(value: any) {
    return [
      ...new Set(
        (Array.isArray(value) ? value : [])
          .map((item) => String(item?.value ?? item ?? '').trim())
          .filter(Boolean),
      ),
    ].slice(0, 200);
  }
  private object(value: any) {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : {};
  }
  private safeExternalUrls(value: any) {
    return (Array.isArray(value) ? value : [])
      .filter((url) => /^https?:\/\//i.test(String(url)))
      .slice(0, 8)
      .map((readUrl) => ({ readUrl, thumbnailUrl: readUrl }));
  }
  private async categoryDescendsFrom(
    categories: Repository<Category>,
    category: Category,
    subcategory: Category,
  ) {
    const visited = new Set<string>();
    let cursor: Category | null = subcategory;
    while (cursor && !visited.has(cursor.id)) {
      if (cursor.id === category.id) return true;
      visited.add(cursor.id);
      cursor = cursor.parentId
        ? await categories.findOneBy({ id: cursor.parentId })
        : null;
    }
    return false;
  }
  private assertBusinessIds(ids: string[]) {
    if (!ids?.length)
      throw new ForbiddenException('No tienes un negocio asignado.');
  }
  private ownedBusinessId(ids: string[], requested?: unknown) {
    this.assertBusinessIds(ids);
    const id = String(requested ?? ids[0]);
    if (!ids.includes(id))
      throw new ForbiddenException('No puedes administrar este negocio.');
    return id;
  }
  private repo<T extends object>(entity: new () => T) {
    return this.dataSource.getRepository(entity);
  }
}
