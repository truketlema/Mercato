import fs from 'fs';
import path from 'path';
import initSqlJs, { Database, SqlJsStatic, SqlValue } from 'sql.js';
import {
  CURRENCY_CODE,
  FREE_SHIPPING_THRESHOLD_ETB,
  STANDARD_SHIPPING_FEE_ETB,
  TAX_RATE,
  formatBirr,
  roundCurrency,
} from './currency';
import { CATALOGUE_EDITION } from './catalogueMeta';
import { ETHIOPIAN_CATALOGUE_SEED, SeedProduct } from './seedCatalogue';

export { roundCurrency } from './currency';

function sleepSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // brief synchronous backoff for cross-container lock contention
  }
}

export class SqliteStore {
  private SQL!: SqlJsStatic;
  private db!: Database;
  private readonly dbPath: string;
  private readonly lockPath: string;
  private lastMtimeMs = 0;
  private lastSize = 0;
  private ready = false;

  constructor(customDbPath?: string) {
    this.dbPath = path.resolve(
      customDbPath || process.env.SQLITE_PATH || path.join(process.cwd(), 'data', 'mercato.sqlite'),
    );
    this.lockPath = `${this.dbPath}.lock`;
  }

  getPath(): string {
    return this.dbPath;
  }

  async init(): Promise<void> {
    if (this.ready) return;
    const dataDir = path.dirname(this.dbPath);
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    const wasmPath = path.resolve(process.cwd(), 'node_modules/sql.js/dist/sql-wasm.wasm');
    this.SQL = await initSqlJs({
      locateFile: () => wasmPath,
    });

    this.withFileLock(() => {
      if (fs.existsSync(this.dbPath)) {
        const fileBuffer = fs.readFileSync(this.dbPath);
        this.db = new this.SQL.Database(fileBuffer);
      } else {
        this.db = new this.SQL.Database();
      }

      this.db.run('PRAGMA foreign_keys = ON;');
      this.createSchema();
      this.seedOrMigrateToETB();
      this.persistUnlocked();
    });

    this.ready = true;
  }

