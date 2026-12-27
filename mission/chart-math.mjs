export function linearScale(domain, range) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  if (!Number.isFinite(d0) || !Number.isFinite(d1) || d0 === d1) return () => (r0 + r1) / 2;
  const slope = (r1 - r0) / (d1 - d0);
  return (value) => r0 + (value - d0) * slope;
}

// Ledger costs are drawn as bar heights: anything not a finite, positive number counts as zero.
export function safeCost(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function bucketSessions(sessions, start, end, count, field = "cost") {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || count < 1) return [];
  const buckets = Array.from({ length: count }, (_, index) => ({ index, value: 0, sessions: [] }));
  for (const session of sessions || []) {
    if (!Number.isFinite(session?.t) || session.t < start || session.t > end) continue;
    const index = Math.min(count - 1, Math.floor(((session.t - start) / (end - start)) * count));
    const value = field === "sideways" ? Number(!!session.sideways) : Number(session[field] || 0);
    buckets[index].value += value;
    buckets[index].sessions.push(session);
  }
  return buckets;
}

export function extent(values, fallback = [0, 1]) {
  const finite = (values || []).filter(Number.isFinite);
  return finite.length ? [Math.min(...finite), Math.max(...finite)] : fallback;
}
