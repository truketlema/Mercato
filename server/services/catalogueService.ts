import crypto from 'crypto';
import { Request, Response, Router } from 'express';
import { roundCurrency } from '../currency';
import { SqliteStore } from '../db';
import { requireInternalKey } from '../internalAuth';
import { ARTWORK_KEYS, PRODUCT_CATEGORIES } from '../catalogueMeta';
import { AppLocale, localeError, localizedError, requestLocale } from '../locale';
import { ProductRecord } from '../types';
import { IAuthService } from './authService';

export interface ICatalogueService {
  router: Router;
  listProducts(filters?: {
    search?: string;
    category?: string;
    inStock?: boolean;
    maxPrice?: number;
    sort?: string;
    includeInactive?: boolean;
  }): ProductRecord[];
  getProductById(id: string): Promise<ProductRecord | null> | ProductRecord | null;
  checkAndReserveStock(
    items: Array<{ productId: string; quantity: number }>,
    locale?: AppLocale,
  ):
    | Promise<{ ok: boolean; error?: string }>
    | { ok: boolean; error?: string };
  decrementStock(items: Array<{ productId: string; quantity: number }>): Promise<void> | void;
  restoreStock(items: Array<{ productId: string; quantity: number }>): Promise<void> | void;
}

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  name_am: string;
  brand: string;
  brand_am: string;
  category: ProductRecord['category'];
  price: number;
  compare_at_price: number | null;
  stock: number;
  rating: number;
  review_count: number;
  artwork_key: string;
  summary: string;
  summary_am: string;
  description: string;
  description_am: string;
  specs_json: string;
  specs_am_json: string;
  featured: number;
  delivery_days: number;
  is_active: number;
  created_at: string;
}

function mapProduct(row: ProductRow): ProductRecord {
  let specsEn: Record<string, string> = {};
  let specsAm: Record<string, string> = {};
  try {
    specsEn = JSON.parse(row.specs_json) as Record<string, string>;
  } catch {
    specsEn = {};
  }
  try {
    specsAm = JSON.parse(row.specs_am_json) as Record<string, string>;
  } catch {
    specsAm = {};
  }
  return {
    id: row.id,
    sku: row.sku,
    nameEn: row.name,
    nameAm: row.name_am || row.name,
    name: row.name,
    brandEn: row.brand,
    brandAm: row.brand_am || row.brand,
    brand: row.brand,
    category: row.category,
    price: Number(row.price),
    compareAtPrice: row.compare_at_price !== null ? Number(row.compare_at_price) : null,
    stock: Number(row.stock),
    rating: Number(row.rating),
    reviewCount: Number(row.review_count),
    artworkKey: row.artwork_key,
    summaryEn: row.summary,
    summaryAm: row.summary_am || row.summary,
    summary: row.summary,
    descriptionEn: row.description,
    descriptionAm: row.description_am || row.description,
    description: row.description,
    specsEn,
    specsAm,
    specs: specsEn,
    featured: Boolean(row.featured),
    deliveryDays: Number(row.delivery_days),
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
  };
}

export class CatalogueService implements ICatalogueService {
  readonly router: Router;

  constructor(
    private readonly db: SqliteStore,
    private readonly auth: Pick<IAuthService, 'requireAuth' | 'requireAdmin'>,
  ) {
    this.router = Router();
    this.registerRoutes();
  }

