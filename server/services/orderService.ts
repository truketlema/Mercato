import { Router } from 'express';
import { SqliteStore } from '../db';
import { OrderRecord } from '../types';
import { IAuthService } from './authService';
import { ICatalogueService } from './catalogueService';
import { INotificationService } from './notificationService';
import { IPaymentService } from './paymentService';

export interface IOrderService {
  router: Router;
  listAllOrders(): Promise<OrderRecord[]> | OrderRecord[];
  getOrderById(orderId: string): Promise<OrderRecord | null> | OrderRecord | null;
}

export class OrderService implements IOrderService {
  readonly router: Router;

  constructor(
    _db: SqliteStore,
    _auth: Pick<IAuthService, 'requireAuth' | 'requireAdmin'>,
    _catalogue: Pick<ICatalogueService, 'getProductById' | 'checkAndReserveStock' | 'decrementStock' | 'restoreStock'>,
    _payment: Pick<IPaymentService, 'charge' | 'getLatestPaymentForOrder'>,
    _notification: Pick<INotificationService, 'sendOrderEmail'>,
  ) {
    this.router = Router();
    this.router.use((_req, res) => {
      res.status(501).json({ error: 'Order component is not implemented yet.' });
    });
  }

  listAllOrders(): OrderRecord[] {
    return [];
  }

  getOrderById(_orderId: string): OrderRecord | null {
    return null;
  }
}
