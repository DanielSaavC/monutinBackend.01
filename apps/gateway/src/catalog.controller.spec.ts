import { of } from 'rxjs';
import { CatalogController } from './catalog.controller';

describe('CatalogController partner specialty isolation', () => {
  const request = {
    user: {
      sub: 'owner-1',
      businessIds: ['business-1', 'business-2'],
    },
  };

  it('passes only an explicitly owned business to the specialty listing', async () => {
    const business = { send: jest.fn().mockReturnValue(of({ items: [] })) };
    const controller = new CatalogController(business as any);

    await controller.specialties(request, 'business-2');

    expect(business.send).toHaveBeenCalledWith(
      { cmd: 'partner_specialties_list' },
      {
        businessIds: ['business-1', 'business-2'],
        businessId: 'business-2',
      },
    );
  });

  it('rejects a specialty business outside the authenticated account', () => {
    const business = { send: jest.fn() };
    const controller = new CatalogController(business as any);

    expect(() => controller.specialties(request, 'business-3')).toThrow(
      'No puedes administrar este negocio.',
    );
    expect(business.send).not.toHaveBeenCalled();
  });

  it('pins every saved specialty to the selected owned business', async () => {
    const business = { send: jest.fn().mockReturnValue(of({ items: [] })) };
    const controller = new CatalogController(business as any);

    await controller.saveSpecialties(request, {
      businessId: 'business-2',
      items: [{ businessId: 'business-1', areaCode: 'AUTOPARTS' }],
    });

    expect(business.send).toHaveBeenCalledWith(
      { cmd: 'partner_specialties_save' },
      expect.objectContaining({
        input: expect.objectContaining({
          businessId: 'business-2',
          items: [
            expect.objectContaining({
              businessId: 'business-2',
              areaCode: 'AUTOPARTS',
            }),
          ],
        }),
      }),
    );
  });
});

describe('CatalogController public catalog browse', () => {
  it('forwards every public browse filter to the business service', async () => {
    const response = { items: [], total: 0 };
    const business = { send: jest.fn().mockReturnValue(of(response)) };
    const controller = new CatalogController(business as any);
    const query = {
      categoryId: 'category-1',
      businessTypeCode: 'RESTAURANTS',
      zone: 'Centro',
      catalogMode: 'PERECEDEROS',
      q: 'hamburguesa',
      sort: 'recent',
      limit: '20',
      offset: '0',
    };

    await expect(controller.browse(query)).resolves.toEqual(response);
    expect(business.send).toHaveBeenCalledWith(
      { cmd: 'catalog_browse' },
      { query },
    );
  });
});
