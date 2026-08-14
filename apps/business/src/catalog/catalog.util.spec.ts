import {
  catalogDistanceKm,
  evaluateSpecialty,
  sortCatalogOffers,
} from './catalog.util';
import { BusinessSpecialty } from './entities/catalog.entity';

describe('catalog matching utilities', () => {
  const specialty = {
    vehicleTypes: ['car'],
    fuels: ['diesel'],
    brandIds: ['10000000-0000-4000-8000-000000000001'],
    modelIds: [],
    conditions: ['new'],
    toolTypes: [],
    yearMin: 2010,
    yearMax: 2025,
  } as BusinessSpecialty;

  it('accepts an autorepair request compatible by type, fuel and brand', () => {
    const result = evaluateSpecialty(specialty, {
      vehicleType: 'car',
      fuelType: 'diesel',
      vehicleBrand: '10000000-0000-4000-8000-000000000001',
      vehicleYear: 2020,
      condition: 'new',
    });

    expect(result.compatible).toBe(true);
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        'vehicle_type',
        'fuel_type',
        'vehicle_brand',
        'vehicle_year',
      ]),
    );
  });

  it.each([
    ['vehicleType', 'truck', 'vehicle_type'],
    ['fuelType', 'gasoline', 'fuel_type'],
    ['vehicleBrand', '20000000-0000-4000-8000-000000000002', 'vehicle_brand'],
  ])('excludes a request with incompatible %s', (key, value, reason) => {
    const result = evaluateSpecialty(specialty, { [key]: value });

    expect(result.compatible).toBe(false);
    expect(result.exclusions).toContain(reason);
  });

  it('does not reject attributes the customer explicitly does not know', () => {
    expect(
      evaluateSpecialty(specialty, {
        vehicleType: 'unknown',
        fuelType: 'no_se',
      }).compatible,
    ).toBe(true);
  });

  it('calculates distance and orders offers by price', () => {
    expect(catalogDistanceKm(0, 0, 0, 1)).toBeCloseTo(111.19, 1);
    expect(
      sortCatalogOffers(
        [
          { id: 'expensive', price: 20 },
          { id: 'cheap', price: 10 },
        ],
        'price',
      ).map((item) => item.id),
    ).toEqual(['cheap', 'expensive']);
  });
});
