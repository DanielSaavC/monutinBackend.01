import { BusinessService } from './business.service';

describe('BusinessService unlimited products', () => {
  it('creates products consecutively without consulting productLimit', async () => {
    const business = {
      id: 'business-1',
      category: 'Restaurante',
      productLimit: 0,
    };
    const businessRepository = {
      findOne: jest.fn().mockResolvedValue(business),
    };
    const productRepository = {
      count: jest.fn(),
      save: jest.fn(async (product: unknown) => product),
    };
    const service = new BusinessService(
      businessRepository as any,
      {} as any,
      productRepository as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const draft = {
      businessId: business.id,
      name: 'Producto',
      description: 'Descripción válida',
      price: 10,
      imageUrl: 'https://example.test/product.png',
      categoryName: 'Principal',
      subcategoryName: 'General',
    };

    await expect(
      service.createProduct({ ...draft, id: 'product-1' }),
    ).resolves.toMatchObject({ id: 'product-1' });
    await expect(
      service.createProduct({ ...draft, id: 'product-2' }),
    ).resolves.toMatchObject({ id: 'product-2' });

    expect(productRepository.save).toHaveBeenCalledTimes(2);
    expect(productRepository.count).not.toHaveBeenCalled();
  });
});
