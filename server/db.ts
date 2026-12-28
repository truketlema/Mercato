import fs from 'fs';
import path from 'path';
import initSqlJs, { Database, SqlJsStatic, SqlValue } from 'sql.js';
import {
  CURRENCY_CODE,
  FREE_SHIPPING_THRESHOLD_ETB,
  STANDARD_SHIPPING_FEE_ETB,
  TAX_RATE,
  formatETB,
  roundCurrency,
} from './currency';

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
        brand TEXT NOT NULL,
        category TEXT NOT NULL,
        price REAL NOT NULL,
        compare_at_price REAL,
        stock INTEGER NOT NULL DEFAULT 0,
        rating REAL NOT NULL DEFAULT 4.5,
        review_count INTEGER NOT NULL DEFAULT 0,
        artwork_key TEXT NOT NULL,
        summary TEXT NOT NULL,
        description TEXT NOT NULL,
        specs_json TEXT NOT NULL,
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

  private seedOrMigrateToETB(): void {
    const currencyCfg = this.querySingleValueUnlocked<string>(
      "SELECT value FROM app_config WHERE key = 'currency'",
    );
    const productCount = this.querySingleValueUnlocked<number>('SELECT COUNT(*) FROM products') ?? 0;

    if (currencyCfg === CURRENCY_CODE && productCount > 0) {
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
    const products = [
      {
        id: 'prod-1',
        sku: 'MRC-AUD-001',
        name: 'Aether Studio Wireless Headphones',
        brand: 'Aether Sound',
        category: 'Audio',
        price: 34900,
        compare_at_price: 43500,
        stock: 28,
        rating: 4.8,
        review_count: 1420,
        artwork_key: 'headphones',
        summary: 'Active noise cancelling over-ear headphones with 42-hour battery and aluminum yokes.',
        description: 'Engineered with dual-chamber 45mm neodymium drivers and adaptive hybrid noise cancellation that reduces cabin and street noise by up to 42dB. Memory-foam lambskin earcups provide all-day comfort for studio mixing or long-haul flights.',
        specs: { Drivers: '45mm Neodymium', Battery: '42 hrs ANC on', Connectivity: 'Bluetooth 5.4 / USB-C', Weight: '264g' },
        featured: 1,
        delivery_days: 1,
      },
      {
        id: 'prod-2',
        sku: 'MRC-WRK-002',
        name: 'Keyform 75 Mechanical Keyboard',
        brand: 'Keyform Labs',
        category: 'Workspace',
        price: 21000,
        compare_at_price: 24900,
        stock: 19,
        rating: 4.9,
        review_count: 864,
        artwork_key: 'keyboard',
        summary: 'CNC-milled gasket-mount 75% keyboard with hot-swappable tactile switches and rotary dial.',
        description: 'Built from bead-blasted 6063 aluminum with a silicone gasket stack that absorbs hollow resonance. Includes double-shot PBT keycaps, programmable QMK/VIA layers, and tri-mode wireless connectivity across three devices.',
        specs: { Layout: '75% Compact (82 Keys)', Case: 'CNC 6063 Aluminum', Switches: 'Tactile Hot-Swap', Battery: '4000mAh Li-Po' },
        featured: 1,
        delivery_days: 2,
      },
      {
        id: 'prod-3',
        sku: 'MRC-KTC-003',
        name: 'Barista Pro Compact Espresso Machine',
        brand: 'Kuro Home',
        category: 'Kitchen',
        price: 68500,
        compare_at_price: 81000,
        stock: 9,
        rating: 4.7,
        review_count: 512,
        artwork_key: 'espresso',
        summary: 'Dual-thermoblock espresso maker with PID thermal control and commercial steam wand.',
        description: 'Extract balanced espresso shots in under 30 seconds from cold start with precision PID temperature tuning (+/- 1°C). Features a 58mm brushed stainless portafilter, analog pressure gauge, and micro-foam steam wand.',
        specs: { Pressure: '15-Bar Italian Pump', Portafilter: '58mm Stainless', Boiler: 'Dual Thermoblock', Tank: '2.0L Removable' },
        featured: 1,
        delivery_days: 3,
      },
      {
        id: 'prod-4',
        sku: 'MRC-WRK-004',
        name: 'Vektor 27" 5K Reference Monitor',
        brand: 'Vektor Display',
        category: 'Workspace',
        price: 87500,
        compare_at_price: 99900,
        stock: 11,
        rating: 4.6,
        review_count: 398,
        artwork_key: 'monitor',
        summary: 'Matte anti-glare IPS panel with 99% DCI-P3 coverage and 96W Thunderbolt single-cable hub.',
        description: 'Factory-calibrated to Delta E < 1.5 for photography, software design, and CAD work. An anodized aluminum stand offers effortless height, tilt, and pivot adjustment while keeping desk cabling invisible.',
        specs: { Resolution: '5120 x 2880 (5K)', Color: '99% DCI-P3 / 10-bit', Power: '96W USB-C PD', Refresh: '60Hz Adaptive' },
        featured: 1,
        delivery_days: 2,
      },
      {
        id: 'prod-5',
        sku: 'MRC-WRB-005',
        name: 'Chrono One Titanium Smartwatch',
        brand: 'Northstar',
        category: 'Wearables',
        price: 41200,
        compare_at_price: 47500,
        stock: 24,
        rating: 4.7,
        review_count: 932,
        artwork_key: 'watch',
        summary: 'Grade-5 titanium chassis, sapphire glass, dual-band GPS, and 7-day battery endurance.',
        description: 'Designed to stay understated at the office while tracking high-precision trail runs, VO2 trends, sleep stages, and heart-rate variability. Rated to 10 ATM with quick-release fluoroelastomer bands.',
        specs: { Case: '44mm Titanium', Display: 'LTPO OLED 1800 nit', Water: '10 ATM (100m)', Battery: 'Up to 7 Days' },
        featured: 0,
        delivery_days: 1,
      },
      {
        id: 'prod-6',
        sku: 'MRC-ACC-006',
        name: 'Nomad 24L Weatherproof Commuter Pack',
        brand: 'Fieldwork Co.',
        category: 'Accessories',
        price: 19900,
        compare_at_price: null,
        stock: 34,
        rating: 4.8,
        review_count: 641,
        artwork_key: 'backpack',
        summary: 'Ballistic nylon daily backpack with suspended 16" laptop vault and magnetic hardware.',
        description: 'Structured to stand upright beside your desk with clamshell main access, hidden passport sleeve, and dual water-bottle pockets. Coated zippers keep laptops and cameras protected through sudden downpours.',
        specs: { Capacity: '24 Liters', Shell: '840D Recycled Nylon', Laptop: 'Fits up to 16"', Weight: '1.15 kg' },
        featured: 0,
        delivery_days: 2,
      },
      {
        id: 'prod-7',
        sku: 'MRC-AUD-007',
        name: 'Pulse Mini Bookshelf Speaker',
        brand: 'Aether Sound',
        category: 'Audio',
        price: 27400,
        compare_at_price: 31200,
        stock: 16,
        rating: 4.5,
        review_count: 418,
        artwork_key: 'speaker',
        summary: 'Warm acoustic-fabric desktop monitor with AirPlay 2, optical input, and stereo pairing.',
        description: 'Tuned for near-field desks and studio apartments with a woven wool grill, spun-copper midrange driver, and rear bass port. Connects cleanly over Wi-Fi, Bluetooth, or lossless optical Toslink.',
        specs: { Output: '60W Class-D RMS', Frequency: '48Hz - 22kHz', Inputs: 'Wi-Fi / BT / Optical', Finish: 'Charcoal & Walnut' },
        featured: 0,
        delivery_days: 2,
      },
      {
        id: 'prod-8',
        sku: 'MRC-WRK-008',
        name: 'Halo Architect LED Desk Lamp',
        brand: 'Lumen Atelier',
        category: 'Workspace',
        price: 14900,
        compare_at_price: 18200,
        stock: 41,
        rating: 4.7,
        review_count: 583,
        artwork_key: 'lamp',
        summary: 'Counterbalanced aluminum task lamp with CRI 97+ dimming and circadian warmth wheel.',
        description: 'Casts an ultra-even, glare-free pool across dual-monitor workstations. Rotary brass dimmer adjusts smoothly between crisp 5000K focus light and warm 2700K evening light with zero flicker.',
        specs: { Brightness: '950 Lumens', CRI: '97+ Ra', ColorTemp: '2700K - 5000K', Reach: '62cm Articulated Arm' },
        featured: 0,
        delivery_days: 1,
      },
      {
        id: 'prod-9',
        sku: 'MRC-KTC-009',
        name: 'Stagg Electric Pour-Over Kettle',
        brand: 'Kuro Home',
        category: 'Kitchen',
        price: 18600,
        compare_at_price: null,
        stock: 22,
        rating: 4.9,
        review_count: 1105,
        artwork_key: 'kettle',
        summary: 'Matte gooseneck kettle with variable 1-degree temperature hold and built-in brew stopwatch.',
        description: 'Precision counterweighted spout enables steady, laminar flow for pour-over coffee and loose-leaf tea. Base holds your target temperature for 60 minutes with a subtle OLED readout.',
        specs: { Capacity: '0.9 Liters', Power: '1200W Quick-Heat', Range: '40°C - 100°C', Body: '304 Stainless Matte' },
        featured: 0,
        delivery_days: 2,
      },
      {
        id: 'prod-10',
        sku: 'MRC-WRK-010',
        name: 'Glide Pro Ergonomic Wireless Mouse',
        brand: 'Keyform Labs',
        category: 'Workspace',
        price: 11200,
        compare_at_price: 13600,
        stock: 57,
        rating: 4.8,
        review_count: 1872,
        artwork_key: 'mouse',
        summary: 'Sculpted low-fatigue mouse with electromagnetic scroll wheel and 8000 DPI glass sensor.',
        description: 'Engineered for analysts and developers spending long hours in spreadsheets, IDEs, and CAD tools. Tracks flawlessly on glass desks and charges from zero to a full week in 3 minutes over USB-C.',
        specs: { Sensor: '8000 DPI Optical', Scroll: 'MagSpeed Silent Wheel', Weight: '98g', Battery: '70 Days' },
        featured: 0,
        delivery_days: 1,
      },
      {
        id: 'prod-11',
        sku: 'MRC-ACC-011',
        name: 'Bridge 11-in-1 Thunderbolt Dock',
        brand: 'Vektor Display',
        category: 'Accessories',
        price: 24900,
        compare_at_price: 29900,
        stock: 3,
        rating: 4.6,
        review_count: 344,
        artwork_key: 'dock',
        summary: 'Single-cable workstation hub with dual 4K display, 2.5Gb Ethernet, and SD 4.0 reader.',
        description: 'Turns any laptop into a desktop powerhouse inside a ribbed aluminum heatsink chassis. Supplies 90W sustained host charging alongside three high-speed USB-C ports and 3.5mm studio audio.',
        specs: { HostCharge: '90W PD 3.0', Displays: 'Dual 4K60 or 8K30', Network: '2.5GbE RJ-45', CardReader: 'SD UHS-II' },
        featured: 0,
        delivery_days: 2,
      },
      {
        id: 'prod-12',
        sku: 'MRC-ACC-012',
        name: 'Optic 4K Desk Streaming Webcam',
        brand: 'Vektor Display',
        category: 'Accessories',
        price: 17400,
        compare_at_price: null,
        stock: 31,
        rating: 4.5,
        review_count: 489,
        artwork_key: 'webcam',
        summary: 'Large-sensor 4K webcam with physical privacy shutter and dual noise-cancelling mics.',
        description: 'Crisp glass optics and automatic low-light exposure keep video presentations natural without ring lights. Includes a magnetic anodized monitor mount and standard tripod thread.',
        specs: { Sensor: 'Sony 1/2.8" 4K', Lens: 'f/1.8 78° FOV', Shutter: 'Magnetic Privacy Cap', Audio: 'Dual Beamforming Mic' },
        featured: 0,
        delivery_days: 1,
      },
    ];

    for (const p of products) {
      this.execNoLock(
        `INSERT INTO products (
          id, sku, name, brand, category, price, compare_at_price, stock,
          rating, review_count, artwork_key, summary, description, specs_json,
          featured, delivery_days, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [
          p.id,
          p.sku,
          p.name,
          p.brand,
          p.category,
          p.price,
          p.compare_at_price,
          p.stock,
          p.rating,
          p.review_count,
          p.artwork_key,
          p.summary,
          p.description,
          JSON.stringify(p.specs),
          p.featured,
          p.delivery_days,
          now.toISOString(),
        ],
      );
    }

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
        reason: 'Insufficient funds (sandbox decline)',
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

    const productMap = new Map(products.map((p) => [p.id, p]));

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
          shipping_address, shipping_city, shipping_phone, status,
          subtotal, shipping_fee, tax, total, payment_provider, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            id, order_id, product_id, sku, product_name, category,
            artwork_key, unit_price, quantity, line_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            line.id,
            o.id,
            line.product.id,
            line.product.sku,
            line.product.name,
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
      const subject =
        emailEvent === 'ORDER_CONFIRMED'
          ? `Order Confirmed: ${o.orderNumber} (${formatETB(total)})`
          : `Payment Declined for Order ${o.orderNumber}`;
      const bodyText =
        emailEvent === 'ORDER_CONFIRMED'
          ? `Hello ${o.name},\n\nThank you for shopping with Mercato. Your order ${o.orderNumber} has been confirmed via ${o.provider} (sandbox mode).\n\nItems:\n${lines
              .map((l) => `- ${l.qty}x ${l.product.name} (${formatETB(l.lineTotal)})`)
              .join('\n')}\n\nTotal Charged: ${formatETB(total)}\nDelivery Address: ${o.address}, ${o.city}\n\nPayment Reference: ${payRef}\n\nTrack your order anytime inside your Mercato Orders page.\n\n— Mercato Fulfillment`
          : `Hello ${o.name},\n\nYour sandbox payment attempt for order ${o.orderNumber} was declined.\nReason: ${o.reason}\n\nNo real funds were captured and stock has not been deducted. You can retry payment from your Orders page.\n\n— Mercato Payments`;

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
  }
}
