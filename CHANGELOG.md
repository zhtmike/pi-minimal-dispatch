# Changelog

## 0.10.2 — 2027-01-01

Three parameter descriptions said more than a schema carries. `tools` held
the role recipes — research, verification, implementation allowlists — and
the taste rule "grant bash/edit/write only with cause"; `mcp` restated the
`assertLaneTools` refusal for an `mcp__server__*` entry with no route;
`waitSec` restated its own `minimum`/`maximum`. Every description token
rides every request of every session, paid even when no wave is ever
dispatched, and the README's "the tool schemas deliberately carry no usage
policy" was false of the package's own schema. The three now read 268 bytes
where they read 656: `tools` states the default, `mcp` the route requirement,
`waitSec` its default. The recipes were already in `docs/api.md`
(`lanes[].tools`) and the README policy block; the refusal still names the
fix on attempt, before the slug claim. No parameter, enum, default, or
refusal moved — every valid call stays valid.

The rest: two file-header comments pointed at `docs/API.md`, which does not
exist on a case-sensitive filesystem — the file is `docs/api.md`. A stray
section header in `derive.ts` labelled `model pin identity` content as
`lane status`; it now sits above the status functions. `docs/api.md`'s
`briefPath` row read as if the package wrote file briefs before the wave
claim — a caller's file exists before the call; only inline briefs are
written, after the claim. `docs/design.md`'s "what can break" list now names
`PI_MINIMAL_DISPATCH_CHILD`, which `docs/api.md` already declared a
cross-package contract.

One test was flaky under load: `waitForTerminal: abort wakes immediately`
asserted a sub-second wake against a 2 s poll, so a scheduler delay past the
1 s bound read as a miss. The poll is now 20 s and the bound 15 s — the wake is
attributable to the abort alone. No runtime change.

The suite itself took 66 s: three liveness fixtures spawned
`sh -c "sleep 30"` over pipes, so the `SIGKILL` meant for `sh` left `sleep`
alive holding the script's stdio until it timed out — 30 s per site, all
wall-clock. The fixtures spawn `sleep` directly with `stdio: "ignore"` and
`npm test` runs in 4.5 s; CONTRIBUTING pins the two-minute budget.

## 0.10.1 — 2026-12-31

A newly created session still saw another session's lanes in `/lanes`. The
footer was already session-scoped, but bare `/lanes` scanned every manifest
in the default workDir: a lone readable wave — its own session's or a dead
or live sibling's — was rendered as the table directly, live-foreign waves
carried no tag in the listing, and completions offered every wave slug.
The scan collapsed ownership to a `priorSession` boolean (dead or
unknown dispatcher) and exposed no way to separate this session's own
waves from another live session's.

Bare `/lanes` now lists only the waves this session owns or has observed
through a `lanes` call; a lone wave defaults to its table only inside that
scope, observed other waves are tagged `(prior session)` or `(other
session)`, and completions follow the same scope. Corrupt manifests remain
listed with their error. Explicit `/lanes <wave>` still resolves any wave
by slug in the default or tracked workDirs for re-adoption, and the `lanes`
tool is unchanged.

## 0.10.0 — 2026-12-28

A dead lane's cause flipped with the clock that read it. `crashed` versus
`deadline` was decided at observation time — `now` past `startedAt +
deadlineSec` meant `deadline` — so a lane OOM-killed a hundred seconds into a
fifteen-minute leash read `failed (crashed)` for the next fourteen minutes and
`failed (deadline)` forever after, on every later `status`, `/lanes` and
`resume`: the one case the distinction exists for. Observed on a four-lane
proving run: `kill -9` on a lane's pi process at t≈100 s (the OOM killer's
signal) derived `crashed` at the time and would have relabelled on every read
past t=900. Now the session file's last write dates the death: pi's leash
dispose aborts the turn into the session — the `Command aborted` tool result
and `stop:aborted` message, written at or after the deadline (the event
stream is unsubscribed first, so the events file stops at the pre-signal
event) — and a killed lane writes nothing after it died, so the cause is
`deadline` iff the session file's mtime is at or after the deadline, else
`crashed` — the same on every read. One documented edge: a lane
whose event loop is blocked at the leash so its dispose writes nothing before
`-k` escalates reads `crashed`, and the opposite corner reads `deadline`: a
lane still alive past its deadline (`overdue`) that then dies abruptly.
`overdue` on a live lane stays observation-based.

A lane resumed from a failure knew nothing about the failure. The forked
context ends in whatever the death left — a `bash` call with no result
after a `kill -9`, a `Command aborted` result after the leash — and pi-ai
repairs that shape for the provider (a synthetic result, dropped `aborted`
turns), so lanes answered their follow-up correctly on every exit path of
the proving run; but none was told its run had died, and the dispatcher had
to restate the interruption in every follow-up brief. `resume` now resolves
the source's failure once and the lane's argv carries one positional message
after the brief — the notice: which lane it continues, that the run ended
`failed:<cause>`, and which tool was in flight when it died. Only a
`crashed` source's `bash` step is warned that its command may outlive the
run — the leash's and kill's dispose killed it — because pi spawns a detached
child for bash alone. pi composes `@file` text and the positional message
into the same first user message, so the lane reads the brief and then the
notice; a settled source adds nothing. The `resume` description now reads as
the normal resume it is — settled or failed, context intact, a
non-destructive fork — and the `dispatch` workflow skeleton names it.

