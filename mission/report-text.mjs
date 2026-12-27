// Plain-text report card for the terminal (agent-mission report).
const usd = (x) => (x == null ? "–" : x >= 100 ? "$" + Math.round(x) : "$" + x.toFixed(2));
const pct = (x) => Math.round((x || 0) * 100) + "%";
const when = (t) => (t ? new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "?");
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const clip = (s, n) => {
  const t = String(s || "Untitled session").replace(/\s+/g, " ");
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

export function formatReport(r) {
  const s = r.summary;
  const out = [];
  out.push(`Mission Control: your last ${r.days} days with coding agents`, "");
  if (!s.sessions) {
    out.push(
      "No agent sessions found in this window.",
      "Mission Control reads ~/.claude/projects (Claude Code), ~/.codex/sessions (Codex), ~/.gemini, OpenCode and T3 Code.",
      "Use one of them for a while, then run this again.",
    );
    return out.join("\n");
  }
  out.push(`  ${pad("Sessions", 15)} ${s.sessions} (${s.codeSessions} changed code)`);
  if (s.codeSessions)
    out.push(
      `  ${pad("Shipped", 15)} ${s.shipped} of ${s.codeSessions} (${pct(s.shipRate)})   merged ${s.counts.merged} · reverted ${s.counts.reverted} · unfinished ${s.counts.unfinished}`,
    );
  out.push(`  ${pad("Spend", 15)} ${usd(s.cost)} API-equivalent${s.costPerShipped != null ? ` · ${usd(s.costPerShipped)} per shipped session` : ""}`);
  out.push(`  ${pad("Went sideways", 15)} ${s.sideways} session${s.sideways === 1 ? "" : "s"}${s.sidewaysCost ? ` · about ${usd(s.sidewaysCost)} spent after things went wrong` : ""}`);
  if (s.savings) out.push(`  ${pad("Could save", 15)} up to ${usd(s.savings)} by using smaller models for light work`);
  if (s.interrupts) out.push(`  ${pad("Interrupts", 15)} you stopped an agent ${s.interrupts} times`);

  if (s.byModel.length) {
    out.push("", `  ${pad("By model", 26)}${lpad("sessions", 9)}${lpad("shipped", 9)}${lpad("$/shipped", 11)}`);
    for (const g of s.byModel.slice(0, 6)) out.push(`  ${pad(clip(g.key, 24), 26)}${lpad(g.sessions, 9)}${lpad(pct(g.shipRate), 9)}${lpad(usd(g.costPerShipped), 11)}`);
  }
  if (s.byKind.length > 1) {
    out.push("", `  ${pad("By kind of task", 26)}${lpad("sessions", 9)}${lpad("shipped", 9)}${lpad("$/shipped", 11)}`);
    for (const g of s.byKind) out.push(`  ${pad(g.key, 26)}${lpad(g.sessions, 9)}${lpad(pct(g.shipRate), 9)}${lpad(usd(g.costPerShipped), 11)}`);
  }
  if (r.sideways.length) {
    out.push("", "Sessions that went sideways");
    for (const x of r.sideways.slice(0, 5)) {
      const sig = x.signals[0];
      const wherein = x.minutesIn != null && sig.kind !== "no-ship" ? `, ${x.minutesIn} min in` : "";
      out.push(`  • ${clip(x.title, 44)}: ${sig.title}${wherein}${x.costAfter ? ` · about ${usd(x.costAfter)} after` : ""}`);
      out.push(`    Next time: ${x.prevent}`);
    }
  }
  const risky = (r.forecasts || []).filter((f) => f.hitsBeforeReset);
  if (risky.length) {
    out.push("", "Usage limits");
    for (const f of risky) {
      const name = f.provider === "codex" ? "Codex" : "Claude";
      out.push(
        f.limitedNow
          ? `  • ${name} ${f.window}: at the limit now${f.resets ? ` (resets ${f.resets})` : ""}`
          : `  • ${name} ${f.window}: ${f.used}% used, expected to run out ${when(f.eta)}${f.resetsAt ? `, before it resets ${when(f.resetsAt)}` : ""}`,
      );
    }
  }
  if (r.tips?.length) {
    out.push("", "Skill tips");
    for (const t of r.tips) out.push(`  • ${t.title}${t.sessions ? ` (${t.sessions} sessions)` : ""}`);
  }
  const c = r.corrections;
  if (c?.enabled && c.themes.length) {
    out.push("", "Corrections you keep repeating (rule drafts)");
    for (const t of c.themes.slice(0, 5)) out.push(`  • ${t.rule}  (${t.sessions} sessions)`);
  } else if (c && !c.enabled && c.found)
    out.push("", `You repeated ${c.found} kind${c.found === 1 ? "" : "s"} of correction across sessions. Turn on "Learn from my corrections" in the dashboard to turn them into rules.`);
  out.push("", "Open the dashboard: npx agent-team-mission-control");
  return out.join("\n");
}

