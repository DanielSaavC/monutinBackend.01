import { BadRequestException } from '@nestjs/common';
import { QuotationRequestsService } from './quotation-requests.service';

describe('QuotationRequestsService category hierarchy', () => {
  const root = {
    id: 'root',
    parentId: null,
    name: 'Repuestos y herramientas',
    isActive: true,
  };
  const middle = {
    id: 'middle',
    parentId: root.id,
    name: 'Herramientas',
    isActive: true,
  };
  const leaf = {
    id: 'leaf',
    parentId: middle.id,
    name: 'Herramientas manuales',
    isActive: true,
  };
  const unrelated = {
    id: 'unrelated',
    parentId: null,
    name: 'Farmacia',
    isActive: true,
  };
  const rows = new Map(
    [root, middle, leaf, unrelated].map((category) => [category.id, category]),
  );
  const categories = {
    findOneBy: jest.fn(async (where: { id: string; isActive?: boolean }) => {
      const row = rows.get(where.id);
      if (!row || (where.isActive === true && !row.isActive)) return null;
      return row;
    }),
  };
  const service = new QuotationRequestsService(
    { getRepository: () => categories } as any,
    {} as any,
    {} as any,
    {} as any,
  );

  it('accepts a leaf nested more than one level below the selected root', async () => {
    await expect(
      (service as any).canonicalCategories(root.id, leaf.id),
    ).resolves.toEqual({ category: root, subcategory: leaf });
  });

  it('rejects a leaf outside the selected root', async () => {
    await expect(
      (service as any).canonicalCategories(unrelated.id, leaf.id),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
