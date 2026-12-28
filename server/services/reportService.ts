import { Router } from 'express';
import { SalesReportData, SalesReportFilter } from '../types';
import { IAuthService } from './authService';
import { IOrderService } from './orderService';

export interface IReportService {
  router: Router;
  buildReport(filters: SalesReportFilter): Promise<SalesReportData>;
}

export class ReportService implements IReportService {
  readonly router: Router;

  constructor(
    _auth: Pick<IAuthService, 'requireAuth' | 'requireAdmin'>,
    _orders: Pick<IOrderService, 'listAllOrders'>,
  ) {
    this.router = Router();
    this.router.use((_req, res) => {
      res.status(501).json({ error: 'Report component is not implemented yet.' });
    });
  }

  async buildReport(_filters: SalesReportFilter): Promise<SalesReportData> {
    return {
      generatedAt: new Date().toISOString(),
      filters: {},
      summary: {
        totalRevenue: 0,
        grossOrderValue: 0,
        totalOrders: 0,
        paidOrders: 0,
        failedOrders: 0,
        cancelledOrders: 0,
        averageOrderValue: 0,
        paymentSuccessRate: 0,
        totalUnitsSold: 0,
      },
      revenueByCategory: [],
      ordersByStatus: [],
      dailySales: [],
      topProducts: [],
      orders: [],
    };
  }
}
