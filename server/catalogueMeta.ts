export const PRODUCT_CATEGORIES = [
  'Coffee',
  'Food',
  'Clothing',
  'Household',
  'Electronics',
  'Beauty',
] as const;

export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

export const ARTWORK_KEYS = [
  'coffee',
  'jebena',
  'berbere',
  'teff',
  'shiro',
  'netela',
  'gabi',
  'mitad',
  'solar',
  'phone',
  'powerbank',
  'butter',
] as const;

export const ETHIOPIAN_CITIES = [
  'Addis Ababa',
  'Adama',
  'Hawassa',
  'Bahir Dar',
  'Dire Dawa',
  'Mekelle',
] as const;

export const CATALOGUE_EDITION = 'merkato-local-v3';
