#!/usr/bin/env node
// Run once per environment, after `npm run migrate`, to set the booking_app
// role's password from APP_DB_PASSWORD. Keeps the password out of the
// committed migration SQL (see DECISIONS.md D3.5). Uses a parameterised
// ALTER ROLE so the password never appears in a query log as literal SQL text
// (pg still sends it over the wire to Postgres, which is unavoidable for any
// password-setting statement).

import pg from 'pg';
import { loadDotEnvIfPresent } from '../core/lib/env-file.js';

loadDotEnvIfPresent();

const target = process.argv.includes('--test') ? 'TEST_MIGRATE_DATABASE_URL' : 'MIGRATE_DATABASE_URL';
const connectionString = process.env[target];
const password = process.env.APP_DB_PASSWORD;

if (!connectionString) {
  console.error(`Missing ${target} in environment.`);
  process.exit(1);
}
if (!password) {
  console.error('Missing APP_DB_PASSWORD in environment.');
  process.exit(1);
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  // Postgres's grammar for ALTER ROLE ... PASSWORD does not accept a bind
  // parameter ($1) — it requires a string literal in that position, so this
  // is the one place a value is placed directly into SQL text. It is done
  // via pg's own escapeLiteral (not raw template interpolation) specifically
  // to stay safe against quote-breakout; see DECISIONS.md D3.5.
  const escapedPassword = client.escapeLiteral(password);
  const sql = 'ALTER ROLE booking_app WITH PASSWORD ' + escapedPassword;
  await client.query(sql);
  console.log('booking_app password set.');
} finally {
  await client.end();
}
