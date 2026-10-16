// Audit log viewer (BUILD.md 8.6, admin only), filterable by actor, entity
// and date range. Read-only — every module that writes audit_log inserts
// directly into its own actions; this just queries it back out.

export async function listAuditLog(pool, { actorId = null, entity = null, entityId = null, fromDate = null, toDate = null, limit = 100, offset = 0 } = {}) {
  const conditions = [];
  const params = [];
  if (actorId) {
    params.push(actorId);
    conditions.push(`actor_id = $${params.length}`);
  }
  if (entity) {
    params.push(entity);
    conditions.push(`entity = $${params.length}`);
  }
  if (entityId) {
    params.push(entityId);
    conditions.push(`entity_id = $${params.length}`);
  }
  if (fromDate) {
    params.push(fromDate);
    conditions.push(`at >= $${params.length}`);
  }
  if (toDate) {
    params.push(toDate);
    conditions.push(`at <= $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit, offset);
  const { rows } = await pool.query(
    `SELECT * FROM audit_log ${where} ORDER BY at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows;
}
