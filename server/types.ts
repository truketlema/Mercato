import { ProductCategory } from './catalogueMeta';

export type UserRole = 'customer' | 'admin';

export interface UserRecord {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  createdAt: string;
}

export interface ProductRecord {
  id: string;
  sku: string;
  nameEn: string;
  nameAm: string;
  name: string;
  brandEn: string;
  brandAm: string;
  brand: string;
  category: ProductCategory;
  price: number;
  compareAtPrice: number | null;
  stock: number;
  rating: number;
  reviewCount: number;
  artworkKey: string;
  summaryEn: string;
  summaryAm: string;
  summary: string;
  descriptionEn: string;
  descriptionAm: string;
  description: string;
  specsEn: Record<string, string>;
  specsAm: Record<string, string>;
  specs: Record<string, string>;
  featured: boolean;
  deliveryDays: number;
  isActive: boolean;
  createdAt: string;
}

export interface CartItemView {
  productId: string;
  quantity: number;
  product: ProductRecord;
  lineTotal: number;
}

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'PROCESSING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'PAYMENT_FAILED'
  | 'CANCELLED';

export type PaymentProvider =
  | 'sandbox_card'
  | 'chapa_sandbox'
  | 'cbe_sandbox'
  | 'stripe_test'
  | 'telebirr_sandbox';

export type PaymentOutcomeMode = 'approve' | 'decline' | 'timeout';

export type PaymentStatus = 'SUCCEEDED' | 'DECLINED' | 'TIMEOUT';

export interface PaymentRecord {
  id: string;
  orderId: string;
  provider: PaymentProvider;
  reference: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  failureReason: string | null;
  maskedAccount: string;
  createdAt: string;
}

export interface OrderItemRecord {
  id: string;
  orderId: string;
  productId: string;
  sku: string;
  productName: string;
  productNameAm: string;
  category: string;
  artworkKey: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  shippingAddress: string;
  shippingCity: string;
  shippingPhone: string;
  locale: 'en' | 'am';
  status: OrderStatus;
  subtotal: number;
  shippingFee: number;
  tax: number;
  total: number;
  paymentProvider: PaymentProvider;
  latestPayment: PaymentRecord | null;
  items: OrderItemRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface NotificationEmailRecord {
  id: string;
  messageId: string;
  orderId: string | null;
  orderNumber: string | null;
  recipientEmail: string;
  recipientName: string;
  senderEmail: string;
  subject: string;
  eventType:
    | 'ORDER_CONFIRMED'
    | 'PAYMENT_FAILED'
    | 'ORDER_PROCESSING'
    | 'ORDER_SHIPPED'
    | 'ORDER_DELIVERED'
    | 'ORDER_CANCELLED';
  bodyText: string;
  isRead: boolean;
  createdAt: string;
}

export interface SalesReportFilter {
  startDate?: string;
  endDate?: string;
  status?: string;
  category?: string;
  search?: string;
}

export interface SalesReportData {
  generatedAt: string;
  filters: SalesReportFilter;
  summary: {
    totalRevenue: number;
    grossOrderValue: number;
    totalOrders: number;
    paidOrders: number;
    failedOrders: number;
    cancelledOrders: number;
    averageOrderValue: number;
    paymentSuccessRate: number;
    totalUnitsSold: number;
  };
  revenueByCategory: Array<{ category: string; revenue: number; units: number }>;
  ordersByStatus: Array<{ status: string; count: number; total: number }>;
  dailySales: Array<{ date: string; revenue: number; orders: number }>;
  topProducts: Array<{ productName: string; sku: string; category: string; units: number; revenue: number }>;
  orders: OrderRecord[];
}
