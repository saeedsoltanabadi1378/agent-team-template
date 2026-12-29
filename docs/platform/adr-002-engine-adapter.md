# ADR-002: Engine adapter interface

Status: Accepted (2026-12-29)

## Decision
MC never runs a model loop itself (until the optional Phase 6 beta). It drives existing tools through adapters with one interface:

```ts
// MC never runs a subscription sign-in: the installed CLI uses its own login.
// Optionally MC passes an API key (from the OS keychain) to the CLI process for one run.
type AuthStatus = { signedIn: boolean; kind?: "subscription" | "api_key" | "cloud"; guide?: string /* how to sign in, in its own terminal */ };

interface Engine {
  id: string;                                   // "claude", "codex", "opencode" or "acp:<name>"
  probe(): Promise<{ installed: boolean; version?: string; auth: AuthStatus }>;
  capabilities(): {
    approvals: boolean; resume: boolean; vision: boolean;
    modelPerTurn: boolean; quotaSignal: boolean; mcpClient: boolean;
  };
  models(): Promise<{ id: string; label: string; size: "small" | "normal" }[]>;
  start(spec: RunSpec): Promise<RunHandle>;     // spawns the agent instance
  send(run: RunHandle, message: Brief | string): Promise<void>;   // reuse: next subtask, same context
  approve(run: RunHandle, requestId: string, decision: "allow_once" | "allow_task" | "deny"): Promise<void>;
  rotate(run: RunHandle, to: { model: string }, handoff: Handoff): Promise<RunHandle>; // same identity, new context or model
  stop(run: RunHandle, reason: string): Promise<void>;
  events(run: RunHandle): AsyncIterable<EngineEvent>;  // converted to ADR-001 events by the adapter
}

interface RunSpec {
  project: string; task: string; agent: ResolvedAgent;   // definition plus the project override, merged
  model: string; size: "small" | "normal";
  apiKeyRef?: string;                                      // set: MC passes this key as an environment variable; unset: the CLI's own login
  workspace: string;                                       // git worktree path
  context: ContextBundle;                                  // layers 1–6 (definition … brief)
  mcp: { url: string; token: string };                     // MC's own MCP server for this run
}
```

## Per-engine notes (from phase-0-engines.md)
| Engine | Transport | Approvals bridge | Login (owned by the CLI; MC only checks and guides) |
|---|---|---|---|
| Claude | Agent SDK / `claude -p` stream-json, with `--mcp-config` pointing at MC and `--strict-mcp-config` | `--permission-prompt-tool mcp__mc__approve` | `claude`'s own login, or an MC key as `ANTHROPIC_API_KEY`; neither → "run `claude` and sign in" |
| Codex | `codex app-server` JSON-RPC over stdio; types come from `generate-json-schema`, pinned per Codex version | answers the server's `*RequestApproval` requests | `codex`'s own login, or an MC key as `OPENAI_API_KEY`; neither → "run `codex login`" |
| OpenCode | `opencode serve` HTTP API on a random port bound to 127.0.0.1 | its permission endpoints | `opencode auth` providers, or an MC key for a provider; none → "run `opencode auth login`" |
| ACP | stdio JSON-RPC (ACP v1, with v2 when stable) | ACP permission requests | depends on the agent |

## Rules
- **Least privilege:** the adapter maps an agent's `tools.allow` / `tools.deny` onto the engine's own permission settings. Anything not allowed goes through `approve()`.
- **Version pinning:** each adapter declares the CLI versions it supports. `probe()` reports "unsupported version" instead of guessing.
- **Clean shutdown:** a stopped or crashed engine produces `agent.ended` with an outcome. The orchestrator decides whether to retry (ADR-001).
- **Test fixtures:** contract tests replay recorded streams (no live quota used in CI).

## Consequences
- **Plugin point:** the community adds engines by implementing this interface; it is documented in Phase 7.
- **Rotation is the only way to change an instance's model or clear its context,** which keeps the one-agent-per-type rule (see the plan).
