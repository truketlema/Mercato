export function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Mercato Component-Based E-Commerce API',
      version: '1.2.0',
      description:
        'OpenAPI 3.1 interface contract documenting all public and private service-to-service endpoints across Mercato components for SWEG5107 P2: Auth, Catalogue, Order, Payment Adapter (sandbox ETB), Notification (authenticated per-user inbox), and Report services (ETB PDF/Excel). Services communicate via direct synchronous HTTP calls; /internal/* routes require x-internal-service-key and are blocked externally by Nginx.',
    },
    servers: [{ url: '/api', description: 'Nginx Gateway / Composition Root' }],
    tags: [
      { name: 'System', description: 'Gateway health check and OpenAPI contract discovery' },
      { name: 'Auth Service', description: 'JWT login, registration, first-run admin setup, RBAC roles (customer, admin)' },
      { name: 'Catalogue Service', description: 'Product listing, categories, search, filtering, atomic stock reservation, admin CRUD (ETB prices)' },
      { name: 'Order Service', description: 'Server-side cart, checkout orchestration, order lifecycle (ETB totals)' },
      { name: 'Payment Service', description: 'Sandbox payment adapter in ETB (approve, decline, timeout)' },
      { name: 'Notification Service', description: 'Authenticated per-user order-status emails (in-app inbox)' },
      { name: 'Report Service', description: 'Filtered ETB sales analytics with PDF and Excel (.xlsx) export' },
      { name: 'Internal (Private)', description: 'Container-to-container HTTP endpoints protected by x-internal-service-key (blocked by Nginx)' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
        internalServiceKey: {
          type: 'apiKey',
          in: 'header',
          name: 'x-internal-service-key',
          description: 'Shared secret for private container-to-container HTTP calls (blocked externally by Nginx)',
        },
      },
      schemas: {
        Product: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            sku: { type: 'string' },
            name: { type: 'string' },
            nameEn: { type: 'string' },
            nameAm: { type: 'string' },
            brand: { type: 'string' },
            brandEn: { type: 'string' },
            brandAm: { type: 'string' },
            category: { type: 'string', enum: ['Coffee', 'Food', 'Clothing', 'Household', 'Electronics', 'Beauty'] },
            price: { type: 'number', description: 'Price in Ethiopian Birr (ETB)' },
            stock: { type: 'integer' },
            rating: { type: 'number' },
            isActive: { type: 'boolean' },
          },
        },
        Order: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            orderNumber: { type: 'string', description: 'Globally unique identifier (e.g. MRC-2026-A1B2C3D4)' },
            status: {
              type: 'string',
              enum: ['PENDING_PAYMENT', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'PAYMENT_FAILED', 'CANCELLED'],
            },
            subtotal: { type: 'number', description: 'ETB' },
            shippingFee: { type: 'number', description: 'ETB (Free >= ETB 15,000; standard ETB 350)' },
            tax: { type: 'number', description: 'ETB (15% VAT)' },
            total: { type: 'number', description: 'ETB' },
            paymentProvider: { type: 'string' },
          },
        },
        PaymentRecord: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            reference: { type: 'string' },
            provider: { type: 'string', enum: ['sandbox_card', 'chapa_sandbox', 'cbe_sandbox', 'telebirr_sandbox', 'stripe_test'] },
            currency: { type: 'string', const: 'ETB' },
            status: { type: 'string', enum: ['SUCCEEDED', 'DECLINED', 'TIMEOUT'] },
            amount: { type: 'number', description: 'ETB' },
            failureReason: { type: ['string', 'null'] },
          },
        },
        NotificationEmail: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            orderNumber: { type: ['string', 'null'] },
            recipientEmail: { type: 'string' },
            subject: { type: 'string' },
            eventType: { type: 'string' },
            isRead: { type: 'boolean' },
          },
        },
        StockReservationItem: {
          type: 'object',
          required: ['productId', 'quantity'],
          properties: {
            productId: { type: 'string' },
            quantity: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    paths: {
      '/health': {
        get: {
          tags: ['System'],
          summary: 'Check gateway/server health and active components',
          responses: { '200': { description: 'Service is healthy' } },
        },
      },
      '/openapi.json': {
        get: {
          tags: ['System'],
          summary: 'Fetch the live OpenAPI 3.1 contract specification',
          responses: { '200': { description: 'OpenAPI JSON document' } },
        },
      },
      '/auth/bootstrap-status': {
        get: {
          tags: ['Auth Service'],
          summary: 'Check whether an admin account exists and whether first-run setup is available',
          responses: { '200': { description: 'Bootstrap status flags' } },
        },
      },
      '/auth/setup-admin': {
        post: {
          tags: ['Auth Service'],
          summary: 'Create the initial admin account (one-time claim or passcode-gated via ADMIN_PASSCODE)',
          responses: {
            '201': { description: 'Admin created and JWT issued' },
            '400': { description: 'Invalid input' },
            '403': { description: 'Invalid passcode or admin already claimed' },
            '409': { description: 'Email already exists' },
          },
        },
      },
      '/auth/register': {
        post: {
          tags: ['Auth Service'],
          summary: 'Register a customer account',
          responses: {
            '201': { description: 'Customer created and JWT issued' },
            '400': { description: 'Invalid input' },
            '409': { description: 'Email exists' },
          },
        },
      },
      '/auth/login': {
        post: {
          tags: ['Auth Service'],
          summary: 'Authenticate customer or admin and issue HS256 JWT',
          responses: {
            '200': { description: 'JWT returned with user profile' },
            '401': { description: 'Invalid credentials' },
          },
        },
      },
      '/auth/me': {
        get: {
          tags: ['Auth Service'],
          summary: 'Verify Bearer token and return current user profile',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'Authenticated user profile' },
            '401': { description: 'Unauthorized' },
            '503': { description: 'Auth service unavailable' },
          },
        },
      },
      '/catalogue/categories': {
        get: {
          tags: ['Catalogue Service'],
          summary: 'List active product categories with counts',
          responses: { '200': { description: 'Category counts' } },
        },
      },
      '/catalogue/products': {
        get: {
          tags: ['Catalogue Service'],
          summary: 'Search and filter products (ETB prices); includeInactive=true requires admin role',
          parameters: [
            { name: 'search', in: 'query', schema: { type: 'string' } },
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'inStock', in: 'query', schema: { type: 'boolean' } },
            { name: 'maxPrice', in: 'query', schema: { type: 'number' } },
            { name: 'sort', in: 'query', schema: { type: 'string', enum: ['featured', 'price_asc', 'price_desc', 'rating', 'newest'] } },
            { name: 'includeInactive', in: 'query', schema: { type: 'boolean' }, description: 'Admin only (401/403 otherwise)' },
          ],
          responses: {
            '200': { description: 'Filtered list of products' },
            '401': { description: 'Authentication required when includeInactive=true' },
            '403': { description: 'Admin role required when includeInactive=true' },
          },
        },
        post: {
          tags: ['Catalogue Service'],
          summary: 'Create a new product (Admin only)',
          security: [{ bearerAuth: [] }],
          responses: {
            '201': { description: 'Product created' },
            '400': { description: 'Invalid product fields' },
            '403': { description: 'Admin role required' },
            '409': { description: 'Duplicate SKU' },
          },
        },
      },
      '/catalogue/products/{id}': {
        get: {
          tags: ['Catalogue Service'],
          summary: 'Get full product details and specifications',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Product details' }, '404': { description: 'Not found' } },
        },
        patch: {
          tags: ['Catalogue Service'],
          summary: 'Update product price, stock, or metadata (Admin only)',
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Updated product' },
            '400': { description: 'Invalid fields' },
            '403': { description: 'Admin role required' },
            '404': { description: 'Not found' },
          },
        },
        delete: {
          tags: ['Catalogue Service'],
          summary: 'Archive product from active catalogue (Admin only)',
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Archived' },
            '403': { description: 'Admin role required' },
            '404': { description: 'Not found' },
          },
        },
      },
      '/catalogue/internal/stock/check': {
        post: {
          tags: ['Internal (Private)'],
          summary: 'Atomically validate and reserve (decrement) stock inside a SQLite transaction',
          security: [{ internalServiceKey: [] }],
          responses: {
            '200': { description: 'Reservation result ({ ok, error? })' },
            '403': { description: 'Missing or invalid internal key / blocked by Nginx' },
          },
        },
      },
      '/catalogue/internal/stock/decrement': {
        post: {
          tags: ['Internal (Private)'],
          summary: 'Atomically decrement stock for order items',
          security: [{ internalServiceKey: [] }],
          responses: {
            '200': { description: 'Stock decremented' },
            '403': { description: 'Missing or invalid internal key / blocked by Nginx' },
            '409': { description: 'Insufficient stock' },
          },
        },
      },
      '/catalogue/internal/stock/restore': {
        post: {
          tags: ['Internal (Private)'],
          summary: 'Restore reserved stock on payment failure, service error, or order cancellation',
          security: [{ internalServiceKey: [] }],
          responses: {
            '200': { description: 'Stock restored' },
            '403': { description: 'Missing or invalid internal key / blocked by Nginx' },
          },
        },
      },
      '/orders/cart': {
        get: {
          tags: ['Order Service'],
          summary: 'Fetch authenticated customer cart with server-computed ETB totals',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'Cart contents and ETB totals' },
            '401': { description: 'Unauthorized' },
            '503': { description: 'Catalogue service unavailable' },
          },
        },
      },
      '/orders/cart/items': {
        post: {
          tags: ['Order Service'],
          summary: 'Add an item to the authenticated customer cart',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'Updated cart and ETB totals' },
            '400': { description: 'Invalid quantity' },
            '404': { description: 'Product not found' },
            '409': { description: 'Insufficient stock' },
            '503': { description: 'Downstream service unavailable' },
          },
        },
      },
      '/orders/cart/items/{productId}': {
        patch: {
          tags: ['Order Service'],
          summary: 'Set quantity for a cart item (0 removes item)',
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'productId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Updated cart and ETB totals' },
            '400': { description: 'Invalid quantity' },
            '404': { description: 'Product not found' },
            '409': { description: 'Insufficient stock' },
            '503': { description: 'Downstream service unavailable' },
          },
        },
      },
      '/orders/cart/sync': {
        post: {
          tags: ['Order Service'],
          summary: 'Merge guest cart items into the signed-in customer cart',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'Merged cart and ETB totals' },
            '401': { description: 'Unauthorized' },
            '503': { description: 'Downstream service unavailable' },
          },
        },
      },
      '/orders/checkout': {
        post: {
          tags: ['Order Service'],
          summary: 'Orchestrate checkout via direct synchronous calls (Catalogue -> Order -> Payment -> Notification). Order still succeeds if email fails after payment.',
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['shippingAddress', 'shippingCity', 'shippingPhone'],
                  properties: {
                    shippingAddress: { type: 'string' },
                    shippingCity: { type: 'string', enum: ['Addis Ababa', 'Adama', 'Hawassa', 'Bahir Dar', 'Dire Dawa', 'Mekelle'] },
                    shippingPhone: { type: 'string', pattern: '^(?:09\\d{8}|\\+2519\\d{8}|2519\\d{8})$' },
                    paymentProvider: { type: 'string', enum: ['sandbox_card', 'chapa_sandbox', 'cbe_sandbox', 'telebirr_sandbox', 'stripe_test'] },
                    locale: { type: 'string', enum: ['am', 'en'], default: 'am' },
                    outcomeMode: { type: 'string', enum: ['approve', 'decline', 'timeout'] },
                  },
                },
              },
            },
          },
          responses: {
            '201': { description: 'Order paid in ETB (includes emailWarning if notification service was down)' },
            '400': { description: 'Invalid shipping details or empty cart' },
            '402': { description: 'Payment declined or timed out; reserved stock released' },
            '409': { description: 'Insufficient inventory' },
            '503': { description: 'Catalogue or payment service unavailable (reserved stock released if needed)' },
          },
        },
      },
      '/orders/{id}/retry-payment': {
        post: {
          tags: ['Order Service'],
          summary: 'Retry sandbox ETB payment for a PAYMENT_FAILED order with atomic stock reservation',
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Retry succeeded (includes emailWarning if notification service failed)' },
            '402': { description: 'Retry declined; reserved stock released' },
            '403': { description: 'Access denied' },
            '404': { description: 'Order not found' },
            '409': { description: 'Order not retryable or insufficient stock' },
            '503': { description: 'Catalogue or payment service unavailable' },
          },
        },
      },
      '/orders/mine': {
        get: {
          tags: ['Order Service'],
          summary: 'List orders belonging to the signed-in customer',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'Customer orders' },
            '401': { description: 'Unauthorized' },
          },
        },
      },
      '/orders': {
        get: {
          tags: ['Order Service'],
          summary: 'List all orders (Admin only)',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'All orders' },
            '403': { description: 'Admin role required' },
          },
        },
      },
      '/orders/{id}': {
        get: {
          tags: ['Order Service'],
          summary: 'Fetch a single order by ID (owner or admin)',
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Order details' },
            '403': { description: 'Access denied' },
            '404': { description: 'Order not found' },
          },
        },
      },
      '/orders/{id}/status': {
        patch: {
          tags: ['Order Service'],
          summary: 'Transition order status, restore stock on cancel, and send best-effort notification email (Admin only)',
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Order status updated (includes emailWarning if notification service failed)' },
            '400': { description: 'Invalid status transition' },
            '403': { description: 'Admin role required' },
            '404': { description: 'Order not found' },
            '503': { description: 'Catalogue service unavailable during stock restore' },
          },
        },
      },
      '/orders/internal/all': {
        get: {
          tags: ['Internal (Private)'],
          summary: 'Return all orders for the Report Service container',
          security: [{ internalServiceKey: [] }],
          responses: {
            '200': { description: 'All hydrated orders' },
            '403': { description: 'Missing or invalid internal key / blocked by Nginx' },
          },
        },
      },
      '/payments/providers': {
        get: {
          tags: ['Payment Service'],
          summary: 'List configured sandbox ETB payment adapter providers',
          responses: { '200': { description: 'Supported mock providers in ETB' } },
        },
      },
      '/payments/ledger': {
        get: {
          tags: ['Payment Service'],
          summary: 'List sandbox ETB transaction ledger (Admin only)',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'Payment records' },
            '403': { description: 'Admin role required' },
          },
        },
      },
      '/payments/internal/charge': {
        post: {
          tags: ['Internal (Private)'],
          summary: 'Execute a sandbox ETB payment charge for an order',
          security: [{ internalServiceKey: [] }],
          responses: {
            '201': { description: 'Payment record created (SUCCEEDED, DECLINED, or TIMEOUT)' },
            '400': { description: 'Invalid charge payload' },
            '403': { description: 'Missing or invalid internal key / blocked by Nginx' },
          },
        },
      },
      '/payments/internal/orders/{orderId}/latest': {
        get: {
          tags: ['Internal (Private)'],
          summary: 'Fetch the most recent payment record for an order',
          security: [{ internalServiceKey: [] }],
          parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Latest payment record or null' },
            '403': { description: 'Missing or invalid internal key / blocked by Nginx' },
          },
        },
      },
      '/notifications/messages': {
        get: {
          tags: ['Notification Service'],
          summary: 'List emails sent strictly to the signed-in user (applies to admins too)',
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: 'eventType', in: 'query', schema: { type: 'string' } },
            { name: 'search', in: 'query', schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'Caller-scoped order emails' },
            '401': { description: 'Authentication required' },
            '503': { description: 'Auth service unavailable' },
          },
        },
      },
      '/notifications/messages/{id}/read': {
        patch: {
          tags: ['Notification Service'],
          summary: 'Mark one of the signed-in user’s own emails as read',
          security: [{ bearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Marked as read' },
            '401': { description: 'Authentication required' },
            '403': { description: 'Email belongs to another user' },
            '404': { description: 'Email not found' },
          },
        },
      },
      '/notifications/messages/mark-all-read': {
        post: {
          tags: ['Notification Service'],
          summary: 'Mark all emails belonging to the signed-in user as read',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'Marked as read' },
            '401': { description: 'Authentication required' },
          },
        },
      },
      '/notifications/internal/send': {
        post: {
          tags: ['Internal (Private)'],
          summary: 'Persist an order-status email notification sent via direct HTTP call',
          security: [{ internalServiceKey: [] }],
          responses: {
            '201': { description: 'Email notification stored' },
            '400': { description: 'Missing required fields' },
            '403': { description: 'Missing or invalid internal key / blocked by Nginx' },
          },
        },
      },
      '/reports/sales': {
        get: {
          tags: ['Report Service'],
          summary: 'Generate filtered ETB sales analytics JSON (Admin only)',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'Aggregated ETB sales report dataset' },
            '403': { description: 'Admin role required' },
            '503': { description: 'Order service unavailable' },
          },
        },
      },
      '/reports/export/pdf': {
        get: {
          tags: ['Report Service'],
          summary: 'Download filtered ETB sales report as PDF (PDFKit, Admin only)',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'application/pdf binary stream' },
            '403': { description: 'Admin role required' },
            '503': { description: 'Order service unavailable' },
          },
        },
      },
      '/reports/export/xlsx': {
        get: {
          tags: ['Report Service'],
          summary: 'Download filtered ETB sales report as Excel workbook (ExcelJS, Admin only)',
          security: [{ bearerAuth: [] }],
          responses: {
            '200': { description: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet binary stream' },
            '403': { description: 'Admin role required' },
            '503': { description: 'Order service unavailable' },
          },
        },
      },
    },
  };
}
