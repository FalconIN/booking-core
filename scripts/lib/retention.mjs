// Backup retention (BUILD.md 8.7): keep the newest backup of each of the last
// 7 days, 4 ISO weeks and 6 months that have any backup; everything else is
// deleted. Pure: takes file names, returns { keep, remove }. Names look like
// <slug>-YYYYMMDD-HHMMSS.sql.gpg (or .age); the timestamp is UTC.
// As a CLI it reads names on stdin and prints the names to delete.

export function parseBackupTime(name) {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
}

function isoWeekKey(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function planRetention(names, { daily = 7, weekly = 4, monthly = 6 } = {}) {
  const items = names
    .map((name) => ({ name, at: parseBackupTime(name) }))
    .filter((i) => i.at)
    .sort((a, b) => b.at - a.at); // newest first
  const keep = new Set();
  const pick = (keyOf, limit) => {
    const seen = new Set();
    for (const item of items) {
      const key = keyOf(item.at);
      if (seen.has(key)) continue;
      if (seen.size >= limit) break;
      seen.add(key);
      keep.add(item.name);
    }
  };
  pick((d) => d.toISOString().slice(0, 10), daily);
  pick(isoWeekKey, weekly);
  pick((d) => d.toISOString().slice(0, 7), monthly);
  // Names we cannot parse are never deleted: better to keep a stray file than lose a backup.
  const unparsable = names.filter((n) => !parseBackupTime(n));
  return { keep: [...keep, ...unparsable], remove: items.filter((i) => !keep.has(i.name)).map((i) => i.name) };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('retention.mjs')) {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    const names = Buffer.concat(chunks).toString('utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (const n of planRetention(names).remove) console.log(n);
  });
}
