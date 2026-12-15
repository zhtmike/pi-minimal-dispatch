# AGENTS.md

Guidance for AI agents working in this repository.

## What this is

`pi-minimal-dispatch` is a [pi](https://pi.dev) extension (pi ≥ 1.8.0) with a
deliberately small surface: two tools (`dispatch`, `lanes`), one manifest
format, one derivation core. Read [README.md](README.md) first, then
[docs/api.md](docs/api.md) — together they are the user-facing contract.
When code and docs disagree, that is a bug in one of
them; fix the disagreement, not just the code. The tool schemas in
`src/index.ts` are the model-facing half of the same contract — keep the
three in sync in the same change. Schemas carry constraints, docs/api.md
carries mechanics and recipes — schema prose never duplicates the reference.

Descriptions stay minimal: purpose, workflow skeleton, semantics the
parameter names and enums don't already carry, and warnings no code can
enforce — nothing else. A rule a runtime error already restates is a
defect, not a constraint: mechanics are code first (validation errors that
name the fix, `[next: …]` hints chaining the next action, self-labeling
outputs) and docs second — the calling model reads only schemas and runtime
messages, so model-facing knowledge never lands in docs alone. Schema
tokens ride every request of every session, paid even when no wave is ever
dispatched — an edit that grows a description past that core is a defect.
Usage policy — when to fan out, tiering taste — is the installer's layer:
schemas stay policy-free, and README ships a drop-in policy block to copy
and adapt.

## Layout

- `src/index.ts` — tool definitions, detached spawning, wait/kill/collect/release actions, statusbar + `/lanes`
- `src/config.ts` — configuration: defaults, user/project file merge, validation
- `src/events.ts` — typed lane event-stream parsing (`pi --mode json` JSONL)
- `src/derive.ts` — manifest registry, process liveness, state derivation; pure Node builtins, importable without the pi host
- `src/format.ts` — presentation formatters shared by tool, command, and statusbar
- `src/lane.ts` — the lane contract: slug/brief/tools validation, executable
  resolution, spawn argv, kill-target selection, `lanes` action params, `/lanes`
  arg parsing + completions; pure Node builtins, importable without the pi host
- `docs/` — `api.md` (tool reference), `design.md` (positioning, mechanics, non-goals)
- `tests/*.test.ts` — plain `node` scripts, no framework, covering the pure cores (config, derive, format, lane, release)

## Working rules

- Keep the surface minimal: a new option, state, or action must justify itself
  against the README's contract or be cut. No queueing, no steering, no fleet
  UI — those are non-goals by design (the statusbar line — running/idle/
  overdue/failed badges, lone-lane telemetry — the three-form `/lanes`
  inspector with capability-gated linked paths, and the expandable collect
  block are the deliberate extent of the UI).
- Fail fast, never silently fall back: validation happens at the tool boundary
  (slugs, brief paths, resumes, deadlines); a lane's failure becomes a visible state,
  not a swallowed error; a refusal names its fix — the exact call or config
  change that unblocks.
- Detached spawns must stay detached: lanes outlive the dispatcher, deadlines
  hold parentless via the `timeout` wrapper, and a reused PID is never
  signaled (start-time guard in `pidAlive`).
- Tabs for indentation; WHY-comments only, two lines max; no PR/issue
  citations in comments.
- Every behavior change ships with a unit test in the same change; run all
  `tests/*.test.ts` before declaring done.

## Testing

```bash
node tests/config.test.ts     # must pass; cheap CPU, no model calls
node tests/derive.test.ts     # must pass
node tests/format.test.ts     # must pass
node tests/lane.test.ts       # must pass
node tests/release.test.ts    # must pass
```

The pi host API surface used here — from `@earendil-works/pi-coding-agent`:
`defineTool`, `getMarkdownTheme`, the `ExtensionAPI`/`AgentToolResult`
types; on `ExtensionAPI`: `registerTool`, `registerCommand`, `appendUsage`, `session_start`/
`session_shutdown`, `ctx.ui.setStatus`/`notify`; `Type` from `typebox`;
`getCapabilities`/`hyperlink`/`Markdown`/
`Text` from `pi-tui`; plus a local `stringEnum` helper in place of pi-ai's — is
verified against the installed pi package;
check a current pi checkout before changing imports.
