'use strict';

// Vercel serverless entrypoint. The Express app initializes Neon/Postgres
// lazily on the first database-backed request and reuses the pg pool across
// warm invocations.
const { app } = require('../server');

module.exports = app;
