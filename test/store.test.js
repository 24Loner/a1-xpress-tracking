'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore, SCHEMA_SQL, StoreConfigError } = require('../lib/store');

test('production without DATABASE_URL fails closed instead of using a file', async () => {
  const store = createStore({ databaseUrl: '', nodeEnv: 'production', isVercel: true });
  await assert.rejects(() => store.read(), StoreConfigError);
});

test('schema creates state, sessions, and migration tracking without seed records', () => {
  assert.match(SCHEMA_SQL, /CREATE TABLE IF NOT EXISTS app_state/);
  assert.match(SCHEMA_SQL, /CREATE TABLE IF NOT EXISTS admin_sessions/);
  assert.match(SCHEMA_SQL, /CREATE TABLE IF NOT EXISTS schema_migrations/);
  assert.doesNotMatch(SCHEMA_SQL, /A1X-|INV-|Test Shipper|test shipment/i);
});

test('Postgres store initializes empty state and serializes mutations/sessions', async () => {
  let state = null;
  const sessions = new Map();
  const queries = [];

  const client = {
    async query(sql, params = []) {
      queries.push(sql);
      if (sql.includes('INSERT INTO app_state')) {
        if (state === null) state = JSON.parse(params[0]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT data FROM app_state')) {
        return { rows: [{ data: state }], rowCount: 1 };
      }
      if (sql.includes('UPDATE app_state')) {
        state = JSON.parse(params[0]);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const pool = {
    async connect() { return client; },
    async query(sql, params = []) {
      queries.push(sql);
      if (sql.includes('SELECT data FROM app_state')) return { rows: [{ data: state }], rowCount: 1 };
      if (sql.includes('INSERT INTO admin_sessions')) {
        sessions.set(params[0], params[1]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT 1 FROM admin_sessions')) {
        return { rows: sessions.has(params[0]) ? [{}] : [], rowCount: sessions.has(params[0]) ? 1 : 0 };
      }
      if (sql.includes('DELETE FROM admin_sessions WHERE token_hash')) {
        sessions.delete(params[0]);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    },
    async end() {},
  };

  const store = createStore({
    databaseUrl: 'postgresql://example.invalid/db?sslmode=require',
    pool,
    newTokenExpiry: () => new Date(Date.now() + 1000).toISOString(),
  });

  assert.deepEqual(await store.read(), { customers: [], shipments: [], invoices: [], quotes: [] });
  await store.mutate((db) => { db.quotes.push({ id: 'q1', status: 'new' }); });
  assert.equal((await store.read()).quotes.length, 1);
  assert.ok(queries.some((sql) => sql.includes('FOR UPDATE')));
  assert.ok(queries.some((sql) => sql.includes('pg_advisory_xact_lock')));

  await store.createSession('secret-session-token', Date.now() + 60_000);
  assert.equal(await store.sessionValid('secret-session-token'), true);
  assert.equal([...sessions.keys()].includes('secret-session-token'), false, 'raw session token must not be stored');
  await store.deleteSession('secret-session-token');
  assert.equal(await store.sessionValid('secret-session-token'), false);
});