A crashed lane's `err:` line was noise, and its orphaned command was
invisible. pi prints `Warning: No project session found with id '…';
creating a new session with that id.` as the first stderr line of every
fresh lane, and a SIGKILLed lane writes nothing else — so an OOM-killed lane
showed that notice as its `err:` tail, and the reference apologised for it as
"not a fault" instead of removing it. The notice is now dropped from tails,
and a crashed lane with nothing left says `no stderr — the process wrote
nothing before it died (SIGKILL, the OOM killer's signal, leaves none)`. On
the proving run the SIGKILLed lane's `sleep 180` outlived it with ppid 1: pi
runs bash commands detached, in their own session, and only pi's own SIGTERM
dispose kills them, so neither the leash nor `kill` reaches one — a long job
started by an abruptly killed lane kept running with no lane tracking it. The
`[next: …]` hint after `status`/`wait` and `/lanes <wave> <lane>` now name
such a lane — `crashed with bash in flight at death — its command may still
be running untracked; check by hand` — for `bash` alone, the only tool with
a child process, and only on `crashed`, the only death whose dispose never
ran.

## 0.9.3 — 2026-12-18

Two of the four action-bound `lanes` parameters account for every recorded
parameter refusal — 58 across some 3,150 `lanes` calls: `lane` 30 times,
`inlineMaxBytes` 28 — while `waitMode` and `waitSec` never did: their names carry their action, and
the other two carried it neither in their names nor in their descriptions
("Target only these lanes" reads as a wait scope; nothing on `inlineMaxBytes`
said collect). Seventeen of the nineteen audited `lane` slips restated the
whole wave — the list copy-forwarded from `dispatch` — so this was not a
request for scoped waiting. Every refusal named its fix and the caller
re-issued in one turn, at the price of a wasted model turn. Now one table in
`src/lane.ts`, `PARAM_ACTIONS`, is the single source for the validator (which
loops over it with the same messages) and for both parameter descriptions,
which name their actions from it: `Target only these lanes (kill, collect)`
and `inline … (collect only; …)`. A `wait` carrying `lane` is still refused —
two of some eleven hundred recorded waits asked for a lane-scoped wait.

## 0.9.2 — 2026-12-18

A lane that died of a provider error read as a clean finish. pi settles the
agent loop after its auto-retries are exhausted — a wave of 19 lanes on one
model hit the provider's concurrency limit (`429`), each lane retried three
times and gave up, and every one emitted `agent_settled` — and `settled` was
derived from that event alone, whatever the terminal stop reason. Fifteen
dead lanes therefore showed `settled · stop:error`; `wait` in mode `all`,
which promises to wake on any failure, sat on them for ten minutes behind the
four survivors; the footer showed no `failed` badge; and the `collect` hint
read as success — the dispatcher spent four forensic shell calls over the
event streams to learn what the table already held. Now a settle that
follows an `error` stop derives `failed`/`error` with the transcript's own
error message (`429: {"code":"1302",…}`) as its `errTail` — the `.err` file
holds only pi's session notice — so `wait` wakes at the poll cadence, the
footer badges, `collect` marks the artifact `failed:error` with its spend
still booked, and `release` stays available. A lane whose retry recovered (a
later message ends `stop`) is still `settled`. The `[next: …]` hint after
`status`/`wait` now reads the table: a failure behind lanes still running
chains `waitMode: "hold"`; a terminal wave with failures still chains
`collect`, tallying the failed lanes by cause and naming both rerun paths — a
new slug, or `resume` for a lane that had made progress. The `release`
refusal for unconsumed transcripts now says what collecting a failed lane
does — it collects as SUSPECT and books its spend — after a dispatcher
lane-scoped `collect` to the survivors, was refused at `release`, and lost
the failed lanes' spend to a scratch cleanup.

## 0.9.1 — 2026-12-15

The footer is per session. A session starting in a new process adopted every
wave in the default workDir — another session's lanes in its footer — and an
in-process `/new`, `/resume` or `/fork` carried the previous session's
tracked set over, because pi caches the extension factory across session
replacement. Now `session_start` rebuilds the set from the waves the session
itself dispatched (`owner.sid`): a resumed session's live lanes still reach
the footer without a `lanes` call, a new or forked session (a new session id)
inherits nothing, and another session's wave reaches the footer only through
a `lanes` call. A session that tracks nothing also clears the footer text the
last one left — pi clears extension statuses on a session switch in
interactive mode only, so in RPC mode the line stayed for good.

## 0.9.0 — 2026-12-15

