import { Router } from 'express';
import { SqliteStore } from '../db';
import { PaymentOutcomeMode, PaymentProvider, PaymentRecord } from '../types';
import { IAuthService } from './authService';

export interface ChargeRequest {
  orderId: string;
  amount: number;
  provider: PaymentProvider;
  outcomeMode: PaymentOutcomeMode;
  accountHint?: string;
}

export interface IPaymentService {
  router: Router;
  charge(req: ChargeRequest): Promise<PaymentRecord> | PaymentRecord;
  getLatestPaymentForOrder(orderId: string): Promise<PaymentRecord | null> | PaymentRecord | null;
  listPaymentsForOrder(orderId: string): PaymentRecord[];
}

export class PaymentService implements IPaymentService {
  readonly router: Router;

  constructor(
    _db: SqliteStore,
    _auth: Pick<IAuthService, 'requireAuth' | 'requireAdmin'>,
  ) {
    this.router = Router();
    this.router.use((_req, res) => {
      res.status(501).json({ error: 'Payment component is not implemented yet.' });
    });
  }

  charge(req: ChargeRequest): PaymentRecord {
    return {
      id: 'stub',
      orderId: req.orderId,
      provider: req.provider,
      reference: 'stub',
      amount: req.amount,
      currency: 'ETB',
      status: 'DECLINED',
      failureReason: 'Payment component is not implemented yet.',
      maskedAccount: '****',
      createdAt: new Date().toISOString(),
    };
  }

  getLatestPaymentForOrder(_orderId: string): PaymentRecord | null {
    return null;
  }

  listPaymentsForOrder(_orderId: string): PaymentRecord[] {
    return [];
  }
}
