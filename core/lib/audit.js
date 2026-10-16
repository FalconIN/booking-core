// The one way to write an audit_log row (BUILD.md section 10: "every admin
// action, every refund, every manual payment, every role-sensitive read, with
// actor, before and after, IP, request-id"). `db` is a pg client (inside the
// caller's transaction, so the audit row commits or rolls back with the
// change) or a pool. IP and request id come from the request context.
import { newId } from './ids.js';
import { currentRequestContext } from './request-context.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function writeAudit(db, { actorId = null, actorRole = null, action, entity, entityId = null, before = null, after = null }) {
  const { requestId, ip } = currentRequestContext();
  await db.query(
    `INSERT INTO audit_log (id, actor_id, actor_role, action, entity, entity_id, before, after, ip, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [newId(), actorId, actorRole, action, entity, entityId, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after), ip ?? null, requestId && UUID.test(requestId) ? requestId : null]
  );
}
