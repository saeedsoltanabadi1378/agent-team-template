// Collapse only declared descendants. Broken or circular links must not hide a session.
export function groupSessions(catalog) {
  const byKey = new Map(catalog.map(c => [c.key, c]));
  const roots = new Map();
  const children = new Map();
  for (const c of catalog) {
    if (!c.parentKey) continue;
    const seen = new Set();
    let cursor = c;
    while (cursor?.parentKey && !seen.has(cursor.key)) {
      seen.add(cursor.key);
      cursor = byKey.get(cursor.parentKey);
    }
    if (!cursor || cursor.parentKey) continue;
    roots.set(c.key, cursor.key);
    if (!children.has(cursor.key)) children.set(cursor.key, []);
    children.get(cursor.key).push(c);
  }
  const sessions = catalog.filter(c => !roots.has(c.key)).map(c => {
    const members = children.get(c.key);
    if (!members) return c;
    return { ...c, members, t: members.reduce((last, m) => Math.max(last, m.t || 0), c.t || 0) };
  });
  return { sessions: sessions.sort((a,b) => b.t - a.t), roots };
}

// Keep one recent event per worker even when a busy sibling fills the event window.
export function sessionWindow(events, threads, limit = 1200) {
  if (!threads?.length || events.length <= limit) return events.slice(0, limit);
  const missing = new Set(threads.map(t => t.id));
  const keep = new Set();
  for (const event of events) {
    if (missing.delete(event.agentId)) keep.add(event);
    if (!missing.size) break;
  }
  for (const event of events) {
    if (keep.size >= limit) break;
    keep.add(event);
  }
  return events.filter(e => keep.has(e));
}
