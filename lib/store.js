'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COLLECTIONS = ['customers', 'shipments', 'invoices', 'quotes'];

function emptyDb() {
  return { customers: [], shipments: [], invoices: [], quotes: [] };
}

function normalizeDb(input, { newTokenExpiry } = {}) {
  const db = emptyDb();
  if (input && typeof input === 'object') {
    for (const key of COLLECTIONS) {
      db[key] = Array.isArray(input[key]) ? input[key].filter((row) => row && !row.sample) : [];
    }
  }
  for (const inv of db.invoices) {
    if (inv.token && !inv.tokenExpiresAt && newTokenExpiry) inv.tokenExpiresAt = newTokenExpiry();
    if (inv.originalPaymentMethod === undefined) inv.originalPaymentMethod = '';
    if (inv.paymentInstructions === undefined) inv.paymentInstructions = '';
    if (inv.cashAppLink === undefined) inv.cashAppLink = '';
    if (inv.cardPaymentLink === undefined) inv.cardPaymentLink = '';
  }
  return db;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sslConfig(connectionString) {
  if (process.env.PGSSLMODE === 'disable') return false;
  try {
    const url = new URL(connectionString);
    if (['localhost', '127.0.0.1', '::1'].includes(url.hostname)) return false;
    if (url.searchParams.get('sslmode') === 'disable') return false;
  } catch {
    // Let pg report a malformed DATABASE_URL during connection.
  }
  // Neon and other hosted Postgres providers require TLS. Their pooled
  // connection strings include sslmode=require; rejectUnauthorized=false is
  // the setting recommended by Neon for node-postgres in serverless apps.
  return { rejectUnauthorized: false };
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_sessions_expires_at_idx
  ON admin_sessions (expires_at);
INSERT INTO schema_migrations (version) VALUES (1)
ON CONFLICT (version) DO NOTHING;
`;

class StoreConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StoreConfigError';
    this.status = 503;
  }
}

function createStore(options = {}) {
  const rootDir = options.rootDir || path.join(__dirname, '..');
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  const isVercel = Boolean(options.isVercel ?? process.env.VERCEL);
  const isProduction = (options.nodeEnv ?? process.env.NODE_ENV) === 'production';
  const allowFileFallback = options.allowFileFallback ?? (!databaseUrl && !isVercel && !isProduction);
  const dataFile = options.dataFile || process.env.DATA_FILE || path.join(rootDir, 'data', 'db.json');
  const newTokenExpiry = options.newTokenExpiry;
  let pool = options.pool || null;
  let initPromise = null;
  let fileDb = null;
  const memorySessions = new Map();

  function assertConfigured() {
    if (!databaseUrl && !allowFileFallback) {
      throw new StoreConfigError(
        'DATABASE_URL is required in production/Vercel. Connect Neon Postgres and set DATABASE_URL.'
      );
    }
  }

  function getPool() {
    assertConfigured();
    if (!pool) {
      // Required lazily so local JSON-only development does not need pg loaded.
      const { Pool } = require('pg');
      pool = new Pool({
        connectionString: databaseUrl,
        ssl: sslConfig(databaseUrl),
        max: Number(process.env.PG_POOL_MAX || 5),
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
      });
      pool.on('error', (err) => console.error('Postgres pool error:', err.message));
    }
    return pool;
  }

  async function init() {
    assertConfigured();
    if (!databaseUrl) {
      if (!fileDb) {
        fs.mkdirSync(path.dirname(dataFile), { recursive: true });
        if (fs.existsSync(dataFile)) {
          fileDb = normalizeDb(JSON.parse(fs.readFileSync(dataFile, 'utf8')), { newTokenExpiry });
        } else {
          fileDb = emptyDb();
        }
        saveFile();
      }
      return { mode: 'file-dev', dataFile };
    }
    if (!initPromise) {
      initPromise = (async () => {
        const client = await getPool().connect();
        try {
          await client.query('BEGIN');
          // Serialize first deploys / cold starts that initialize together.
          await client.query('SELECT pg_advisory_xact_lock($1)', [20261219]);
          await client.query(SCHEMA_SQL);
          await client.query(
            `INSERT INTO app_state (id, data) VALUES (1, $1::jsonb)
             ON CONFLICT (id) DO NOTHING`,
            [JSON.stringify(emptyDb())]
          );
          await client.query('DELETE FROM admin_sessions WHERE expires_at <= now()');
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          initPromise = null;
          throw err;
        } finally {
          client.release();
        }
        return { mode: 'postgres' };
      })();
    }
    return initPromise;
  }

  function saveFile() {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true });
    const tmp = `${dataFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(fileDb, null, 2));
    fs.renameSync(tmp, dataFile);
  }

  async function read() {
    await init();
    if (!databaseUrl) return clone(fileDb);
    const result = await getPool().query('SELECT data FROM app_state WHERE id = 1');
    if (!result.rows[0]) throw new Error('Application state row is missing after initialization.');
    return normalizeDb(clone(result.rows[0].data), { newTokenExpiry });
  }

  // Mutations run under a row lock in Postgres, so concurrent Dispatch,
  // GPS, quote, and invoice writes cannot overwrite each other. The callback
  // receives the complete application state (the same shape the JSON store
  // used) and returns the value the route should use. Throw an error with a
  // numeric .status for expected HTTP failures; the transaction rolls back.
  async function mutate(callback) {
    await init();
    if (!databaseUrl) {
      const working = clone(fileDb);
      const result = await callback(working);
      fileDb = normalizeDb(working, { newTokenExpiry });
      saveFile();
      return result;
    }

    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query('SELECT data FROM app_state WHERE id = 1 FOR UPDATE');
      if (!selected.rows[0]) throw new Error('Application state row is missing after initialization.');
      const working = normalizeDb(clone(selected.rows[0].data), { newTokenExpiry });
      const result = await callback(working);
      await client.query(
        'UPDATE app_state SET data = $1::jsonb, updated_at = now() WHERE id = 1',
        [JSON.stringify(normalizeDb(working, { newTokenExpiry }))]
      );
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const hashToken = (tokenValue) => crypto.createHash('sha256').update(String(tokenValue || '')).digest('hex');

  async function createSession(tokenValue, expiresAtMs) {
    await init();
    if (!databaseUrl) {
      memorySessions.set(hashToken(tokenValue), expiresAtMs);
      return;
    }
    await getPool().query(
      `INSERT INTO admin_sessions (token_hash, expires_at) VALUES ($1, to_timestamp($2 / 1000.0))
       ON CONFLICT (token_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
      [hashToken(tokenValue), expiresAtMs]
    );
  }

  async function sessionValid(tokenValue) {
    if (!tokenValue) return false;
    await init();
    if (!databaseUrl) {
      const expiresAt = memorySessions.get(hashToken(tokenValue));
      return Boolean(expiresAt && expiresAt > Date.now());
    }
    const result = await getPool().query(
      'SELECT 1 FROM admin_sessions WHERE token_hash = $1 AND expires_at > now()',
      [hashToken(tokenValue)]
    );
    return result.rowCount > 0;
  }

  async function deleteSession(tokenValue) {
    if (!tokenValue) return;
    await init();
    if (!databaseUrl) {
      memorySessions.delete(hashToken(tokenValue));
      return;
    }
    await getPool().query('DELETE FROM admin_sessions WHERE token_hash = $1', [hashToken(tokenValue)]);
  }

  async function health() {
    const info = await init();
    if (databaseUrl) await getPool().query('SELECT 1');
    return info;
  }

  async function close() {
    if (pool && !options.pool) await pool.end();
    pool = null;
    initPromise = null;
  }

  return {
    init,
    read,
    mutate,
    createSession,
    sessionValid,
    deleteSession,
    health,
    close,
    mode: databaseUrl ? 'postgres' : (allowFileFallback ? 'file-dev' : 'unconfigured'),
  };
}

module.exports = { createStore, emptyDb, normalizeDb, StoreConfigError, SCHEMA_SQL };
