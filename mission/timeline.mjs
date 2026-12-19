// Half-open ranges: a task that finishes as another starts is not concurrent.
export function layout(items, start, end) {
  const spans = items
    .map((item) => ({
      ...item,
      left: Math.max(start, item.from),
      right: Math.min(end, item.to ?? end),
    }))
    .filter((s) => s.right > s.left)
    .sort((a, b) => a.left - b.left);
  const points = new Map(),
    lanes = [];
  for (const s of spans) {
    for (const t of [s.left, s.right]) if (!points.has(t)) points.set(t, []);
    points.get(s.left).push([s, 1]);
    points.get(s.right).push([s, -1]);
    let row = lanes.find((l) => l.agent === s.agent && l.last <= s.left);
    if (!row) {
      row = { agent: s.agent, bars: [] };
      lanes.push(row);
    }
    row.bars.push(s);
    row.last = s.right;
  }
  const live = new Set(),
    bands = [];
  let peak = 0,
    agents = 0,
    previous = start;
  for (const [time, changes] of [...points].sort(([a], [b]) => a - b)) {
    const count = new Set([...live].map((s) => s.agent)).size;
    if (live.size > 1)
      bands.push({
        left: previous,
        right: time,
        count: live.size,
        agents: count,
      });
    peak = Math.max(peak, live.size);
    agents = Math.max(agents, count);
    for (const [s, d] of changes)
      if (d === 1) live.add(s);
      else live.delete(s);
    previous = time;
  }
  return { lanes: lanes.sort((a, b) => b.last - a.last), bands, peak, agents };
}
