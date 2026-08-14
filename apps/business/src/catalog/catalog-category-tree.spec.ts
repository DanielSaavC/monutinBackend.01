import { CatalogService } from './catalog.service';
import { Category } from '../entities/business.entity';

const queryBuilder = () => {
  const qb: Record<string, jest.Mock> = {};
  for (const method of ['where', 'andWhere', 'orderBy', 'addOrderBy']) {
    qb[method] = jest.fn().mockReturnValue(qb);
  }
  qb.getMany = jest.fn();
  return qb;
};

const category = (
  id: string,
  name: string,
  parentId: string | null,
  businessTypeCode: string | null,
  level: number,
) =>
  ({
    id,
    name,
    parentId,
    businessTypeCode,
    level,
    sortOrder: 10,
    isActive: true,
  }) as Category;

describe('CatalogService.categoryTree public type fallback', () => {
  it('includes only typed or genuinely used untyped categories and their ancestors', async () => {
    const allQb = queryBuilder();
    const usedQb = queryBuilder();
    const root = category('root', 'Comida', null, null, 0);
    const used = category('used', 'Hamburguesas', 'root', null, 1);
    const unrelated = category('unrelated', 'No usada', null, null, 0);
    const typed = category('typed', 'Platos del día', null, 'RESTAURANTS', 0);
    const otherType = category(
      'other-type',
      'Herramientas',
      null,
      'REPAIRS_TOOLS',
      0,
    );
    allQb.getMany.mockResolvedValue([root, used, unrelated, typed, otherType]);
    usedQb.getMany.mockResolvedValue([used]);
    const categoryRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(allQb)
        .mockReturnValueOnce(usedQb),
    };
    const dataSource = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === Category) return categoryRepository;
        throw new Error('Unexpected repository');
      }),
    };
    const service = new CatalogService(
      dataSource as any,
      { get: jest.fn() } as any,
      {} as any,
      {} as any,
    );

    const result = await service.categoryTree('RESTAURANTS');

    expect(result).toMatchObject({
      total: 3,
      items: [
        { id: 'root', children: [{ id: 'used', children: [] }] },
        { id: 'typed', children: [] },
      ],
    });
    expect(usedQb.where).toHaveBeenCalledWith('usedCategory.isActive = true');
    expect(usedQb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('used_inventory_business'),
      { usedCategoryBusinessTypeCode: 'RESTAURANTS' },
    );
    const usageCondition = usedQb.andWhere.mock.calls
      .map(([condition]) => String(condition))
      .join('\n');
    expect(usageCondition).toContain('used_global_product');
    expect(usageCondition).toContain('used_legacy_product');
    expect(usageCondition).toContain('"used_inventory"."availability"');
  });

  it('returns an empty public tree when there are no typed or used categories', async () => {
    const allQb = queryBuilder();
    const usedQb = queryBuilder();
    allQb.getMany.mockResolvedValue([
      category('other', 'Farmacia', null, 'PHARMACY', 0),
    ]);
    usedQb.getMany.mockResolvedValue([]);
    const categoryRepository = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(allQb)
        .mockReturnValueOnce(usedQb),
    };
    const dataSource = {
      getRepository: jest.fn().mockReturnValue(categoryRepository),
    };
    const service = new CatalogService(
      dataSource as any,
      { get: jest.fn() } as any,
      {} as any,
      {} as any,
    );

    await expect(service.categoryTree('RESTAURANTS')).resolves.toEqual({
      items: [],
      total: 0,
    });
  });
});