**Breaking: the pi floor is 1.8.0; `collect` books each lane's spend into
the consuming session.** A wave of lanes burned real tokens and the
dispatcher's own accounting showed none of it — the footer's cost, session
stats and `/session`'s per-model breakdown counted only the parent's
messages, and a lane's spend lived in its status table until `release`
deleted the wave. pi 1.8.0 added `pi.appendUsage()` for exactly this case:
usage a session's messages do not carry, "such as a subagent's". Now the
first `collect` of a lane hands it one record — the summed tokens and cost
of every assistant message in the lane's stream, in pi-ai's `Usage` shape
with the per-category costs, attributed to the provider/model of the lane's
last assistant message rather than the manifest's pin (a resumed lane
restores its source's model, an unpinned lane runs the default), noted
`<wave>/<lane>` with ` (failed)` when the lane failed — the manifest is
gone after release, so the entry is what remains. A resumed lane's stream
holds only its follow-up's turns, so its record is that spend; the
source's was recorded when the source was collected. The record lands in
the session that collects, so cost follows the artifact: a wave nobody
collects costs its dispatcher nothing, and a later session adopting a wave
records only lanes not yet collected. Exactly once per lane, keyed on the
artifact's existence — the marker `release` already reads — so
re-collects, `lane`-filtered subsets and adoption add nothing twice; a
lane that never answered or reported no usage records nothing. Failed
lanes record: the money was spent. Two live sessions collecting one wave
at the same moment each record their own copy — no lock; that race needs
two dispatchers on one wave. pi shows no transcript line for a usage
entry (only cache warming gets a notice); the footer total simply moves.
The lane's `Usage` fold now carries `totalTokens` and the cost categories
it used to drop; the status table's `$` figure is unchanged
(`cost.total`).

`appendUsage` does not exist on pi 1.7.0, so the floor moves to 1.8.0: the
extension refuses to load on an older host, naming the requirement — at
load, not at a collect after lanes have run (pi skips a throwing
extension and keeps running). CI typechecks against 1.8.0; the
`compat-latest-pi` canary stays.

## 0.8.0 — 2026-12-10

**A lane's model pin must be one of the dispatching session's scoped
models.** `lanes[].model` and config `defaultLaneModel` used to reach pi as
`--model`, which pi resolves against its whole catalogue — `enabledModels`
scopes startup selection and Ctrl+P cycling, never `--model`. So a dispatch
could pin a model the user never enabled (observed: `deepseek-v4-pro`
against an `enabledModels` list holding only `zai/glm-5.4`,
`zai/glm-5.3-flash`, `deepseek/deepseek-flash`). Now every effective pin
must resolve inside the dispatching session's scoped models — `--models` at
startup, else the `enabledModels` setting — or the wave refuses before its
slug is claimed: nothing spawns, and the refusal names the lane, the pin,
the allowed `provider/id`s (first 10) and the fix. Matching is exact and
case-insensitive (no fuzzy, no globs): `provider/id` first, then a bare id
on one provider, literal text before a `:thinking` suffix; a match
canonicalises the pin to `provider/id` in the manifest and binds
the spawn to that provider (`--provider`), so pi's catalogue-wide provider
split cannot land on another provider's model; a `:thinking` suffix that was
stripped is promoted to the lane's `thinking` pin, leaving the `--model` text
suffix-free, which a literal `:level` id in the catalogue could otherwise
capture. An
ambiguous bare id names its candidates. No scoping configured (empty
`ctx.scopedModels`) keeps every available model allowed, as pi defines; a
resumed lane that pins nothing is exempt — pi restores its source's model.
`defaultLaneModel` is validated like any pin, and its refusal names the key
and both config files. The default-model cap compares the canonical pin
literal-first (an id may itself end in a level word): a bare pin that
resolved to another provider's same-id model stops counting. A pin that was
accepted before can now be refused. The dispatch result line and the
statusbar's lone-lane telemetry name the effective model and thinking level
(a level alone renders as `default think:<level>`; the status table and
inspector already did).

## 0.7.1 — 2026-12-04

