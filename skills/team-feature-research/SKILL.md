---
name: team-feature-research
description: Research a brand-new capability (e.g. 3D modeling, e-signature, OCR, maps, video) across the whole market of tools, libraries, SaaS, standards and approaches, independent of the current codebase, then fit a shortlist to the project's stack. Use when asked for deep research, a tool or vendor survey, build-vs-buy, or "what exists for X" before a new feature. Not for tracing existing code (use team-scout).
---

# Team Feature Research

Find everything credible that could deliver a new capability, compare it honestly, and only then ask how it fits this project. Research is read-only and authorizes no implementation, purchase, sign-up or publication.

## Ground rules

- **Market first, codebase second.** Do not narrow the search to what the project already uses. Survey the landscape in Phases 2–3 without looking at the codebase; read the codebase only in Phase 4.
- **Evidence over memory.** Every tool claim (licence, price, version, last release, format support, platform) needs a primary source: official docs, pricing page, repository, release notes, standard body. Record the URL and the date checked. Mark anything unsourced as *unverified*. Knowledge from training data is a lead, not a finding.
- **Privacy.** Web searches and external tools get only generic capability terms ("IFC viewer web open source"). Never send project names, internal code, customer data, credentials or unreleased plans outside.
- **No fabrication.** If a fact (price, limit, benchmark) is not published, say "not published" and how to obtain it (trial, sales contact, prototype).
- **Use what the host offers.** Use web search/fetch tools; when the host has a deep-research skill or parallel subagents, use them for the Phase 3 sweep (one subagent per category). When there is no web access, stop after Phase 1 and say so instead of answering from memory.

## Phase 1 — Frame the capability

1. Restate the request as user outcomes and break it into concrete capabilities. Example for "3D modeling": view models in the browser, author/edit models, convert 2D drawings to 3D, import/export BIM (IFC) and mesh formats (glTF, OBJ, FBX), extract quantities/BOQ, clash detection, annotations and issues (BCF), collaboration and versioning, mobile/AR, AI generation.
2. Mark each capability **must / should / later** if the user said so; otherwise list it as an open question and research all of them.
3. Note hard constraints you already know (budget, hosting, data residency, offline, languages incl. RTL/Arabic, devices, scale). Unknown constraints become questions in the final report, not blockers.

## Phase 2 — Map the categories

For each capability, list the solution categories that exist, even unlikely ones:

- open-source libraries and engines
- commercial SDKs and embeddable components
- SaaS platforms and APIs (incl. hosted "platform" products)
- desktop/industry tools with integration paths (plug-ins, exports, APIs)
- open standards and file formats the solution must speak
- AI/ML services and models (hosted and self-hosted)
- reference implementations: competitors and adjacent products doing this today
- build-from-scratch on primitives (for comparison)

## Phase 3 — Sweep the market

Per category, find candidates broadly (search engines, awesome-lists, package registries, GitHub topics, standards bodies' implementer lists, analyst/comparison articles, competitor product pages), then verify each serious candidate at its primary source. Aim for breadth first (10–30 candidates across categories), then depth on 5–8 contenders.

For each contender capture:

| Field | What to record |
|---|---|
| What it is | one line, category, capabilities covered |
| Licence / pricing | licence (MIT, Apache, GPL/AGPL, commercial); pricing model and published price or "not published" |
| Health | latest release date, release cadence, maintainer/company, community size; signs of abandonment |
| Fit | formats/standards supported, platforms (web/mobile/server), language/runtime, hosting (self-host vs vendor cloud), data residency |
| Limits | performance/size limits, feature gaps, quotas |
| Risk | lock-in, licence obligations (copyleft, attribution), vendor viability, security/compliance notes |
| Evidence | source URLs + date checked; *unverified* flags |

Look actively for disconfirming evidence (open issues, deprecations, pricing changes, complaints) for every contender you intend to recommend.

## Phase 4 — Fit to this project

Only now read the project: its AGENTS.md/CLAUDE.md, stack, deployment, auth, storage, existing services and UI framework. Use the project's research or scout skill if it has one. For each shortlisted option, state where it would plug in (frontend, backend service, file storage, background jobs, gateway), what new infrastructure it needs, data flow and storage of large files, auth and tenancy, and what existing parts it replaces or duplicates. Keep internal details out of any external lookup made in this phase.

## Phase 5 — Recommend

Deliver, recommendation first:

1. **Summary** — the recommended path and one or two alternatives, each in two sentences, with the main trade-off.
2. **Capability coverage matrix** — capabilities × contenders (full / partial / none / unverified).
3. **Comparison table** — the fields from Phase 3 for the shortlist.
4. **Options** — typically *buy/SaaS*, *open-source self-hosted*, *hybrid*; cost drivers (licence, hosting, effort), time-to-first-value, lock-in and exit path.
5. **Fit and architecture sketch** — where it lives in this project, new components, data flow.
6. **Proof-of-concept plan** — the smallest experiment that would de-risk the top choice: scope, success criteria, sample data, timebox, what to measure.
7. **Risks and open questions** — business decisions needed, unknown prices/limits, legal/licence checks.
8. **Sources** — every URL cited with date checked.

Separate confirmed facts, inferences and opinions. Scale length to the decision; a short request gets a short report. Save the report to a file only when asked, or to `.agents/plans/<KEY>/research.md` when a team-planner plan exists. Hand off to the project's planning or task-creation skill only when the user asks for tickets or a plan.