  /**
   * Acquires an advisory lockfile so multiple containers sharing a SQLite volume
   * serialize their writes instead of colliding or throwing "database is locked".
   * Note: suitable for low-concurrency academic demos; production microservices
   * should use a networked RDBMS (e.g. PostgreSQL) or database-per-service.
   */
  private withFileLock<T>(fn: () => T): T {
    const maxWaitMs = 5000;
    const staleMs = 10000;
    const start = Date.now();
    let fd: number | null = null;

    while (fd === null) {
      try {
        fd = fs.openSync(this.lockPath, 'wx');
      } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (code !== 'EEXIST') throw err;
        try {
          const stat = fs.statSync(this.lockPath);
          if (Date.now() - stat.mtimeMs > staleMs) {
            fs.unlinkSync(this.lockPath);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() - start > maxWaitMs) {
          throw new Error('SQLite store lock timeout across containers. Please retry.');
        }
        sleepSync(25);
      }
    }

    try {
      return fn();
    } finally {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(this.lockPath);
      } catch {
        // ignore
      }
    }
  }

  private reloadIfChangedUnlocked(): void {
    if (!fs.existsSync(this.dbPath)) return;
    try {
      const stat = fs.statSync(this.dbPath);
      if (stat.mtimeMs !== this.lastMtimeMs || stat.size !== this.lastSize) {
        const buf = fs.readFileSync(this.dbPath);
        if (this.db) {
          this.db.close();
        }
        this.db = new this.SQL.Database(buf);
        this.db.run('PRAGMA foreign_keys = ON;');
        this.lastMtimeMs = stat.mtimeMs;
        this.lastSize = stat.size;
      }
    } catch {
      // keep active handle if transient stat race occurs
    }
  }

  private persistUnlocked(): void {
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
    try {
      const stat = fs.statSync(this.dbPath);
      this.lastMtimeMs = stat.mtimeMs;
      this.lastSize = stat.size;
    } catch {
      // ignore
    }
  }

  run(sql: string, params: SqlValue[] = []): void {
    this.withFileLock(() => {
      this.reloadIfChangedUnlocked();
      const stmt = this.db.prepare(sql);
      try {
        stmt.bind(params);
        stmt.step();
      } finally {
        stmt.free();
      }
      this.persistUnlocked();
    });
  }

  runBatch(statements: Array<{ sql: string; params?: SqlValue[] }>): void {
    if (statements.length === 0) return;
    this.withFileLock(() => {
      this.reloadIfChangedUnlocked();
      this.db.run('BEGIN TRANSACTION;');
      try {
        for (const item of statements) {
          const stmt = this.db.prepare(item.sql);
          try {
            stmt.bind(item.params ?? []);
            stmt.step();
          } finally {
            stmt.free();
          }
        }
        this.db.run('COMMIT;');
      } catch (err) {
        try {
          this.db.run('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
      this.persistUnlocked();
    });
  }

  /**
   * Executes a synchronous callback inside the cross-container advisory lock
   * and an explicit SQLite transaction, exposing `exec` (returns rows modified)
   * and `queryOne` so conditional updates like stock reservation are atomic.
   */
  runTransaction<T>(
    fn: (tx: {
      exec: (sql: string, params?: SqlValue[]) => number;
      queryOne: <R = Record<string, unknown>>(sql: string, params?: SqlValue[]) => R | null;
    }) => { commit: boolean; result: T },
  ): T {
    return this.withFileLock(() => {
      this.reloadIfChangedUnlocked();
      this.db.run('BEGIN TRANSACTION;');
      try {
        const outcome = fn({
          exec: (sql: string, params: SqlValue[] = []): number => {
            const stmt = this.db.prepare(sql);
            try {
              stmt.bind(params);
              stmt.step();
            } finally {
              stmt.free();
            }
            return this.db.getRowsModified();
          },
          queryOne: <R = Record<string, unknown>>(sql: string, params: SqlValue[] = []): R | null => {
            const stmt = this.db.prepare(sql);
            try {
              stmt.bind(params);
              return stmt.step() ? (stmt.getAsObject() as R) : null;
            } finally {
              stmt.free();
            }
          },
        });
        if (outcome.commit) {
          this.db.run('COMMIT;');
          this.persistUnlocked();
        } else {
          this.db.run('ROLLBACK;');
        }
        return outcome.result;
      } catch (err) {
        try {
          this.db.run('ROLLBACK;');
        } catch {
          // ignore
        }
        throw err;
      }
    });
  }

  all<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): T[] {
    this.reloadIfChangedUnlocked();
    const stmt = this.db.prepare(sql);
    const rows: T[] = [];
    try {
      stmt.bind(params);
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
    } finally {
      stmt.free();
    }
    return rows;
  }

  get<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): T | null {
    const rows = this.all<T>(sql, params);
    return rows.length > 0 ? rows[0] : null;
  }

  private execNoLock(sql: string, params: SqlValue[] = []): void {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      stmt.step();
    } finally {
      stmt.free();
    }
  }

  private createSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        full_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        sku TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        name_am TEXT NOT NULL DEFAULT '',
        brand TEXT NOT NULL,
        brand_am TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL,
        price REAL NOT NULL,
        compare_at_price REAL,
        stock INTEGER NOT NULL DEFAULT 0,
        rating REAL NOT NULL DEFAULT 4.5,
        review_count INTEGER NOT NULL DEFAULT 0,
        artwork_key TEXT NOT NULL,
        summary TEXT NOT NULL,
        summary_am TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL,
        description_am TEXT NOT NULL DEFAULT '',
        specs_json TEXT NOT NULL,
        specs_am_json TEXT NOT NULL DEFAULT '{}',
        featured INTEGER NOT NULL DEFAULT 0,
        delivery_days INTEGER NOT NULL DEFAULT 2,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cart_items (
        user_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, product_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        order_number TEXT UNIQUE NOT NULL,
        user_id TEXT NOT NULL,
        customer_name TEXT NOT NULL,
        customer_email TEXT NOT NULL,
        shipping_address TEXT NOT NULL,
        shipping_city TEXT NOT NULL,
        shipping_phone TEXT NOT NULL,
        locale TEXT NOT NULL DEFAULT 'am' CHECK (locale IN ('en', 'am')),
        status TEXT NOT NULL,
        subtotal REAL NOT NULL,
        shipping_fee REAL NOT NULL,
        tax REAL NOT NULL,
        total REAL NOT NULL,
        payment_provider TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS order_items (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        sku TEXT NOT NULL,
        product_name TEXT NOT NULL,
        product_name_am TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL,
        artwork_key TEXT NOT NULL,
        unit_price REAL NOT NULL,
        quantity INTEGER NOT NULL,
        line_total REAL NOT NULL,
        FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        reference TEXT UNIQUE NOT NULL,
        amount REAL NOT NULL,
        currency TEXT NOT NULL DEFAULT 'ETB',
        status TEXT NOT NULL,
        failure_reason TEXT,
        masked_account TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        message_id TEXT UNIQUE NOT NULL,
        order_id TEXT,
        order_number TEXT,
        recipient_email TEXT NOT NULL,
        recipient_name TEXT NOT NULL,
        sender_email TEXT NOT NULL,
        subject TEXT NOT NULL,
        event_type TEXT NOT NULL,
        body_text TEXT NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `);

    this.ensureColumn('products', 'name_am', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('products', 'brand_am', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('products', 'summary_am', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('products', 'description_am', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('products', 'specs_am_json', "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn('orders', 'locale', "TEXT NOT NULL DEFAULT 'am'");
    this.ensureColumn('order_items', 'product_name_am', "TEXT NOT NULL DEFAULT ''");
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const result = this.db.exec(`PRAGMA table_info(${table})`)[0];
    const exists = result?.values.some((row) => row[1] === column) ?? false;
    if (!exists) {
      this.db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  private upsertSeedProducts(products: SeedProduct[], createdAt: string): void {
    for (const product of products) {
      this.execNoLock(
          `INSERT INTO products (
            id, sku, name, name_am, brand, brand_am, category, price, compare_at_price, stock,
            rating, review_count, artwork_key, summary, summary_am, description, description_am,
            specs_json, specs_am_json, featured, delivery_days, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT(id) DO UPDATE SET
            sku = excluded.sku,
            name = excluded.name,
            name_am = excluded.name_am,
            brand = excluded.brand,
            brand_am = excluded.brand_am,
            category = excluded.category,
            price = excluded.price,
            compare_at_price = excluded.compare_at_price,
            stock = excluded.stock,
            rating = excluded.rating,
            review_count = excluded.review_count,
            artwork_key = excluded.artwork_key,
            summary = excluded.summary,
            summary_am = excluded.summary_am,
            description = excluded.description,
            description_am = excluded.description_am,
            specs_json = excluded.specs_json,
            specs_am_json = excluded.specs_am_json,
            featured = excluded.featured,
            delivery_days = excluded.delivery_days,
            is_active = 1`,
          [
            product.id,
            product.sku,
            product.name,
            product.nameAm,
            product.brand,
            product.brandAm,
            product.category,
            product.price,
            product.compareAtPrice,
            product.stock,
            product.rating,
            product.reviewCount,
            product.artworkKey,
            product.summary,
            product.summaryAm,
            product.description,
            product.descriptionAm,
            JSON.stringify(product.specs),
            JSON.stringify(product.specsAm),
            product.featured,
            product.deliveryDays,
            createdAt,
          ],
      );
    }
  }

  private querySingleValueUnlocked<T>(sql: string): T | null {
    const stmt = this.db.prepare(sql);
    try {
      if (stmt.step()) {
        const obj = stmt.getAsObject();
        const firstVal = Object.values(obj)[0];
        return (firstVal as T) ?? null;
      }
      return null;
    } finally {
      stmt.free();
    }
  }

  private queryUnlocked<T>(sql: string, params: SqlValue[] = []): T | null {
    const rows = this.queryAllUnlocked<T>(sql, params);
    return rows[0] ?? null;
  }

  private queryAllUnlocked<T>(sql: string, params: SqlValue[] = []): T[] {
    const stmt = this.db.prepare(sql);
    const rows: T[] = [];
    try {
      stmt.bind(params);
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
    } finally {
      stmt.free();
    }
    return rows;
  }

  private seedOrMigrateToETB(): void {
    const currencyCfg = this.querySingleValueUnlocked<string>(
      "SELECT value FROM app_config WHERE key = 'currency'",
    );
    const catalogueCfg = this.querySingleValueUnlocked<string>(
      "SELECT value FROM app_config WHERE key = 'catalogue_edition'",
    );
    const productCount = this.querySingleValueUnlocked<number>('SELECT COUNT(*) FROM products') ?? 0;
    const products = ETHIOPIAN_CATALOGUE_SEED;

    if (currencyCfg === CURRENCY_CODE && productCount > 0 && catalogueCfg === CATALOGUE_EDITION) {
      return;
    }

    if (currencyCfg === CURRENCY_CODE && productCount > 0) {
      this.upsertSeedProducts(products, new Date().toISOString());
      this.db.run(
        `UPDATE order_items
         SET product_name = (SELECT name FROM products WHERE products.id = order_items.product_id),
             product_name_am = (SELECT name_am FROM products WHERE products.id = order_items.product_id)
         WHERE order_id LIKE 'ord-seed-%'`,
      );
      this.db.run("UPDATE orders SET locale = 'am' WHERE id LIKE 'ord-seed-%'");
      this.refreshSeedDemoLocalization();
      this.execNoLock(
        "INSERT OR REPLACE INTO app_config (key, value) VALUES ('catalogue_edition', ?)",
        [CATALOGUE_EDITION],
      );
      return;
    }

    // Re-seed catalogue, orders, payments, notifications with realistic ETB prices
    // while strictly preserving all existing user accounts in the users table.
    if (productCount > 0) {
      this.db.run('DELETE FROM notifications;');
      this.db.run('DELETE FROM payments;');
      this.db.run('DELETE FROM order_items;');
      this.db.run('DELETE FROM orders;');
      this.db.run('DELETE FROM cart_items;');
      this.db.run('DELETE FROM products;');
    }

    const now = new Date('2026-12-20T09:00:00Z');
    this.upsertSeedProducts(products, now.toISOString());

    const sampleOrders = [
      {
        id: 'ord-seed-1',
        orderNumber: 'MRC-2026-1001',
        userId: 'seed-user-1',
        name: 'Dawit Bekele',
        email: 'dawit.demo@mercato.local',
        address: 'Bole Sub-City, Street 14',
        city: 'Addis Ababa',
        phone: '+251-911-000101',
        status: 'DELIVERED',
        provider: 'chapa_sandbox',
        paymentStatus: 'SUCCEEDED',
        reason: null,
        daysAgo: 9,
        items: [{ productId: 'prod-1', qty: 1 }, { productId: 'prod-10', qty: 1 }],
      },
      {
        id: 'ord-seed-2',
        orderNumber: 'MRC-2026-1002',
        userId: 'seed-user-2',
        name: 'Selamawit Tadesse',
        email: 'selam.demo@mercato.local',
        address: 'Kirkos District, Ave 4',
        city: 'Addis Ababa',
        phone: '+251-911-000102',
        status: 'DELIVERED',
        provider: 'stripe_test',
        paymentStatus: 'SUCCEEDED',
        reason: null,
        daysAgo: 7,
        items: [{ productId: 'prod-3', qty: 1 }],
      },
      {
        id: 'ord-seed-3',
        orderNumber: 'MRC-2026-1003',
        userId: 'seed-user-3',
        name: 'Yonas Girma',
        email: 'yonas.demo@mercato.local',
        address: 'Yeka Sub-City, Block 8',
        city: 'Addis Ababa',
        phone: '+251-911-000103',
        status: 'SHIPPED',
        provider: 'cbe_sandbox',
        paymentStatus: 'SUCCEEDED',
        reason: null,
        daysAgo: 5,
        items: [{ productId: 'prod-4', qty: 1 }, { productId: 'prod-2', qty: 1 }],
      },
      {
        id: 'ord-seed-4',
        orderNumber: 'MRC-2026-1004',
        userId: 'seed-user-4',
        name: 'Hanna Alemu',
        email: 'hanna.demo@mercato.local',
        address: 'Arada Square, Bldg 12',
        city: 'Addis Ababa',
        phone: '+251-911-000104',
        status: 'PAYMENT_FAILED',
        provider: 'sandbox_card',
        paymentStatus: 'DECLINED',
        reason: 'በቂ ገንዘብ የለም (የሙከራ ውድቅ)',
        daysAgo: 4,
        items: [{ productId: 'prod-5', qty: 1 }],
      },
      {
        id: 'ord-seed-5',
        orderNumber: 'MRC-2026-1005',
        userId: 'seed-user-5',
        name: 'Mekdes Kebede',
        email: 'mekdes.demo@mercato.local',
        address: 'Kazanchis Business Rd',
        city: 'Addis Ababa',
        phone: '+251-911-000105',
        status: 'PROCESSING',
        provider: 'chapa_sandbox',
        paymentStatus: 'SUCCEEDED',
        reason: null,
        daysAgo: 3,
        items: [{ productId: 'prod-6', qty: 2 }, { productId: 'prod-8', qty: 1 }],
      },
      {
        id: 'ord-seed-6',
        orderNumber: 'MRC-2026-1006',
        userId: 'seed-user-6',
        name: 'Abebe Tesfaye',
        email: 'abebe.demo@mercato.local',
        address: 'Sarbet Road, Unit 7B',
        city: 'Addis Ababa',
        phone: '+251-911-000106',
        status: 'PAID',
        provider: 'stripe_test',
        paymentStatus: 'SUCCEEDED',
        reason: null,
        daysAgo: 2,
        items: [{ productId: 'prod-7', qty: 1 }, { productId: 'prod-9', qty: 1 }],
      },
      {
        id: 'ord-seed-7',
        orderNumber: 'MRC-2026-1007',
        userId: 'seed-user-7',
        name: 'Rahel Solomon',
        email: 'rahel.demo@mercato.local',
        address: 'CMC Residential Area',
        city: 'Addis Ababa',
        phone: '+251-911-000107',
        status: 'DELIVERED',
        provider: 'sandbox_card',
        paymentStatus: 'SUCCEEDED',
        reason: null,
        daysAgo: 1,
        items: [{ productId: 'prod-11', qty: 1 }, { productId: 'prod-12', qty: 1 }],
      },
    ];

    const productMap = new Map(products.map((p) => [p.id, { ...p, artwork_key: p.artworkKey }]));

    for (const o of sampleOrders) {
      const created = new Date(now.getTime() - o.daysAgo * 86400000).toISOString();
      let subtotal = 0;
      const lines = o.items.map((item, idx) => {
        const prod = productMap.get(item.productId)!;
        const lineTotal = roundCurrency(prod.price * item.qty);
        subtotal += lineTotal;
        return {
          id: `${o.id}-item-${idx + 1}`,
          product: prod,
          qty: item.qty,
          lineTotal,
        };
      });
      subtotal = roundCurrency(subtotal);
      const shippingFee = subtotal >= FREE_SHIPPING_THRESHOLD_ETB ? 0 : STANDARD_SHIPPING_FEE_ETB;
      const tax = roundCurrency(subtotal * TAX_RATE);
      const total = roundCurrency(subtotal + shippingFee + tax);

      this.execNoLock(
        `INSERT INTO orders (
          id, order_number, user_id, customer_name, customer_email,
          shipping_address, shipping_city, shipping_phone, locale, status,
          subtotal, shipping_fee, tax, total, payment_provider, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'am', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          o.id,
          o.orderNumber,
          o.userId,
          o.name,
          o.email,
          o.address,
          o.city,
          o.phone,
          o.status,
          subtotal,
          shippingFee,
          tax,
          total,
          o.provider,
          created,
          created,
        ],
      );

      for (const line of lines) {
        this.execNoLock(
          `INSERT INTO order_items (
            id, order_id, product_id, sku, product_name, product_name_am, category,
            artwork_key, unit_price, quantity, line_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            line.id,
            o.id,
            line.product.id,
            line.product.sku,
            line.product.name,
            line.product.nameAm,
            line.product.category,
            line.product.artwork_key,
            line.product.price,
            line.qty,
            line.lineTotal,
          ],
        );
      }

      const payId = `pay-${o.id}`;
      const payRef = `TXN-${o.orderNumber.replace('MRC-', '')}`;
      this.execNoLock(
        `INSERT INTO payments (
          id, order_id, provider, reference, amount, currency,
          status, failure_reason, masked_account, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          payId,
          o.id,
          o.provider,
          payRef,
          total,
          CURRENCY_CODE,
          o.paymentStatus,
          o.reason,
          o.provider === 'cbe_sandbox' ? 'CBE-***8921' : '•••• 4242',
          created,
        ],
      );

      const emailEvent = o.paymentStatus === 'SUCCEEDED' ? 'ORDER_CONFIRMED' : 'PAYMENT_FAILED';
      const { subject, bodyText } = this.seedEmailCopy({
        name: o.name,
        orderNumber: o.orderNumber,
        address: o.address,
        city: o.city,
        paymentStatus: o.paymentStatus,
        reason: o.reason,
        total,
        payRef,
        lines: lines.map((l) => ({
          qty: l.qty,
          nameAm: l.product.nameAm,
          lineTotal: l.lineTotal,
        })),
      });

      this.execNoLock(
        `INSERT INTO notifications (
          id, message_id, order_id, order_number, recipient_email,
          recipient_name, sender_email, subject, event_type, body_text, is_read, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'orders@mercato.local', ?, ?, ?, 0, ?)`,
        [
          `notif-${o.id}`,
          `<${o.orderNumber.toLowerCase()}@notifications.mercato.local>`,
          o.id,
          o.orderNumber,
          o.email,
          o.name,
          subject,
          emailEvent,
          bodyText,
          created,
        ],
      );
    }

    this.execNoLock(
      "INSERT OR REPLACE INTO app_config (key, value) VALUES ('currency', ?)",
      [CURRENCY_CODE],
    );
    this.execNoLock(
      "INSERT OR REPLACE INTO app_config (key, value) VALUES ('catalogue_edition', ?)",
      [CATALOGUE_EDITION],
    );
  }

  private seedEmailCopy(input: {
    name: string;
    orderNumber: string;
    address: string;
    city: string;
    paymentStatus: string;
    reason: string | null;
    total: number;
    payRef: string;
    lines: Array<{ qty: number; nameAm: string; lineTotal: number }>;
  }): { subject: string; bodyText: string } {
    const items = input.lines
      .map((line) => `- ${line.qty} × ${line.nameAm} (${formatBirr(line.lineTotal, 0)})`)
      .join('\n');
    if (input.paymentStatus === 'SUCCEEDED') {
      return {
        subject: `የትዕዛዝ ማረጋገጫ: ${input.orderNumber} (${formatBirr(input.total, 0)})`,
        bodyText: `ሰላም ${input.name},\n\nከመርካቶ ስለገዙ እናመሰግናለን። የሙከራ ክፍያዎ ተረጋግጧል።\n\nየትዕዛዝ ቁጥር: ${input.orderNumber}\nየክፍያ ማጣቀሻ: ${input.payRef}\nእቃዎች:\n${items}\n\nጠቅላላ: ${formatBirr(input.total, 0)}\nየማድረሻ አድራሻ: ${input.address}, ${input.city}\n\nትዕዛዝዎን በመርካቶ የትዕዛዝ ገጽ መከታተል ይችላሉ።\n\n— የመርካቶ ማድረሻ`,
      };
    }
    return {
      subject: `የክፍያ ሙከራ አልተሳካም: ${input.orderNumber}`,
      bodyText: `ሰላም ${input.name},\n\nለትዕዛዝ ${input.orderNumber} የተደረገው የሙከራ ክፍያ አልተሳካም።\nምክንያት: ${input.reason ?? 'የሙከራ ክፍያው ውድቅ ሆኗል።'}\n\nእውነተኛ ገንዘብ አልተቀነሰም፤ ክምችቱም አልተቀነሰም። ከትዕዛዞች ገጽ እንደገና መሞከር ይችላሉ።\n\n— የመርካቶ ክፍያ`,
    };
  }

  private refreshSeedDemoLocalization(): void {
    const orders = this.queryAllUnlocked<{
      id: string;
      order_number: string;
      customer_name: string;
      shipping_address: string;
      shipping_city: string;
      status: string;
      subtotal: number;
      shipping_fee: number;
    }>(
      `SELECT id, order_number, customer_name, shipping_address, shipping_city, status, subtotal, shipping_fee
       FROM orders WHERE id LIKE 'ord-seed-%'`,
    );
    if (orders.length === 0) return;

    for (const row of orders) {
      const orderId = String(row.id);
      const orderNumber = String(row.order_number);
      const name = String(row.customer_name);
      const address = String(row.shipping_address);
      const city = String(row.shipping_city);
      const status = String(row.status);
      const subtotal = Number(row.subtotal);
      const shippingFee = Number(row.shipping_fee);
      const tax = roundCurrency(subtotal * TAX_RATE);
      const total = roundCurrency(subtotal + shippingFee + tax);

      this.execNoLock('UPDATE orders SET tax = ?, total = ?, locale = ? WHERE id = ?', [
        tax,
        total,
        'am',
        orderId,
      ]);
      this.execNoLock('UPDATE payments SET amount = ? WHERE order_id = ?', [total, orderId]);

      const payment = this.queryUnlocked<{ reference: string; status: string; failure_reason: string | null }>(
        'SELECT reference, status, failure_reason FROM payments WHERE order_id = ?',
        [orderId],
      );
      const payRef = payment?.reference ?? `TXN-${orderNumber.replace('MRC-', '')}`;
      const paymentStatus = payment?.status ?? (status === 'PAYMENT_FAILED' ? 'DECLINED' : 'SUCCEEDED');
      let reason = payment?.failure_reason ?? null;
      if (reason && /insufficient funds/i.test(reason)) {
        reason = 'በቂ ገንዘብ የለም (የሙከራ ውድቅ)';
        this.execNoLock('UPDATE payments SET failure_reason = ? WHERE order_id = ?', [reason, orderId]);
      }

      const itemRows = this.queryAllUnlocked<{
        product_name_am: string;
        product_name: string;
        quantity: number;
        line_total: number;
      }>('SELECT product_name_am, product_name, quantity, line_total FROM order_items WHERE order_id = ?', [orderId]);
      const lines = itemRows.map((item) => ({
        qty: Number(item.quantity),
        nameAm: String(item.product_name_am || item.product_name),
        lineTotal: Number(item.line_total),
      }));
      const { subject, bodyText } = this.seedEmailCopy({
        name,
        orderNumber,
        address,
        city,
        paymentStatus,
        reason,
        total,
        payRef,
        lines,
      });
      this.execNoLock(
        `UPDATE notifications SET subject = ?, body_text = ? WHERE order_id = ?`,
        [subject, bodyText, orderId],
      );
    }
  }
}