**`defaultLaneModel` — the model a lane runs on when it pins none.** A new
config key (user or project `pi-minimal-dispatch.json`, unset by default)
holds the pin a lane spawns with when it omits `lanes[].model` — the
parameter's own syntax, `id` with an optional `:thinking` suffix. The
effective pin (the lane's own, else the key) is what the lane spawns with,
what the manifest records, and what `maxDefaultLanes` counts: with the key
on a non-default model, an unpinned lane stops counting against the cap. A
lane that `resume`s a session without a pin is not covered — it continues
on its source session's model, as before. Unset, an omitted pin still runs
pi's configured default model. The value is not validated at dispatch: an
unknown id fails the lane at startup with pi's `Model "…" not found`, as an
explicit pin would.

## 0.7.0 — 2026-12-03

**Breaking: the pi floor is 1.7.0; the lane protocol persists sessions.**
Every lane now runs `--mode json --session-dir <workDir>/<wave>-sessions
--session-id <name> -ns` instead of `--no-session` — its session lands in
the wave's own directory, under its slug, and `release` deletes that
directory with the wave. A lane's name is its pi session id, so wave and
lane slugs must now start **and end** alphanumeric (`foo-` is refused at
the tool boundary — pi rejects the id otherwise); pi's one-line
session-creation notice opens every fresh lane's `.err` and is not a fault.
The floor buys the fixes a continued session
depends on: failed session writes no longer leave entries that point at
missing parents (1.5.0), aborted tool batches no longer leave calls without
a result, and a model-restore failure is reported in every mode (1.6.0).
CI typechecks against 1.7.0 (the `compat-latest-pi` canary stays); users
below it run `pi update`.

**`lanes[].resume` — continue a terminal lane from its persisted session.**
A new wave's lane with `resume: "<wave>/<lane>"` forks that lane's session
(`--fork`): the source lane's record, events and session stay untouched, the
continued lane is an ordinary lane record of the new wave, and its brief is
the follow-up prompt. `tools` is whatever the call passes; `model` omitted
restores the source session's model, and a resumed lane without `model`
counts as pinned to its source's for `maxDefaultLanes`. Refusals name their
fix before anything spawns: a malformed value, an unknown wave or lane, a
source still running (wait or kill first — a follow-up to a live lane is
steering), no session file or several, a session recorded in another cwd.
Resume before releasing the source wave; `/lanes <wave> <lane>` shows a
continued lane's `resumes:` source and every spawned lane's `session:` path —
`pi --session-dir <workDir>/<wave>-sessions --session <lane>` continues a
lane by hand in the TUI. `lanes.lane` no longer wraps a bare string: pi
coerces it into an array before the tool runs (≥ 1.5.0), and a non-array is
refused.

**The statusbar adopts the default workDir's waves at session start.** A
session reopened in a new process (`pi --session`, `/resume` after an exit)
now sees its live lanes in the footer without a `lanes` call — the same
adoption bare `/lanes` already performs. An invalid config file surfaces
at session start as well as at the next tool call.

## 0.6.0 — 2026-11-22

**Breaking: the default lane is offline — `mcp` now defaults to `false`.**
Every lane spawns with `--no-mcp` unless it opts in with `mcp: true`; the
MCP-route refusal (`tools` naming neither `codemode` nor `tool_search`) fires
only on that explicit opt-in, and its remedy line names `drop mcp:true` instead
of `mcp:false`. Calls that passed `mcp: false` explicitly are unaffected; calls
that relied on the old enabled-by-default behavior must now pass `mcp: true`.
The default lane's connected-server dead weight goes away, and the schema
description carries the opt-in contract (route tools, the `mcp__` scope caveat).

**Inline briefs.** Each lane accepts `brief` (string) as an exclusive
alternative to `briefPath` — exactly one is required, and the validation error
names both params. Inline content is written to
`<workDir>/<wave>-<name>-brief.md` after every lane validates and after the
atomic slug claim — a claimed-slug re-dispatch refuses before any file is
touched, and a failed write rolls the claim back (nothing spawned, slug
freed) — and the manifest records the written
path as `briefPath`, so spawn, collect, and release treat every lane alike.
The bash-fence check (`assertBriefTools`) reads inline content the same as
brief files.

**`waitSec` outside `wait` is refused.** The last silent-ignore carve-out in
the action×parameter boundary is gone: `waitSec` paired with any non-`wait`
action throws, naming the action that accepts it, exactly like
`lane`/`waitMode`/`inlineMaxBytes` already did. The `waitSec` schema description
drops its "wait action only" prefix — the error teaches it.

**Unknown-wave refusals enumerate live waves.** The refusal now lists the
sibling wave slugs found in the workDir (or `no live waves` when there are
none), so the caller no longer needs an `ls` round-trip to find the wave it
meant.

**Schema text tightened.** The `dispatch` description carries the
brief-or-file contract and the shared-workDir caution; `tools` gains a
write-capable example set; `noExtensions` and `workDir` descriptions reworded.
README's when-to-dispatch policy block goes stance-neutral on implementation
dispatch, adds a tiering recipe and the `pi --list-models` pointer, and the
child-marker (`PI_MINIMAL_DISPATCH_CHILD=1`) is documented in api.md as part
of the lane protocol — renaming it is a breaking change.

**Ease-of-use hardening.** Every refusal names its fix, and the role shapes are first-class:

- `status` chains the `[next: … collect …]` hint once every lane is terminal —
  the same gate `wait` uses — so the peek no longer dead-ends the
  dispatch → collect → release loop.
- Collect refusals name the unblocking call: a still-running lane points at
  `lanes(wave='<wave>', action='wait') until terminal, then re-collect`; a
  never-spawned lane reads `no artifact to collect`.
- The brief recipe states the deliverable: the `dispatch` description and
  README's policy block say the lane's final message is its deliverable.
- `tools` carries three role shapes — research+web (`mcp: true` + `codemode`),
  verification (`bash` for tests, no edits), implementation
  (`bash,edit,write`) — in the schema, api.md, and README alike; the
  `model` description points at `pi --list-models`.
- README's policy block names the covering tests in the brief (an unscoped
  full suite eats the lane's own deadline) and offers the session-id
  parking fallback; api.md's `workDir` row states its resolution base.
- `waveSlugsIn` sorts its listing — unknown-wave refusals and the
  default-model cap census are stable across calls.
- Error precision: the slug refusal spells out kebab-case (a leading `-`
  was never valid); the executable-not-found refusal names the failing
  config key (`timeoutBin`/`piBin`) instead of listing both; an inline-brief
  write failure notes the rollback (nothing spawned, slug freed).

## 0.5.6 — 2026-11-21

The statusbar line self-labels inside brackets — `[lanes: …]` — matching
pi-kit's `[pi-kit: …]`; pi renders every extension's status on one
space-joined line with keys hidden, so each package's segment now brackets
itself and reads apart from its neighbors.

## 0.5.5 — 2026-11-21

Lane-liveness start token fix, plus a configurable default-model lane cap.

**Start token.** Incident (2026-11-20, WSL2): a wave's five lanes were reported
`failed (crashed)` while every lane process was alive and streaming —
`ps -o lstart=` renders *now minus process age*, so a wall-clock step (WSL
sync, NTP) between capture at spawn and a later probe shifts the rendered
string of a **running** pid (observed 23:01:40 → 23:02:00) and every live
lane reads dead. The same check governs wave ownership (`kill`/`release`
guards) and the batched probe. The token is now uptime-based on Linux:
`processStartId(pid)` reads `/proc/<pid>/stat` field 22 (clock ticks since
boot; fields counted after the last `)` — comm may contain spaces); macOS
keeps `ps -o lstart=`. Capture (spawn), probe (`pidAlive`), and the batch
(`startIdBatch`, a `/proc` loop on Linux — no subprocess) all go through it;
empty string still means dead/unreadable, never an exception. Migration: the
recorded token changes kind on Linux (digits, not a date) — old manifests'
`lstart` strings never match after the upgrade. On WSL they already
mismatched (the bug); on clock-stable Linux only in-flight waves at upgrade
time are affected, reading `failed (crashed)` once. Requirements updated
(README/CONTRIBUTING/design.md): `ps -o lstart=` is a macOS requirement;
Linux reads `/proc` directly.

**`maxDefaultLanes`.** New config key: refuse a dispatch when lanes resolving
to pi's configured default model — live in the target workDir plus the new
wave — would exceed N; the refusal names the lanes and runs before the wave
slug is claimed, so nothing spawns and no manifest is left behind. Unset
(default): no cap; settable at either config layer (the census is per-workDir,
so a project value affects only that project's dispatches). A pin resolves to
the default model when omitted, or when it equals `provider/model` with its
`:level` suffix stripped (bare ids compare against `defaultModel`; with either
setting unset, explicit pins never count — matching pi's own suffix grammar,
where an invalid suffix stays part of the id). The census counts live lanes
(pid alive by start token, transcript not settled) across every
`*-manifest.json` in the workDir — a dead dispatcher's lanes still count, a
settled-but-unreleased wave does not.

## 0.5.4 — 2026-11-13

Prompt-as-code release: the model-facing schema prose shrinks to its irreducible
core, and the workflow guidance it shed moves onto the tool's own runtime
surfaces — validation errors already named their fixes, and results now chain
the next action. Schema tokens ride every request of every session, paid even
when no wave is ever dispatched, so description bulk is a per-request tax on
every conversation that loads the extension.

- **`wait` and `collect` results chain `[next: …]` hints, gated on the next
  action being unblocked.** A wait that leaves every lane terminal appends
  the collect hint; a collect after which release is unblocked — every lane
  terminal and no unconsumed transcript anywhere in the wave, plus the
  ownership guard release itself applies, its own preconditions rather than
  the call's scope, so a `lane`-filtered subset collect does not chain a
  refusing release — appends the release hint,
  naming that release deletes the artifacts too. Guidance arrives
  just-in-time — exactly when the next action unblocks — instead of as
  static prose paid on every request.
- **Descriptions minimized to the irreducible core** (schema prose roughly
  halved, ≈1080 → ≈460 tokens): purpose, workflow skeleton, semantics the
  parameter names and enums don't already carry, and warnings no code can
  enforce. Everything dropped is enforced by a refusal that names the fix
  (slug rules, tools syntax, action×param compatibility, release
  preconditions, wave discovery) or self-labeled in the outputs (status
  fields, suspect flags).
- **AGENTS.md pins the contract** so it cannot regress: mechanics are code
  first (errors that name the fix, `[next: …]` hints, self-labeling outputs)
  and docs second; the calling model reads only schemas and runtime messages,
  so model-facing knowledge never lands in docs alone; an edit that grows a
  description past that core is a defect.
- **README gains a drop-in when-to-dispatch policy block.** Usage policy
  (fan out vs. stay in-session) is the consumer's instruction layer, not the
  package's schema — the quick-start now ships a copyable block so the
  judgment is portable without re-widening the descriptions.

## 0.5.3 — 2026-11-13

Description-and-docs release, no behavior change. The usage rules that are true
wherever the tool runs move onto the tool's own agent-facing surfaces — description
text ships and versions with the behavior it describes, so it cannot drift the way
guidance payloads do.

- **`dispatch` gains the brief-parking rule.** Briefs are written before the wave
  is claimed and the workDir is shared across concurrent sessions in the same
  directory, so brief paths at the workDir root collide — park each session's briefs
  under its own subdirectory (e.g. `.pi/work/s/<session-id>/`).
- **`lanes` gains the hand-sweep caution.** Never hand-delete workDir contents
  while a lane can still be running — the manifest is the only re-adopt record;
  consume waves instead (collect, then release). Worded as the agent discipline
  complementing the human escape hatch, not its rival.
- **`lanes[].thinking` closes its truth-table corner.** Omitted resolves the
  model's `:level` suffix if present, else pi's configured default thinking level —
  the model row already stated its own omitted-default, so a lane pinning only a
  model now has both facts on the params themselves.
- README's quick-start example moves to a session-subdir briefPath so the package's
  front door follows its own guidance.

## 0.5.2 — 2026-11-11

Bugfix release, no contract movement.

- **Fixed: incremental derivation misread transcripts containing non-ASCII
  bytes as corrupt.** `parseEventsTail` reported its consumed position in
  UTF-16 string units while the derivation cache resumed reads at byte
  offsets — one multi-byte character (typically the brief's text echoed in
  the user-message event) made the resume point drift into the middle of a
  line, so a healthy, fully-parseable stream derived as `failed · crashed`
  with a bogus `corrupt event line N` naming a fragment of the brief. The
  drift was deterministic and never healed (the poisoned cache entry kept
  its offset), and a killed lane still showed `crashed` instead of `killed`
  because the parse error fired before the tombstone could. `consumed` is
  now returned as bytes, per its documented contract; a statusbar tick or
  `wait` poll on such a stream now derives the lane's true state.

## 0.5.1 — 2026-11-11

Performance and hardening — no contract movement: every tool call,
manifest, and config valid on 0.5.0 keeps its meaning.

- **Derivation is incremental.** Transcripts are stat-gated and parsed from
  the last confirmed byte (append-only JSONL; a torn trailing line is held
  back until complete), and one batched `ps` per derivation sweep replaces
  one synchronous subprocess per alive lane. The statusbar tick and `wait`
  polls drop from a full re-read of every transcript plus k `ps` spawns per
  tick to one stat per unchanged lane, one tail-read per grown one, and one
  `ps` for the whole sweep — settled and tombstoned lanes are not probed at
  all, so an unreleased finished wave costs a handful of stats per tick.
- **The kill leash watches the process group, not the `timeout` leader.** A
  TERM-immune group member can no longer outlive the grace while the leader
  dies on the SIGTERM and the escalation never fires; and a cancelled kill
  escalates to SIGKILL at once — cancellation stops the waiting, never the
  kill.
- **The manifest publishes atomically** (the `wx` claim stays the lock; the
  content lands by rename), and reading an empty claimed manifest names the
  mid-publish window instead of a raw `SyntaxError`. A corrupt transcript
  line fails soft per lane — the lane derives `failed`/`crashed` with the
  parse error in its err tail, and kill, collect, and release keep working
  for the wave (collect writes an empty suspect artifact, so the wave stays
  releasable).
- **`.err` tails are bounded**: a tail read of the last 8 KiB, last 5 lines,
  each line width-capped — a crash loop can no longer push unbounded bytes
  into every status table.
- A complete final JSONL line that merely lacks its newline is now kept (a
  writer caught between payload and newline); a torn one is still skipped.

## 0.5.0 — 2026-11-10

- The package now publishes as `@zhtmike/pi-minimal-dispatch`; install
  with `pi install npm:@zhtmike/pi-minimal-dispatch`. The unscoped
  `pi-minimal-dispatch` will be deprecated in favor of the new name — the
  move is registry identity only: behavior, config files
  (`pi-minimal-dispatch.json` at both levels), and the tool surface are
  unchanged.
- The README tagline and package description dropped their slogan
  fragments; they now state only what the package is.

## 0.4.2 — 2026-11-09

- `wait` no longer sits blind on a failed lane: the default wake condition
  is now every-lane-settled **or any-lane-failed** (surfaced at the poll
  cadence), where it previously held until every lane was terminal or
  `waitSec` ran out. `waitMode` gains `hold` — block until every lane is
  terminal, sitting out an already-known failure while the siblings finish
  — because failure is sticky (tombstoned kills, PID-death crashes): without
  it, a wave that lost a lane mid-run had no blocking call left. Failure
  stays the dispatcher's decision: observation never signals, `hold` /
  `kill` / redispatch are the primitives.

## 0.4.1 — 2026-11-04

Polish, no contract movement — every tool call, manifest, and config
valid on 0.4.0 keeps its meaning.

- Lanes became self-sufficient: the three remedy-less refusals name
  their fix (a claimed wave slug — status shows it, release frees it
  once settled and collected, else a new slug; an unknown wave —
  `ls <workDir>/*-manifest.json`; a missing timeoutBin/piBin — install
  it, or point the config key at its PATH-visible name), `dispatch`
  output ends with the blocking call that replaces polling
  (`[next: lanes(wave=…, action='wait')]`) and its description says
  wait-first (it said "Then poll with the lanes tool"), and schema
  prose duplicating docs/api.md mechanics — the leash argv, the
  tail-diagnosis recipe, the kill-grace detail, the bash scratch-dir
  recipe — left the always-on descriptions (constraints kept;
  5,239 → 4,766 description chars on every call).
- Bare `/lanes` renders the lone wave's table when exactly one readable
  wave is in scope (prior-session waves included — any session may
  re-adopt); zero, corrupt-alone, or many waves keep the listing.
  Completions advance one level per apply: runs collapse, leading
  blanks trim, and wave values carry the trailing separator, so an
  applied completion lands at lane position instead of stranding the
  argument at neither level. api.md states the Tab trigger model —
  pi routes forced Tab after a space to file-path completion, so
  completions fire on typing; Esc-then-letter recovers from a forced
  file list.
- AGENTS.md (contributor-facing): lists src/lane.ts in the layout and
  the actual host-API surface, and codifies the two conventions the
  code now holds — a refusal names its fix, and schemas carry
  constraints while docs/api.md carries mechanics and recipes.

## 0.4.0 — 2026-11-03

Five changes, one theme: the TUI finally shows what the lanes are doing,
and the `lanes` tool gained surgical targeting. LLM-facing surfaces stay
call-compatible — v0.3.4 tool calls and manifests keep their meaning.

- `kill` and `collect` accept `lane: [names]` to target a subset (untargeted
  lanes untouched); `wait` accepts `waitMode: "any"` to return at the first
  terminal lane; a parameter its action does not accept is rejected, never
  silently ignored.
- `collect` accepts `inlineMaxBytes` to inline each non-suspect artifact in
  the text output (fence sized to the content's longest fence run, truncation
  at the last complete character), and suspect lanes carry their cause —
  `[SUSPECT: failed:deadline]` in the line, `suspectCause` in structured
  output.
- The statusbar footer no longer hides failures: an unreleased failed wave
  keeps the footer (and its poll tick) alive — `lanes: 2 running ·
  1 failed (deadline) · 1 settled`; a lane silent for ≥ 60s badges
  `(1 idle 75s)`; a lane past its deadline badges `(1 overdue)`; a lone
  running lane shows micro-telemetry — `lanes [survey/docs]: running
  (turn 3 · bash · last 12s)` — from the new additive `inflightTool` on
  status payloads.
- `/lanes` is a three-form inspector: bare `/lanes` lists every wave (the
  default workDir plus this session's tracked workDirs, `(prior session)`
  tags, corrupt manifests listed with their error), `/lanes <wave>` prints
  the table under a wall-clock and token/cost header, and
  `/lanes <wave> <lane>` inspects a single lane — trace, artifact, or
  failure — with clickable transcript/`.err` links (OSC 8, capability-gated
  via pi's own probe). Two-level completion on wave then lane slugs.
- A `collect` result in the TUI expands (ctrl+o / click) to markdown-render
  each lane's artifact from an execute-time snapshot (16 kB per lane) —
  honest after `release` deletes the files, zero model cost (`details`
  never reaches the model; persisted in the session transcript).
- Docs restructure: README is the overview layer; reference detail lives in
  docs/api.md (new "Status bar & `/lanes`" section).

## 0.3.4 — 2026-11-03

- pi 1.5.0 compatibility, typecheck-tier only. pi-ai 1.5.0 stopped re-exporting
  TypeBox, and its `StringEnum` now returns a pi-schema `Schema<T>` whose static
  type TypeBox inference — the parameter typing `defineTool` derives — collapses
  to `unknown`; the CI canary typechecking against bare `@earendil-works/pi-ai@latest`
  failed with `has no exported member 'Type'`. `Type` now imports from `typebox`,
  pi's documented import for new code, mapped by the extension loader on both the
  1.4.0 floor and 1.5.0; `stringEnum` is a local `Type.Unsafe` helper emitting the
  same `{ type: "string", enum: [...] }` schema with the literal-union typing kept.
  Runtime was never broken — pi's loader maps the old `@earendil-works/pi-ai`
  import to its compat entry, and 0.3.3 loads and registers its tools under 1.5.0
  unchanged — so this is a canary-green release, not a runtime fix: typechecked
  against both the 1.4.0 floor and 1.5.0, unit suites pass.

## 0.3.3 — 2026-10-28

- A failed lane's work is no longer destroyed with it: `release` refuses while
  a spawned lane's events file (pi's documented JSON event stream — the full
  transcript, every assistant message and tool result) exists without its
  collect artifact — an unconsumed transcript; `collect` first, and a human
  may always delete by hand. Keyed on events presence, so a partially deleted
  wave stays releasable, and a lane that never spawned (which `collect`
  refuses) never blocks. docs/api.md gains "Recovering partial work": salvage
  is a reader lane over the events file or a hand grep — `collect`'s artifact
  for a failed lane is the last assistant message only. The `thinking` pin is
  documented as clamped to the model's capabilities (status reports the
  actual level).
- The missing-brief refusal at dispatch names resolved paths and the
  parallel-batch remedy: a brief written in the same tool-call batch as the
  dispatch can still be in flight — re-run the same dispatch after the write
  returns (root cause observed in the wild: write+dispatch issued as parallel
  tool calls; the existence check raced the write). The `tools` guidance now
  says bash can write anywhere the dispatcher can — don't grant it to
  read-only lanes in a shared checkout.

## 0.3.2 — 2026-10-27

- Wave cleanup became a tool boundary: the manifest records the dispatcher's
  owner identity (session id, pid, host, `ps` start-time, captured before the
  slug claim), and on that record `kill` refuses a wave owned by a live
  foreign session while the new `lanes action=release` replaces hand-deletion
  — it deletes exactly the wave's manifest-enumerated files plus its collect
  artifacts and the manifest, refusing unsettled, foreign-owned, and
  unattributable waves (pre-owner manifests fail closed; every refusal names
  the human override). Concurrent sessions sharing a workDir no longer risk
  each other's state through `rm` and prefix globs.
- `dispatch` fails a lane early whose brief carries a fenced
  `bash`/`sh`/`shell`/`zsh` block while its `tools` grants no `bash` — the
  mismatch used to surface only mid-run, after the dispatcher stopped
  looking. Quoted output in a `text` fence never demands `bash`.
- `tests/prove.sh` is gone: a live run bills models, and nothing scripted
  replaces it.

## 0.3.1 — 2026-10-26

- Status tags never go silent: an assistant `message_start` reveals the
  answering model the moment generation begins (pi builds the message with
  the model id at start), so a lane that pins no model shows its identity
  before the first answer; and a lane still pre-generation that pins neither
  `model` nor `thinking` renders `[default]` instead of no tag — omitted pins
  inherit pi's configured default, which is worth saying out loud rather
  than reading as "no model / broken". `message_start` is additive: it
  carries no thinking level, so a pinned level stands until the first
  `message_end` confirms or replaces it.

## 0.3.0 — 2026-10-26

- `dispatch` lanes accept `thinking` — pin a lane's thinking level
  (`off`…`max`, pi's `--thinking` vocabulary) independently of `model`.
  Precedence mirrors pi: an explicit `thinking` wins over any `id:thinking`
  suffix on `model`; the pinned level shows in status tags until the lane's
  first answer.
- CI/CD: GitHub Actions `Tests` (zero-install unit tests on the exact node
  floor, host-API typecheck against pi 1.4.0, latest-pi canary) and
  `Release` (tag-driven, guarded, `npm publish --provenance` via OIDC
  trusted publishing). The repo stays dependency-free — CI toolchains
  install ephemerally.

## 0.2.1 — 2026-10-26

- Status lines (`lanes` status/wait, `/lanes`) tag each lane with its model:
  `[short-id think:level]` after the name — provider prefix dropped, thinking
  level only when set. The tag shows the actual model from the lane's last
  assistant message, falling back to the pinned value until the first answer;
  `LaneStatus` carries `model`/`thinkingLevel` (full ids) for structured
  consumers.
- `dispatch`'s `model` param documents pi's `id:thinking` suffix
  (e.g. `zai/glm-4.6:high`), which the tag renders split off the id.

## 0.2.0 — 2026-10-23

Requires pi ≥ 1.4.0 (the MCP reach rules the validator encodes are pi
1.4.0's documented `--tools` semantics).

- `dispatch` no longer spawns blind MCP lanes: with MCP enabled, a lane whose
  `tools` allowlist names neither `codemode` nor `tool_search` is rejected at
  the tool boundary — pi's `--tools` allowlist replaces the whole selection,
  and a lane never reaches MCP tools through anything else unless the server
  has `direct` exposure (which dispatch cannot know). Pass `codemode`/
  `tool_search` in `tools` or set `mcp: false`.
- `tools` now accepts only a plain allowlist: `+name`/`-name` modifier lists
  (pi applies them to its default selection, silently granting
  `bash`/`edit`/`write`) and empty lists are rejected.
- README and docs/API.md document the reach rule and both reach recipes; the
  `mcp` schema text no longer claims MCP tools "stay reachable" by default.

- `lanes` gained `action: "wait"` (+ `waitSec`, default 300, max 3600):
  holds one call open, re-deriving at the `pollMs` cadence, until every lane
  is terminal — replaces blind sleep-then-status polling (which wakes late
  after settles); times out as a normal status result, honors cancellation.

## 0.1.0 — 2026-10-23

Initial release. Requires pi ≥ 1.3.0 (1.4.0 recommended — see README).

- `dispatch` tool: detached lane spawning (own process group, argv array, no
  shell wrapper) with synchronous brief/slug validation, atomic wave-slug
  claim, per-lane model/deadline/tool allowlist, and a parentless deadline
  leash (`timeout -k`).
- `lanes` tool: stateless status/kill/collect over a wave's manifest + JSON
  event streams — derived state with failure causes, start-time-guarded PID
  liveness, TERM→KILL group kill with tombstones, and suspect-flagged
  artifact collection.
- Safe defaults: lanes run read-only (`read,grep,find,ls`) unless granted
  more via `tools`, never load skills (`-ns`), and never receive the
  `dispatch` tool themselves (child marker).
- Statusbar line and `/lanes` command (TUI/RPC modes).
- Configuration: user/project JSON files with per-call parameter precedence.
