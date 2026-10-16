// Closure / private-event blocks (BUILD.md 8.6). `resourceKey: null` means
// the whole venue — capacity.js's assertCapacityAvailable already treats a
// NULL resource_key block as blocking every resource for that time.

import { newId } from '../../lib/ids.js';
import { notFound } from '../../lib/errors.js';

export async function createBlock(pool, { resourceKey = null, fromUtc, toUtc, reason, createdBy }) {
  const { rows } = await pool.query(
    `INSERT INTO blocks (id, resource_key, during, reason, created_by)
       VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), $5, $6) RETURNING *`,
    [newId(), resourceKey, fromUtc, toUtc, reason, createdBy]
  );
  return rows[0];
}

export async function listBlocks(pool, { fromUtc, toUtc }) {
  const { rows } = await pool.query(
    `SELECT * FROM blocks WHERE during && tstzrange($1::timestamptz, $2::timestamptz, '[)') ORDER BY lower(during)`,
    [fromUtc, toUtc]
  );
  return rows;
}

export async function deleteBlock(pool, blockId) {
  const { rowCount } = await pool.query('DELETE FROM blocks WHERE id = $1', [blockId]);
  if (rowCount === 0) throw notFound('block not found');
}
