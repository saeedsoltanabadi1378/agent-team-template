# Phase 0: engines, provider terms and capability matrix

Status: findings from 2026-12-29. Re-check provider terms before every release that drives a subscription login.

## Local probes (this machine)

| Tool | Version | How a program can drive it | Approvals | Model choice | Quota signal |
|---|---|---|---|---|---|
| Claude Code | 2.1.358 | `claude -p --input-format stream-json --output-format stream-json`; `--mcp-config`, `--strict-mcp-config`, `--agents <json>`, `--allowedTools` / `--disallowedTools`, `--permission-prompt-tool`, `--resume` | `--permission-prompt-tool` routes each permission request to an MCP tool (MC can answer it) | `--model` | usage figures in the stream; window figures from the existing MC parsers |
| Codex CLI | 0.180.0 | `codex app-server` (experimental JSON-RPC over stdio, with a daemon and proxy); `generate-json-schema` produced 335 typed messages; also `codex exec --json` | Server-to-client requests: `CommandExecutionRequestApproval`, `FileChangeRequestApproval`, `ApplyPatchApproval`, `PermissionsRequestApproval`, `McpServerElicitationRequest` | per thread and per turn (`--model`, `--effort`) | `AccountRateLimitsUpdatedNotification` (a live quota signal) |
| OpenCode | 2.6.7 | `opencode serve` ("v2 API and web server", ran locally on a chosen port; `/doc` serves a web page, and where the API description lives is to be confirmed in Phase 3); `opencode acp` (an ACP server) | through its permission flow (to map in Phase 3) | per session (provider/model) | per provider; MC already tracks caps |
| Antigravity (`agy`) | 1.6.5 | no machine mode found in `--help`; ACP status unknown | unknown | unknown | MC's existing parsers |
| Gemini CLI | not installed | ACP agent (Gemini was ACP's first agent) | via ACP | via ACP | unknown |

Other local checks:
- `node:sqlite` is available in Node v24.18.0 (`DatabaseSync`), so storage needs no new runtime dependency.
- `python` is 3.12.

## Provider terms (summary; not legal advice)

- **Anthropic.** Unless Anthropic has approved it beforehand, a third-party product may not offer claude.ai login or plan rate limits, including agents built on the Claude Agent SDK. Products are directed to API keys or cloud providers (Bedrock, Vertex, Foundry). Using your own subscription in the unmodified Claude Code is fine. Sources: secondary reports quoting Anthropic's Agent SDK documentation and a Feb 2026 clarification; a June 2026 help-centre note says SDK and `claude -p` usage still draws on subscription limits. **We have not read the primary Anthropic page yet; read it before Phase 3.**
- **OpenAI (Codex).** The *Sign in with ChatGPT* terms cover apps that developers build. Such an app must use its own name, must obtain tokens only through OpenAI's supported sign-in, and must not pool or share plan usage. The Codex app-server docs describe exactly this kind of integration: auth, history, approvals and streamed events.
- **OpenCode.** It uses the user's own provider keys or logins; no extra restriction was found.
- **Gemini / Antigravity.** Not yet researched; to do before Phase 6.

## Consequences for the plan

**Decided 2026-12-29 (user): MC starts each tool's installed CLI, the way T3 Code does, and never runs a subscription sign-in.** API keys stay supported: the user can add them in MC (OS keychain), and MC passes them to the CLI process for that run only. Observed: T3 Code runs the installed `claude.exe` as a child (`CLAUDE_CODE_ENTRYPOINT=t3-code`, no key variables). If a CLI isn't signed in, MC shows how to sign in in its own terminal. The terms risk for subscription use is the same as T3's: re-check before each release. The proposal below is superseded where it disagrees.

Earlier proposal, kept for the record:

1. **Claude subscription = connected Claude Code only.**
   - You run Claude Code yourself, and it calls MC's MCP tools (`team_plan`, `delegate`, and the rest).
   - When MC itself runs a Claude agent, it uses an **API key**, Bedrock or Vertex, never a claude.ai login.
   - The router treats "Claude · subscription" as available *only* to the connected coordinator session.
2. **Codex moves up to Phase 3.** The app-server has typed approvals, thread and turn control, and a live rate-limit signal: the richest engine. Using a ChatGPT login there follows OpenAI's sign-in terms (the app shows its own name and never shares plan usage).
3. **OpenCode in Phase 3** through `opencode serve`. ACP (`opencode acp`) is a fallback and a test bed for the ACP adapter.
4. **The Claude engine (Agent SDK) in Phase 3 runs with API keys only.** Its approval bridge uses `--permission-prompt-tool` pointing at MC's MCP approval tool.

## Sources
- https://github.com/nightly-labs/openbot/blob/main/docs/provider-terms.md
- https://gigazine.net/gsc_news/en/20260220-anthropic-third-party-block/
- https://autonomee.ai/blog/claude-code-terms-of-service-explained/
- https://openai.com/policies/sign-in-with-chatgpt-terms/
- https://developers.openai.com/codex/app-server
- https://developers.openai.com/codex/auth
- https://agentclientprotocol.com/get-started/agents.md
- https://zed.dev/acp
