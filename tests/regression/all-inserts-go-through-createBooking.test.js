// Hard rule 4: "Every booking is created through one function,
// createBooking() in the booking module. No other code path inserts into
// bookings or booking_consumption. A test greps for this."
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreDir = path.join(__dirname, '..', '..', 'core');
const ALLOWED_FILE = path.join(coreDir, 'modules', 'booking', 'index.js');

function allJsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...allJsFiles(full));
    } else if (entry.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

describe('all-inserts-go-through-createBooking', () => {
  for (const table of ['INSERT INTO bookings', 'INSERT INTO booking_consumption']) {
    test(`"${table}" appears nowhere in core/ except core/modules/booking/index.js`, () => {
      const offenders = [];
      for (const file of allJsFiles(coreDir)) {
        if (file === ALLOWED_FILE) continue;
        const content = readFileSync(file, 'utf8');
        if (content.includes(table)) offenders.push(file);
      }
      assert.deepEqual(offenders, [], `found "${table}" outside createBooking's module: ${offenders.join(', ')}`);
    });
  }

  test('core/modules/booking/index.js is the only file that inserts into either table', () => {
    const content = readFileSync(ALLOWED_FILE, 'utf8');
    assert.ok(content.includes('INSERT INTO bookings'));
    assert.ok(content.includes('INSERT INTO booking_consumption'));
  });
});
