'use strict';

// Optional explicit migration/seed check. The app also auto-initializes the
// schema and an empty state row safely on first use. This never inserts a
// test shipment, customer, quote, or invoice.
const { createStore } = require('../lib/store');

(async () => {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set. Set the Neon pooled connection string first.');
    process.exitCode = 1;
    return;
  }
  const store = createStore();
  try {
    const info = await store.health();
    const db = await store.read();
    console.log(`Database ready (${info.mode}). Counts: customers=${db.customers.length}, shipments=${db.shipments.length}, invoices=${db.invoices.length}, quotes=${db.quotes.length}.`);
  } finally {
    await store.close();
  }
})().catch((err) => {
  console.error(`Database initialization failed: ${err.message}`);
  process.exitCode = 1;
});
