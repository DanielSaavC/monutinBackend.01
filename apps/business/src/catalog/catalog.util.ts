import { BusinessSpecialty } from './entities/catalog.entity';

export const normalizeCatalogText = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const catalogDistanceKm = (
  lat1?: number | null,
  lon1?: number | null,
  lat2?: number | null,
  lon2?: number | null,
): number | null => {
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = rad(lat2! - lat1!);
  const dLon = rad(lon2! - lon1!);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1!)) * Math.cos(rad(lat2!)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

export interface SpecialtyDecision {
  compatible: boolean;
  reasons: string[];
  exclusions: string[];
}

export const evaluateSpecialty = (
  specialty: BusinessSpecialty,
  attributes: Record<string, unknown>,
): SpecialtyDecision => {
  const reasons: string[] = [];
  const exclusions: string[] = [];
  const one = (key: string) => String(attributes[key] ?? '').trim();
  const check = (key: string, allowed: string[], label: string) => {
    const value = one(key);
    if (!value || value === 'unknown' || value === 'no_se') return;
    if (allowed.length && !allowed.includes(value)) exclusions.push(label);
    else if (allowed.length) reasons.push(label);
  };
  check('vehicleType', specialty.vehicleTypes ?? [], 'vehicle_type');
  check('fuelType', specialty.fuels ?? [], 'fuel_type');
  check('vehicleBrand', specialty.brandIds ?? [], 'vehicle_brand');
  check('vehicleModel', specialty.modelIds ?? [], 'vehicle_model');
  check('condition', specialty.conditions ?? [], 'condition');
  check('toolType', specialty.toolTypes ?? [], 'tool_type');
  const year = Number(attributes.vehicleYear);
  if (Number.isFinite(year)) {
    if (specialty.yearMin && year < specialty.yearMin)
      exclusions.push('year_min');
    if (specialty.yearMax && year > specialty.yearMax)
      exclusions.push('year_max');
    if (!exclusions.includes('year_min') && !exclusions.includes('year_max')) {
      reasons.push('vehicle_year');
    }
  }
  return { compatible: exclusions.length === 0, reasons, exclusions };
};

export const sortCatalogOffers = (items: any[], sort = 'price'): any[] => {
  const rows = [...items];
  const value = (item: any, key: string, fallback: number) => {
    const number = Number(item[key]);
    return Number.isFinite(number) ? number : fallback;
  };
  if (sort === 'distance')
    return rows.sort(
      (a, b) => value(a, 'distanceKm', 1e9) - value(b, 'distanceKm', 1e9),
    );
  if (sort === 'rating')
    return rows.sort((a, b) => value(b, 'rating', 0) - value(a, 'rating', 0));
  if (sort === 'speed')
    return rows.sort(
      (a, b) =>
        value(a, 'preparationMinutes', 1e9) -
        value(b, 'preparationMinutes', 1e9),
    );
  if (sort === 'stock')
    return rows.sort((a, b) => value(b, 'stock', -1) - value(a, 'stock', -1));
  return rows.sort((a, b) => value(a, 'price', 1e9) - value(b, 'price', 1e9));
};
