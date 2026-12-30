import { Request, Response, Router, NextFunction } from 'express';
import { getInternalServiceKey } from './internalAuth';
import {
  NotificationEmailRecord,
  OrderRecord,
  PaymentRecord,
  ProductRecord,
  UserRecord,
} from './types';
import { localizedError } from './locale';
import { AuthenticatedRequest, IAuthService } from './services/authService';
import { ICatalogueService } from './services/catalogueService';
import { INotificationService, SendOrderEmailInput } from './services/notificationService';
import { IOrderService } from './services/orderService';
import { ChargeRequest, IPaymentService } from './services/paymentService';

const SERVICE_TIMEOUT_MS = 5000;

async function internalFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-internal-service-key': getInternalServiceKey(),
    ...(options.headers as Record<string, string> | undefined),
  };
  const res = await fetch(url, {
    ...options,
    headers,
    signal: options.signal ?? AbortSignal.timeout(SERVICE_TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Service call failed (${res.status}) ${url}: ${text}`);
  }
  return (await res.json()) as T;
}

export class HttpAuthClient implements Pick<IAuthService, 'requireAuth' | 'requireAdmin'> {
  constructor(private readonly baseUrl: string) {}

  private async verify(req: Request): Promise<{ status: 'ok'; user: UserRecord } | { status: 'unauthorized' } | { status: 'unavailable' }> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return { status: 'unauthorized' };
    try {
      const res = await fetch(`${this.baseUrl}/api/auth/me`, {
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS),
      });
      if (res.status === 401 || res.status === 403) return { status: 'unauthorized' };
      if (!res.ok) return { status: 'unavailable' };
      const data = (await res.json()) as { user?: UserRecord };
      return data.user ? { status: 'ok', user: data.user } : { status: 'unauthorized' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    this.verify(req)
      .then((result) => {
        if (result.status === 'unavailable') {
          res.status(503).json({
            error: localizedError(
              req,
              'Authentication service is temporarily unavailable.',
              'የማረጋገጫ አገልግሎት ለጊዜው አይገኝም።',
            ),
          });
          return;
        }
        if (result.status !== 'ok') {
          res.status(401).json({
            error: localizedError(req, 'Authentication required. Please sign in.', 'መግባት ያስፈልጋል። እባክዎ ይግቡ።'),
          });
          return;
        }
        req.user = result.user;
        next();
      })
      .catch(() => {
        res.status(503).json({
          error: localizedError(
            req,
            'Authentication service is temporarily unavailable.',
            'የማረጋገጫ አገልግሎት ለጊዜው አይገኝም።',
          ),
        });
      });
  };

  requireAdmin = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    this.requireAuth(req, res, () => {
      if (!req.user || req.user.role !== 'admin') {
        res.status(403).json({
          error: localizedError(req, 'Administrator access required.', 'የአስተዳዳሪ ፈቃድ ያስፈልጋል።'),
        });
        return;
      }
      next();
    });
  };
}

export class HttpCatalogueClient implements Pick<
  ICatalogueService,
  'getProductById' | 'checkAndReserveStock' | 'decrementStock' | 'restoreStock'
> {
  constructor(private readonly baseUrl: string) {}

  async getProductById(id: string): Promise<ProductRecord | null> {
    const res = await fetch(`${this.baseUrl}/api/catalogue/products/${encodeURIComponent(id)}`, {
      signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Catalogue lookup failed (${res.status})`);
    const data = (await res.json()) as { product: ProductRecord };
    return data.product;
  }

  async checkAndReserveStock(
    items: Array<{ productId: string; quantity: number }>,
    locale: 'en' | 'am' = 'am',
  ): Promise<{ ok: boolean; error?: string }> {
    return internalFetch<{ ok: boolean; error?: string }>(
      `${this.baseUrl}/api/catalogue/internal/stock/check`,
      {
        method: 'POST',
        body: JSON.stringify({ items, locale }),
      },
    );
  }

  async decrementStock(items: Array<{ productId: string; quantity: number }>): Promise<void> {
    await internalFetch(`${this.baseUrl}/api/catalogue/internal/stock/decrement`, {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  }

  async restoreStock(items: Array<{ productId: string; quantity: number }>): Promise<void> {
    await internalFetch(`${this.baseUrl}/api/catalogue/internal/stock/restore`, {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
  }
}

export class HttpPaymentClient implements Pick<IPaymentService, 'charge' | 'getLatestPaymentForOrder'> {
  constructor(private readonly baseUrl: string) {}

  async charge(req: ChargeRequest): Promise<PaymentRecord> {
    const data = await internalFetch<{ payment: PaymentRecord }>(
      `${this.baseUrl}/api/payments/internal/charge`,
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
    );
    return data.payment;
  }

  async getLatestPaymentForOrder(orderId: string): Promise<PaymentRecord | null> {
    const data = await internalFetch<{ payment: PaymentRecord | null }>(
      `${this.baseUrl}/api/payments/internal/orders/${encodeURIComponent(orderId)}/latest`,
    );
    return data.payment;
  }
}

export class HttpNotificationClient implements Pick<INotificationService, 'sendOrderEmail'> {
  constructor(private readonly baseUrl: string) {}

  async sendOrderEmail(input: SendOrderEmailInput): Promise<NotificationEmailRecord> {
    const data = await internalFetch<{ email: NotificationEmailRecord }>(
      `${this.baseUrl}/api/notifications/internal/send`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
    return data.email;
  }
}

export class HttpOrderClient implements Pick<IOrderService, 'listAllOrders'> {
  readonly router = Router();
  constructor(private readonly baseUrl: string) {}

  async listAllOrders(): Promise<OrderRecord[]> {
    const data = await internalFetch<{ orders: OrderRecord[] }>(
      `${this.baseUrl}/api/orders/internal/all`,
    );
    return data.orders;
  }
}