  listProducts(filters: {
    search?: string;
    category?: string;
    inStock?: boolean;
    maxPrice?: number;
    sort?: string;
    includeInactive?: boolean;
  } = {}): ProductRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!filters.includeInactive) {
      clauses.push('is_active = 1');
    }

    if (filters.category && filters.category !== 'All') {
      clauses.push('category = ?');
      params.push(filters.category);
    }

    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      clauses.push(
        '(LOWER(name) LIKE ? OR LOWER(name_am) LIKE ? OR LOWER(brand) LIKE ? OR LOWER(brand_am) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(summary_am) LIKE ? OR LOWER(sku) LIKE ?)',
      );
      params.push(q, q, q, q, q, q, q);
    }

    if (filters.inStock) {
      clauses.push('stock > 0');
    }

    if (typeof filters.maxPrice === 'number' && Number.isFinite(filters.maxPrice) && filters.maxPrice > 0) {
      clauses.push('price <= ?');
      params.push(filters.maxPrice);
    }

    let orderBy = 'featured DESC, review_count DESC';
    switch (filters.sort) {
      case 'price_asc':
        orderBy = 'price ASC';
        break;
      case 'price_desc':
        orderBy = 'price DESC';
        break;
      case 'rating':
        orderBy = 'rating DESC, review_count DESC';
        break;
      case 'newest':
        orderBy = 'created_at DESC';
        break;
      default:
        orderBy = 'featured DESC, review_count DESC';
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.all<ProductRow>(`SELECT * FROM products ${whereSql} ORDER BY ${orderBy}`, params);
    return rows.map(mapProduct);
  }

  getProductById(id: string): ProductRecord | null {
    const row = this.db.get<ProductRow>('SELECT * FROM products WHERE id = ?', [id]);
    return row ? mapProduct(row) : null;
  }

  checkAndReserveStock(
    items: Array<{ productId: string; quantity: number }>,
    locale: AppLocale = 'am',
  ): {
    ok: boolean;
    error?: string;
  } {
    if (!items.length) {
      return { ok: false, error: localeError(locale, 'Cart is empty.', 'ቅርጫቱ ባዶ ነው።') };
    }

    // Aggregate duplicate product lines so the total requested qty is checked atomically
    const aggregated = new Map<string, number>();
    for (const item of items) {
      if (!item.productId || !Number.isInteger(item.quantity) || item.quantity < 1) {
        return { ok: false, error: localeError(locale, 'Invalid product quantity.', 'የእቃው ብዛት ልክ አይደለም።') };
      }
      aggregated.set(item.productId, (aggregated.get(item.productId) ?? 0) + item.quantity);
    }

    return this.db.runTransaction<{ ok: boolean; error?: string }>((tx) => {
      for (const [productId, quantity] of aggregated.entries()) {
        const row = tx.queryOne<{ name: string; name_am: string; stock: number; is_active: number }>(
          'SELECT name, name_am, stock, is_active FROM products WHERE id = ?',
          [productId],
        );
        if (!row || !row.is_active) {
          return {
            commit: false,
            result: {
              ok: false,
              error: localeError(
                locale,
                'One or more products are no longer available.',
                'አንድ ወይም ከዚያ በላይ እቃዎች አይገኙም።',
              ),
            },
          };
        }
        const modified = tx.exec(
          'UPDATE products SET stock = stock - ? WHERE id = ? AND is_active = 1 AND stock >= ?',
          [quantity, productId, quantity],
        );
        if (modified !== 1) {
          const productName = locale === 'am' ? row.name_am || row.name : row.name;
          return {
            commit: false,
            result: {
              ok: false,
              error: localeError(
                locale,
                `Only ${Number(row.stock)} unit(s) remaining for ${row.name}.`,
                `ለ${productName} ${Number(row.stock)} ብቻ ቀርቷል።`,
              ),
            },
          };
        }
      }
      return { commit: true, result: { ok: true } };
    });
  }

  decrementStock(items: Array<{ productId: string; quantity: number }>): void {
    const res = this.checkAndReserveStock(items);
    if (!res.ok) {
      throw new Error(res.error || 'ክምችት በቂ አይደለም።');
    }
  }

  restoreStock(items: Array<{ productId: string; quantity: number }>): void {
    this.db.runBatch(
      items.map((item) => ({
        sql: 'UPDATE products SET stock = stock + ? WHERE id = ?',
        params: [item.quantity, item.productId],
      })),
    );
  }

  private registerRoutes(): void {
    this.router.get('/categories', (_req: Request, res: Response) => {
      const rows = this.db.all<{ category: string; count: number }>(
        'SELECT category, COUNT(*) as count FROM products WHERE is_active = 1 GROUP BY category ORDER BY category ASC',
      );
      res.json({ categories: rows });
    });

    this.router.get('/products', (req: Request, res: Response) => {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const category = typeof req.query.category === 'string' ? req.query.category : undefined;
      const inStock = req.query.inStock === 'true';
      const maxPrice = req.query.maxPrice ? Number(req.query.maxPrice) : undefined;
      const sort = typeof req.query.sort === 'string' ? req.query.sort : undefined;
      const includeInactive = req.query.includeInactive === 'true';

      if (includeInactive) {
        this.auth.requireAdmin(req, res, () => {
          const products = this.listProducts({
            search,
            category,
            inStock,
            maxPrice,
            sort,
            includeInactive: true,
          });
          res.json({ products, total: products.length });
        });
        return;
      }

      const products = this.listProducts({ search, category, inStock, maxPrice, sort, includeInactive: false });
      res.json({ products, total: products.length });
    });

    this.router.get('/products/:id', (req: Request, res: Response) => {
      const product = this.getProductById(String(req.params.id));
      if (!product) {
        res.status(404).json({ error: localizedError(req, 'Product not found.', 'እቃው አልተገኘም።') });
        return;
      }
      res.json({ product });
    });

    // Admin CRUD
    this.router.post('/products', this.auth.requireAdmin, (req: Request, res: Response) => {
      const name = String(req.body?.nameEn ?? req.body?.name ?? '').trim();
      const nameAm = String(req.body?.nameAm ?? '').trim();
      const brand = String(req.body?.brandEn ?? req.body?.brand ?? '').trim();
      const brandAm = String(req.body?.brandAm ?? '').trim();
      const sku = String(req.body?.sku ?? `MRC-${crypto.randomUUID().slice(0, 6).toUpperCase()}`).trim().toUpperCase();
      const category = String(req.body?.category ?? 'Electronics') as ProductRecord['category'];
      const price = Number(req.body?.price);
      const compareAtRaw = req.body?.compareAtPrice;
      const compareAtPrice = compareAtRaw !== undefined && compareAtRaw !== null && compareAtRaw !== '' ? Number(compareAtRaw) : null;
      const stock = Number(req.body?.stock);
      const artworkKey = String(req.body?.artworkKey ?? 'phone');
      const summary = String(req.body?.summaryEn ?? req.body?.summary ?? '').trim();
      const summaryAm = String(req.body?.summaryAm ?? '').trim();
      const description = String(req.body?.descriptionEn ?? req.body?.description ?? summary).trim();
      const descriptionAm = String(req.body?.descriptionAm ?? '').trim();
      const deliveryDays = Math.max(1, Math.min(14, Number(req.body?.deliveryDays ?? 2)));
      const specs = typeof req.body?.specs === 'object' && req.body?.specs !== null ? req.body.specs : {};

      if (!name || name.length < 3) {
        res.status(400).json({
          error: localizedError(req, 'Product name must be at least 3 characters.', 'የእቃው ስም ቢያንስ 3 ቁምፊ መሆን አለበት።'),
        });
        return;
      }
      if (!brand) {
        res.status(400).json({ error: localizedError(req, 'Brand name is required.', 'የአምራች / ሻጭ ስም ያስፈልጋል።') });
        return;
      }
      if (!PRODUCT_CATEGORIES.includes(category)) {
        res.status(400).json({ error: localizedError(req, 'Select a valid product category.', 'ትክክለኛ የእቃ ምድብ ይምረጡ።') });
        return;
      }
      if (!Number.isFinite(price) || price <= 0) {
        res.status(400).json({ error: localizedError(req, 'Price must be greater than 0.', 'ዋጋ ከ0 መብለጥ አለበት።') });
        return;
      }
      if (!Number.isInteger(stock) || stock < 0) {
        res.status(400).json({
          error: localizedError(req, 'Stock must be a non-negative integer.', 'ክምችት አሉታዊ ያልሆነ ሙሉ ቁጥር መሆን አለበት።'),
        });
        return;
      }
      if (!summary) {
        res.status(400).json({ error: localizedError(req, 'Product summary is required.', 'የእቃው አጭር መግለጫ ያስፈልጋል።') });
        return;
      }

      const existingSku = this.db.get('SELECT id FROM products WHERE sku = ?', [sku]);
      if (existingSku) {
        res.status(409).json({
          error: localizedError(req, `SKU ${sku} is already in use.`, `ኤስኬዩ ${sku} አስቀድሞ ጥቅም ላይ ውሏል።`),
        });
        return;
      }

      const id = `prod-${crypto.randomUUID().slice(0, 8)}`;
      const safeArtwork = ARTWORK_KEYS.includes(artworkKey as typeof ARTWORK_KEYS[number]) ? artworkKey : 'coffee';
      const createdAt = new Date().toISOString();

      this.db.run(
        `INSERT INTO products (
          id, sku, name, name_am, brand, brand_am, category, price, compare_at_price, stock,
          rating, review_count, artwork_key, summary, summary_am, description, description_am,
          specs_json, specs_am_json,
          featured, delivery_days, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 4.8, 0, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?)`,
        [
          id,
          sku,
          name,
          nameAm || name,
          brand,
          brandAm || brand,
          category,
          roundCurrency(price),
          compareAtPrice !== null && Number.isFinite(compareAtPrice) ? roundCurrency(compareAtPrice) : null,
          stock,
          safeArtwork,
          summary,
          summaryAm || summary,
          description,
          descriptionAm || description,
          JSON.stringify(specs),
          JSON.stringify(req.body?.specsAm ?? {}),
          deliveryDays,
          createdAt,
        ],
      );

      const created = this.getProductById(id);
      res.status(201).json({ product: created });
    });

    this.router.patch('/products/:id', this.auth.requireAdmin, (req: Request, res: Response) => {
      const id = String(req.params.id);
      const existing = this.getProductById(id);
      if (!existing) {
        res.status(404).json({ error: localizedError(req, 'Product not found.', 'እቃው አልተገኘም።') });
        return;
      }

      const name = req.body?.nameEn !== undefined
        ? String(req.body.nameEn).trim()
        : req.body?.name !== undefined ? String(req.body.name).trim() : existing.nameEn;
      const nameAm = req.body?.nameAm !== undefined ? String(req.body.nameAm).trim() : existing.nameAm;
      const brand = req.body?.brandEn !== undefined
        ? String(req.body.brandEn).trim()
        : req.body?.brand !== undefined ? String(req.body.brand).trim() : existing.brandEn;
      const brandAm = req.body?.brandAm !== undefined ? String(req.body.brandAm).trim() : existing.brandAm;
      const category = req.body?.category !== undefined ? String(req.body.category) as ProductRecord['category'] : existing.category;
      const price = req.body?.price !== undefined ? Number(req.body.price) : existing.price;
      const stock = req.body?.stock !== undefined ? Number(req.body.stock) : existing.stock;
      const summary = req.body?.summaryEn !== undefined
        ? String(req.body.summaryEn).trim()
        : req.body?.summary !== undefined ? String(req.body.summary).trim() : existing.summaryEn;
      const summaryAm = req.body?.summaryAm !== undefined ? String(req.body.summaryAm).trim() : existing.summaryAm;
      const isActive = req.body?.isActive !== undefined ? (req.body.isActive ? 1 : 0) : existing.isActive ? 1 : 0;

      if (!name || !PRODUCT_CATEGORIES.includes(category) || !Number.isFinite(price) || price <= 0 || !Number.isInteger(stock) || stock < 0) {
        res.status(400).json({
          error: localizedError(req, 'Invalid product fields supplied.', 'የተላኩ የእቃ መረጃዎች ልክ አይደሉም።'),
        });
        return;
      }

      this.db.run(
        `UPDATE products
         SET name = ?, name_am = ?, brand = ?, brand_am = ?, category = ?, price = ?,
             stock = ?, summary = ?, summary_am = ?, is_active = ?
         WHERE id = ?`,
        [name, nameAm || name, brand, brandAm || brand, category, roundCurrency(price), stock, summary, summaryAm || summary, isActive, id],
      );

      res.json({ product: this.getProductById(id) });
    });

    this.router.delete('/products/:id', this.auth.requireAdmin, (req: Request, res: Response) => {
      const id = String(req.params.id);
      const existing = this.getProductById(id);
      if (!existing) {
        res.status(404).json({ error: localizedError(req, 'Product not found.', 'እቃው አልተገኘም።') });
        return;
      }
      this.db.run('UPDATE products SET is_active = 0 WHERE id = ?', [id]);
      res.json({ archived: true, id });
    });

    // Private internal stock coordination endpoints for Order Service container
    this.router.post('/internal/stock/check', requireInternalKey, (req: Request, res: Response) => {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      const locale = req.body?.locale === 'en' ? 'en' : requestLocale(req);
      res.json(this.checkAndReserveStock(items, locale));
    });

    this.router.post('/internal/stock/decrement', requireInternalKey, (req: Request, res: Response) => {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      try {
        this.decrementStock(items);
        res.json({ ok: true });
      } catch (err) {
        res.status(409).json({
          ok: false,
          error: err instanceof Error ? err.message : localizedError(req, 'Insufficient stock.', 'ክምችት በቂ አይደለም።'),
        });
      }
    });

    this.router.post('/internal/stock/restore', requireInternalKey, (req: Request, res: Response) => {
      const items = Array.isArray(req.body?.items) ? req.body.items : [];
      this.restoreStock(items);
      res.json({ ok: true });
    });
  }
}
