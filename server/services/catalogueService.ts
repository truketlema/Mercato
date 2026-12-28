import { Router } from 'express';
import { SqliteStore } from '../db';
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
  checkAndReserveStock(items: Array<{ productId: string; quantity: number }>):
    | Promise<{ ok: boolean; error?: string }>
    | { ok: boolean; error?: string };
  decrementStock(items: Array<{ productId: string; quantity: number }>): Promise<void> | void;
  restoreStock(items: Array<{ productId: string; quantity: number }>): Promise<void> | void;
}

export class CatalogueService implements ICatalogueService {
  readonly router: Router;

  constructor(
    _db: SqliteStore,
    _auth: Pick<IAuthService, 'requireAuth' | 'requireAdmin'>,
  ) {
    this.router = Router();
    this.router.use((_req, res) => {
      res.status(501).json({ error: 'Catalogue component is not implemented yet.' });
    });
  }

  listProducts(): ProductRecord[] {
    return [];
  }

  getProductById(_id: string): ProductRecord | null {
    return null;
  }

  checkAndReserveStock(): { ok: boolean; error?: string } {
    return { ok: false, error: 'Catalogue component is not implemented yet.' };
  }

  decrementStock(): void {}

  restoreStock(): void {}
}
