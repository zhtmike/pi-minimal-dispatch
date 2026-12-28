/**
 * pi-minimal-dispatch lane contract — slug validation, brief validation,
 * executable resolution, spawn argv construction, and kill-target selection.
 * Pure Node builtins: importable and testable without the pi host.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { DispatchConfig } from "./config.ts";
import { type LaneFailureCause, type LaneRecord, type Manifest, deriveLane, findSessionFiles, orphanedCommand, readManifest, sessionDirFor, splitModelPin, terminalState, type WaitMode, type WaveScan } from "./derive.ts";

export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Tool allowlist used when a lane omits `tools` — read-only by design. */
export const DEFAULT_LANE_TOOLS = "read,grep,find,ls";

/** A refusal's allowed-model list: enough to act on, never a catalogue dump. */
const ALLOWED_LIST_MAX = 10;

/**
 * Tools that route a lane to MCP tools whatever the servers' exposure —
 * `mcp__` entries and the resource tools declare tools only under `direct`
 * exposure (pi waits for those), which dispatch cannot know in advance.
 */
const MCP_REACH_TOOLS = ["codemode", "tool_search"];

/** Lane parameters as they arrive from the dispatch tool. */
export type LaneParams = {
	name: string;
	/** Brief file path; exactly one of briefPath/brief (assertBriefXor). */
	briefPath?: string;
	/** Inline brief content — materialized to `<workDir>/<wave>-<name>-brief.md` after the atomic slug claim (writeInlineBriefs). */
	brief?: string;
	model?: string;
	/**
	 * Set by `resolveLaneModels` for a pin that resolved inside the scoped set:
	 * the provider bound with `--provider`, so pi's catalogue-wide split cannot
	 * pick another provider for the canonical `provider/id`.
	 */
	modelProvider?: string;
	/** pi's --thinking vocabulary; wins over any `:level` suffix on model. */
	thinking?: string;
	deadlineSec?: number;
	tools?: string;
	noExtensions?: boolean;
	mcp?: boolean;
	/** `"<wave>/<lane>"` — continue that terminal lane's persisted session; the brief is the follow-up prompt (resolveResumes). */
	resume?: string;
};

/** Validate wave and lane slugs: kebab-case, max 64 chars, starting and ending alphanumeric (a lane's name is its pi session id), unique within the call. */
export function assertSlugs(wave: string, names: string[]): void {
	const bad: string[] = [];
	if (!SLUG.test(wave)) bad.push(`wave '${wave}'`);
	for (const n of names) if (!SLUG.test(n)) bad.push(`lane '${n}'`);
	const dupes = names.filter((n, i) => names.indexOf(n) !== i);
	for (const d of new Set(dupes)) bad.push(`duplicate lane '${d}'`);
	if (bad.length > 0) throw new Error(`slugs must be kebab-case: lowercase letters/digits with hyphens inside (must start and end alphanumeric), max 64 chars, unique: ${bad.join(", ")}`);
}

/** Exactly one of briefPath or brief — the refusal names both params; an empty brief is neither. */
export function assertBriefXor(lanes: LaneParams[]): void {
	const problems: string[] = [];
	for (const lane of lanes) {
		const given = (lane.briefPath !== undefined ? 1 : 0) + (lane.brief !== undefined ? 1 : 0);
		if (given !== 1) {
			problems.push(`lane '${lane.name}': exactly one of briefPath or brief is required — ${given === 0 ? "neither given" : "both given"}`);
		} else if (lane.brief === "") {
			problems.push(`lane '${lane.name}': brief must not be empty — pass the prompt or use briefPath`);
		}
	}
	if (problems.length > 0) throw new Error(problems.join("\n"));
}

/** Resolved absolute paths of every file-brief lane whose brief does not exist (inline briefs need no file). */
export function missingBriefs(lanes: LaneParams[], cwd: string = process.cwd()): string[] {
	const missing: string[] = [];
	for (const lane of lanes) {
		if (lane.briefPath === undefined) continue; // inline brief — no file yet at check time; written after the claim
		const abs = path.resolve(cwd, lane.briefPath);
		if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) missing.push(abs);
	}
	return missing;
}

/** The dispatch-time refusal: resolved paths plus the parallel-batch remedy (a write batched with dispatch races the check). */
export function missingBriefsError(missing: string[]): string {
	return (
		`brief file(s) not found: ${missing.join(", ")} — nothing spawned. ` +
		"A brief written in the same parallel tool-call batch as this dispatch can still be in flight: " +
		"re-run the same dispatch after the write returns."
	);
}

/** The dispatch-time refusal for an already-claimed slug: slugs stay claimed until release. */
export function waveClaimedError(wave: string, manifestPath: string): string {
	return (
		`wave '${wave}' already exists (${manifestPath}) — the slug stays claimed until release: ` +
		`lanes(wave='${wave}', action='status') shows the wave, action='release' frees the slug once settled and collected, ` +
		"else dispatch under a new slug"
	);
}

/** Resolve an executable on PATH; a directory on PATH is not an executable. The refusal names the owning config key. */
export function resolveExecutable(name: string, configKey: string): string {
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		if (!dir) continue;
		const p = path.join(dir, name);
		try {
			if (!fs.statSync(p).isFile()) continue;
			fs.accessSync(p, fs.constants.X_OK);
			return p;
		} catch {
			// keep scanning
		}
	}
	throw new Error(`executable '${name}' not found on PATH — install it, or set config's ${configKey} to its PATH-visible name (macOS coreutils: gtimeout)`);
}

/** Parse a `tools` string exactly as pi parses `--tools`: split on commas, trim, drop empties. */
export function toolEntries(lane: LaneParams): string[] {
	return (lane.tools ?? DEFAULT_LANE_TOOLS)
		.split(",")
		.map((s) => s.trim())
		.filter((e) => e !== "");
}

/** A fenced bash/shell block in a brief is an instruction to run — bash must be granted. */
const BRIEF_SHELL_FENCE = /^```(bash|sh|shell|zsh)\s*$/m;

/** Whether a `--tools` entry matches a tool name — exact, or a `*` pattern anchored both ends (pi's matcher). */
function entryMatches(entry: string, name: string): boolean {
	if (!entry.includes("*")) return entry === name;
	const source = entry.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
	return new RegExp(`^${source}$`).test(name);
}

/**
 * Validate every lane's `tools` at the tool boundary. An allowlist names plain
 * tools or `*` patterns — `+name`/`-name` lists are not allowlists: pi applies
 * them to its default selection and would silently grant `bash`/`edit`/`write`.
 * MCP is off by default; a lane that opts in with `mcp: true` must name
 * `codemode` or `tool_search`, else its connected servers stay unreachable dead weight.
 */
export function assertLaneTools(lanes: LaneParams[]): void {
	const problems: string[] = [];
	for (const lane of lanes) {
		const entries = toolEntries(lane);
		const modifiers = entries.filter((e) => e.startsWith("+") || e.startsWith("-"));
		if (modifiers.length > 0) {
			problems.push(
				`lane '${lane.name}': tools must be a plain allowlist, not +name/-name modifiers (${modifiers.join(", ")}) — ` +
					"modifiers apply to pi's default selection and silently grant bash/edit/write; list every tool instead",
			);
			continue;
		}
		const quoted = entries.filter((e) => e.includes("'") || e.includes('"'));
		if (quoted.length > 0) {
			problems.push(
				`lane '${lane.name}': tools entries must not carry shell quoting (${quoted.join(", ")}) — ` +
					"the allowlist is one argv value and pi takes entries verbatim, so a quoted name matches no tool; write read, not 'read'",
			);
			continue;
		}
		if (entries.length === 0) {
			problems.push(`lane '${lane.name}': tools allowlist is empty — name at least one tool`);
			continue;
		}
		if (lane.mcp !== true || lane.noExtensions === true) continue; // offline default — MCP connects only on explicit opt-in
		const hasRoute = entries.some((e) => MCP_REACH_TOOLS.some((t) => entryMatches(e, t)));
		if (!hasRoute) {
			problems.push(
				`lane '${lane.name}': mcp:true but tools '${lane.tools ?? DEFAULT_LANE_TOOLS}' grants no route to MCP tools — ` +
					"name 'codemode' or 'tool_search' (an 'mcp__server__*' entry alone reaches only direct-exposure servers; pair it with codemode), " +
					"or drop mcp:true — entries reach pi verbatim, no shell quoting",
			);
		}
	}
	if (problems.length > 0) throw new Error(problems.join("\n"));
}

/**
 * Reject lanes whose brief carries a fenced shell block while `bash` is not in
 * their tools: the lane would only discover the missing tool mid-run, after the
 * dispatcher stopped looking. Validate before the manifest claim.
 */
export function assertBriefTools(lanes: LaneParams[], cwd: string = process.cwd()): void {
	const problems: string[] = [];
	for (const lane of lanes) {
		// `*` patterns count — pi's matcher, not a literal scan, decides what a lane can run.
		if (toolEntries(lane).some((e) => entryMatches(e, "bash"))) continue;
		const brief = lane.brief ?? fs.readFileSync(path.resolve(cwd, lane.briefPath!), "utf8");
		if (BRIEF_SHELL_FENCE.test(brief)) {
			problems.push(
				`lane '${lane.name}': brief carries a fenced bash/shell block but tools '${lane.tools ?? DEFAULT_LANE_TOOLS}' grants no 'bash' — ` +
					"grant bash in tools or unfence the block (quoted output belongs in a text fence)",
			);
		}
	}
	if (problems.length > 0) throw new Error(problems.join("\n"));
}

/**
 * Materialize inline briefs at `<workDir>/<wave>-<name>-brief.md`, recording the
 * written path as briefPath so spawn argv and the manifest treat every lane alike.
 * Runs after full validation and after the slug claim (the caller rolls the claim
 * back on failure): a claimed slug refuses before any file is touched.
 */
export function writeInlineBriefs(wave: string, lanes: LaneParams[], workDir: string): void {
	for (const lane of lanes) {
		if (lane.brief === undefined) continue;
		const p = path.join(workDir, `${wave}-${lane.name}-brief.md`);
		try {
			fs.writeFileSync(p, lane.brief);
		} catch (e: any) {
			throw new Error(`could not write lane '${lane.name}' brief to ${p}: ${e.message} — nothing spawned, the wave slug was freed`);
		}
		lane.briefPath = p;
	}
}

/** A model the dispatching session may run — `ctx.scopedModels` as plain data; the pi host type never enters this module. */
export type ScopedModel = { provider: string; id: string };

function modelRef(m: ScopedModel): string {
	return `${m.provider}/${m.id}`;
}

/**
 * The scoped models a pin text names: `provider/id` beats a bare id (pi
 * prefers the named provider); several provider matches resolve by the longest
 * provider, pi's own rule for provider ids that themselves contain `/`.
 */
function matchScoped(text: string, scoped: readonly ScopedModel[]): ScopedModel | ScopedModel[] | undefined {
	const t = text.trim().toLowerCase();
	const qualified = scoped.filter((m) => modelRef(m).toLowerCase() === t);
	if (qualified.length > 0) return qualified.reduce((a, b) => (b.provider.length > a.provider.length ? b : a));
	const bare = scoped.filter((m) => m.id.toLowerCase() === t);
	return bare.length <= 1 ? bare[0] : bare;
}

/** Resolve one pin: the scoped model it names (a `:thinking` suffix split off), its ambiguous candidates, or nothing. */
function resolveScopedPin(pin: string, scoped: readonly ScopedModel[]): { model: ScopedModel; thinking?: string } | { candidates: ScopedModel[] } | undefined {
	const match = matchScoped(pin, scoped);
	if (match !== undefined) return Array.isArray(match) ? { candidates: match } : { model: match };
	const split = splitModelPin(pin);
	if (split.thinking === undefined) return undefined;
	const base = matchScoped(split.model, scoped);
	if (base === undefined) return undefined;
	return Array.isArray(base) ? { candidates: base } : { model: base, thinking: split.thinking };
}

/** A continued lane's fork source: the source session file, the source lane's `model` pin for the default-model cap, and — for a failed source — the notice that follows the brief (resumeNotice). */
export type ResumeSource = { path: string; model?: string; notice?: string };

/** First-line session header bound — the header is one small JSON line; entries after it never need reading. */
const SESSION_HEADER_BYTES = 64 * 1024;

/** The `cwd` a session file's header records — undefined when the header carries none. */
function sessionHeaderCwd(file: string): string | undefined {
	const fd = fs.openSync(file, "r");
	try {
		const buf = Buffer.alloc(SESSION_HEADER_BYTES);
		const n = fs.readSync(fd, buf, 0, SESSION_HEADER_BYTES, 0);
		const header = JSON.parse(buf.subarray(0, n).toString("utf8").split("\n")[0]) as { cwd?: unknown };
		return typeof header.cwd === "string" ? header.cwd : undefined;
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * Validate every lane's `resume` and resolve its fork source — before the slug
 * is claimed, nothing spawned. Refusals aggregate across lanes, each naming its
 * fix: a malformed `<wave>/<lane>`; an unknown wave or lane; a source lane still
 * running (wait or kill first — a follow-up to a live lane is steering); no
 * session file, or several (fail closed); a session recorded in another cwd
 * (the forked context holds paths relative to it). Returns the fork source per
 * continued lane.
 */
export function resolveResumes(lanes: LaneParams[], workDir: string): Map<string, ResumeSource> {
	const problems: string[] = [];
	const out = new Map<string, ResumeSource>();
	for (const lane of lanes) {
		const resume = lane.resume;
		if (resume === undefined) continue;
		const refuse = (why: string): void => {
			problems.push(`lane '${lane.name}': resume '${resume}' — ${why}`);
		};
		const [srcWave, srcLane, ...rest] = resume.split("/");
		if (rest.length > 0 || !SLUG.test(srcWave ?? "") || !SLUG.test(srcLane ?? "")) {
			refuse("expected '<wave>/<lane>' with kebab-case slugs");
			continue;
		}
		let m: Manifest;
		try {
			m = readManifest(workDir, srcWave);
		} catch (e: any) {
			refuse(e.message); // the unknown-wave refusal, listing live waves
			continue;
		}
		const source = m.lanes.find((l) => l.name === srcLane);
		if (source === undefined) {
			refuse(`unknown lane '${srcLane}' in wave '${srcWave}' — valid lanes: ${m.lanes.map((l) => l.name).join(", ")}`);
			continue;
		}
		const status = deriveLane(source, Date.now());
		if (!terminalState(status)) {
			refuse(`lane '${srcWave}/${srcLane}' is ${status.state} — wait or kill first`);
			continue;
		}
		const files = findSessionFiles(workDir, srcWave, srcLane);
		if (files.length === 0) {
			refuse(
				`no session file for '${srcWave}/${srcLane}' in ${sessionDirFor(workDir, srcWave)} — ` +
					"dispatched before sessions were persisted, killed before the first write, or its session files were deleted by hand",
			);
			continue;
		}
		if (files.length > 1) {
			refuse(`${files.length} session files match (${files.join(", ")}) — keep exactly one`);
			continue;
		}
		const file = files[0];
		let cwd: string | undefined;
		try {
			cwd = sessionHeaderCwd(file);
		} catch (e: any) {
			refuse(`session file ${file} has no readable header (${e.message}) — not a fork source`);
			continue;
		}
		if (cwd === undefined) {
			refuse(`session file ${file} records no cwd — not a fork source`);
			continue;
		}
		if (path.resolve(cwd) !== process.cwd()) {
			refuse(`that session was recorded in ${path.resolve(cwd)} — run from there`);
			continue;
		}
		out.set(lane.name, {
			path: file,
			model: source.model,
			...(status.state === "failed" && status.cause !== undefined ? { notice: resumeNotice(resume, status.cause, status.inflightTool) } : {}),
		});
	}
	if (problems.length > 0) throw new Error(problems.join("\n"));
	return out;
}

/**
 * The one positional message a lane resumed from a failed source receives after
 * its brief: pi composes `@file` text and the positional message into the first
 * user message, so the lane reads what ended its previous run before the follow-up.
 */
export function resumeNotice(ref: string, cause: LaneFailureCause, inflightTool?: string): string {
	const head = `\n[pi-minimal-dispatch] This message continues lane '${ref}', whose previous run ended failed:${cause} without completing its task.`;
	if (orphanedCommand({ cause, inflightTool })) return `${head} Its bash step was in flight when the run died: the result is missing and the command may outlive the run — check both before building on it.`;
	if (inflightTool !== undefined) return `${head} Its ${inflightTool} step was in flight when the run died and its result is missing — check its effect before building on it.`;
	return `${head} Its last step may be incomplete — check its effect before building on it.`;
}

/**
 * The lane-model contract: config's `defaultLaneModel` fills an omitted pin
 * (never a resumed lane's — its fork restores the source's model), then every
 * effective pin must resolve inside the dispatching session's scoped models
 * (`enabledModels`, or `--models` at startup) — exact, case-insensitive,
 * `provider/id` first, literal text before a `:thinking` suffix. A match is
 * canonicalised to the scoped spelling, so the manifest and the default-model
 * cap read one model; the status resolves its suffix for display until the
 * transcript names the answering model. An empty scoped set means pi has no
 * scoping configured: pins pass untouched. Runs before the slug claim.
 */
export function resolveLaneModels(lanes: LaneParams[], cfg: Pick<DispatchConfig, "defaultLaneModel">, resumes: ReadonlyMap<string, ResumeSource>, scoped: readonly ScopedModel[]): void {
	const problems: string[] = [];
	const allowed = scoped.map(modelRef);
	const listed =
		allowed.length <= ALLOWED_LIST_MAX
			? allowed.join(", ")
			: `${allowed.slice(0, ALLOWED_LIST_MAX).join(", ")} (+${allowed.length - ALLOWED_LIST_MAX} more — /scoped-models lists the full set)`;
	for (const lane of lanes) {
		const trimmed = lane.model?.trim();
		lane.model = trimmed === undefined || trimmed === "" ? undefined : trimmed;
		let fromConfig = false;
		if (lane.model === undefined && !resumes.has(lane.name) && cfg.defaultLaneModel !== undefined) {
			const key = cfg.defaultLaneModel.trim();
			if (key !== "") {
				lane.model = key;
				fromConfig = true;
			}
		}
		if (lane.model === undefined || scoped.length === 0) continue;
		const pin = lane.model;
		const resolved = resolveScopedPin(pin, scoped);
		if (resolved === undefined) {
			problems.push(
				fromConfig
					? `lane '${lane.name}': config defaultLaneModel '${pin}' is not in this session's scoped models — allowed: ${listed}. ` +
						"Change the key in <agent-dir>/pi-minimal-dispatch.json or .pi/pi-minimal-dispatch.json, or pin an allowed id on the lane. " +
						"A new `enabledModels` entry applies next session, `/scoped-models` to this one."
					: `lane '${lane.name}': model '${pin}' is not in this session's scoped models — allowed: ${listed}. ` +
						"Pin one of them now, or add the model to `enabledModels` in pi settings (next session) or `/scoped-models`; " +
						"a `--models` session needs a restart or the picker. An id missing from the catalogue cannot be enabled.",
			);
			continue;
		}
		if ("candidates" in resolved) {
			const candidates = resolved.candidates.map(modelRef);
			const shown =
				candidates.length <= ALLOWED_LIST_MAX ? candidates.join(", ") : `${candidates.slice(0, ALLOWED_LIST_MAX).join(", ")} (+${candidates.length - ALLOWED_LIST_MAX} more)`;
			problems.push(
				`lane '${lane.name}': ${fromConfig ? "config defaultLaneModel" : "model"} '${pin}' matches several scoped models — pin provider/id: ${shown}. ` +
					(fromConfig
						? "Change the key in <agent-dir>/pi-minimal-dispatch.json or .pi/pi-minimal-dispatch.json."
						: "`/scoped-models` lists the session's set; a `--models` session needs a restart or the picker."),
			);
			continue;
		}
		lane.model = modelRef(resolved.model);
		lane.modelProvider = resolved.model.provider;
		if (resolved.thinking !== undefined && lane.thinking === undefined) lane.thinking = resolved.thinking;
	}
	if (problems.length > 0) throw new Error(problems.join("\n"));
}

/**
 * Build the lane argv: `timeout -k <graceSec> <deadlineSec> pi --mode json
 * --session-dir <dir> --session-id <name> [--fork <source>] -ns [flags] @<brief> [<notice>]`.
 * The json/session/-ns core is the fixed lane protocol (lanes never load skills;
 * every lane persists its session under its slug, so a later wave can continue it
 * with `--fork`); everything variable is a parameter or config knob. `-k`
 * escalates a caught SIGTERM to SIGKILL so a stalled dispose cannot outlive
 * the leash. Omitted `tools` defaults to a read-only allowlist — a lane must
 * be granted `bash`/`edit`/`write` explicitly.
 */
export function buildLaneArgs(lane: LaneParams, cfg: Pick<DispatchConfig, "piBin">, deadlineSec: number, killGraceSec: number, sessionDir: string, resume?: ResumeSource): string[] {
	return [
		"-k",
		String(killGraceSec),
		String(deadlineSec),
		cfg.piBin,
		"--mode",
		"json",
		"--session-dir",
		sessionDir,
		"--session-id",
		lane.name,
		...(resume !== undefined ? ["--fork", resume.path] : []),
		"-ns",
		...(lane.noExtensions ? ["-ne"] : []),
		"--tools",
		lane.tools ?? DEFAULT_LANE_TOOLS,
		...(lane.mcp === true ? [] : ["--no-mcp"]), // offline default — --no-mcp unless the lane opts in
		...(lane.modelProvider !== undefined ? ["--provider", lane.modelProvider] : []),
		...(lane.model ? ["--model", lane.model] : []),
		...(lane.thinking ? ["--thinking", lane.thinking] : []),
		`@${path.resolve(lane.briefPath!)}`, // materialized before argv: caller file or the inline write
		...(resume?.notice !== undefined ? [resume.notice] : []), // the lane's one positional message — pi appends it to the @file text
	];
}

/**
 * Child env: marks the process as a dispatched lane so this extension's
 * factory stays out of it — a lane never gets the `dispatch` tool again.
 * `-ne` remains the switch that drops all extensions.
 */
export function laneEnv(): NodeJS.ProcessEnv {
	return { ...process.env, PI_MINIMAL_DISPATCH_CHILD: "1" };
}

/** Lanes eligible for a kill signal: spawned, alive by the caller's check, not settled. */
export function selectKillTargets(lanes: LaneRecord[], isAlive: (lane: LaneRecord) => boolean, isSettled: (lane: LaneRecord) => boolean, filter?: ReadonlySet<string>): LaneRecord[] {
	return lanes.filter((lane) => lane.pid !== null && lane.spawned && isAlive(lane) && !isSettled(lane) && (filter === undefined || filter.has(lane.name)));
}

// --- default-model lane cap ------------------------------------------------

/**
 * Whether a model pin resolves to pi's configured default model — the tier
 * `maxDefaultLanes` budgets. Omitted pins inherit it and always count; explicit
 * pins compare literal-first (pi's own order — an id may end in a level word),
 * then with the `:thinking` suffix stripped, against `provider/model` or
 * `defaultModel`. With either setting unset, explicit pins never count.
 */
export function isDefaultModelPin(pin: string | undefined, provider: string | undefined, model: string | undefined): boolean {
	if (pin === undefined || pin === "") return true;
	if (provider === undefined || provider === "" || model === undefined || model === "") return false;
	const matches = (text: string): boolean => (text.includes("/") ? text === `${provider}/${model}` : text === model);
	const full = pin.trim();
	if (matches(full)) return true;
	const stripped = splitModelPin(full).model;
	return stripped !== full && matches(stripped);
}

export type CapLane = { wave: string; lane: { name: string; model?: string } };

/**
 * The dispatch-time refusal for `maxDefaultLanes`, before the manifest claim —
 * nothing spawns, no slug is burned. The refusal names the lanes. `existing`
 * is a thunk: called only when the new wave has default-tier lanes, so an
 * all-pinned wave pays no workDir census. An incoming lane that resumes a
 * source (`resumes`) without pinning `model` counts as pinned to the source's.
 */
export function assertDefaultLaneCap(c: {
	cap: number;
	/** Census accessor — `liveUnsettledLanes(workDir)`, evaluated lazily. */
	existing: () => CapLane[];
	incoming: LaneParams[];
	provider?: string;
	model?: string;
	/** `resolveResumes` output — continued lanes' source pins. */
	resumes?: Map<string, ResumeSource>;
}): void {
	const incomingDefault = c.incoming.filter((l) => isDefaultModelPin(l.model ?? c.resumes?.get(l.name)?.model, c.provider, c.model));
	if (incomingDefault.length === 0) return;
	const existingDefault = c.existing().filter((e) => isDefaultModelPin(e.lane.model, c.provider, c.model));
	if (existingDefault.length + incomingDefault.length <= c.cap) return;
	const names = [
		...existingDefault.map((e) => `${e.wave}/${e.lane.name}`),
		...incomingDefault.map((l) => `${l.name} (this wave)`),
	].join(", ");
	throw new Error(
		`default-model lane cap exceeded (maxDefaultLanes=${c.cap}): ${existingDefault.length} running + ${incomingDefault.length} in this wave = ${existingDefault.length + incomingDefault.length} — ${names}. ` +
			"Pin a different model on the excess lanes (lanes[].model), or raise maxDefaultLanes in the config (~/.pi/agent/pi-minimal-dispatch.json or .pi/pi-minimal-dispatch.json)",
	);
}

// --- lanes-tool parameter resolution ---------------------------------------

export type LanesParamSet = {
	lane?: unknown;
	waitMode?: unknown;
	waitSec?: unknown;
	inlineMaxBytes?: unknown;
};

/**
 * The actions each action-bound `lanes` parameter applies to — the one source
 * for the validator below and the parameter descriptions in the tool schema.
 */
export const PARAM_ACTIONS: Record<keyof LanesParamSet, readonly string[]> = {
	lane: ["kill", "collect"],
	waitMode: ["wait"],
	waitSec: ["wait"],
	inlineMaxBytes: ["collect"],
};

/**
 * Action×parameter compatibility at the tool boundary: a parameter an action
 * does not accept is an error naming the actions that do — silent ignore is a
 * silent fallback. Enum values are checked here too: the host schema constrains
 * well-behaved models, not bugs.
 */
export function assertActionParams(action: string, params: LanesParamSet): void {
	for (const name of Object.keys(PARAM_ACTIONS) as (keyof LanesParamSet)[]) {
		if (params[name] !== undefined && !PARAM_ACTIONS[name].includes(action)) {
			throw new Error(`parameter '${name}' is not accepted by action '${action}' — it applies only to: ${PARAM_ACTIONS[name].join(", ")}`);
		}
	}
	if (params.waitMode !== undefined) resolveWaitMode(params.waitMode);
	if (params.inlineMaxBytes !== undefined && (typeof params.inlineMaxBytes !== "number" || !Number.isInteger(params.inlineMaxBytes) || params.inlineMaxBytes < 0)) {
		throw new Error(`inlineMaxBytes must be an integer >= 0, got ${String(params.inlineMaxBytes)}`);
	}
}

/**
 * The wait action's wake condition: the enum's tool-boundary owner — validated
 * and defaulted here; the tool layer forwards this one call.
 */
export function resolveWaitMode(raw: unknown): WaitMode {
	if (raw !== undefined && raw !== "all" && raw !== "hold" && raw !== "any") {
		throw new Error(`waitMode must be "all", "hold", or "any", got '${String(raw)}'`);
	}
	return (raw as WaitMode | undefined) ?? "all";
}

/**
 * Resolve the `lane` filter to the wave's lanes it names (manifest order, same
 * records — tombstones and artifact writes must hit the manifest's objects).
 * undefined means no filter. An unknown slug is an error listing the valid
 * lane names, after action×param compatibility (assertActionParams) ran first.
 */
export function resolveLaneFilter(lanes: LaneRecord[], requested: string[] | undefined): LaneRecord[] | undefined {
	if (requested === undefined) return undefined;
	if (!Array.isArray(requested) || requested.some((n) => typeof n !== "string")) {
		throw new Error(`lane filter must be an array of lane names, got ${JSON.stringify(requested)}`);
	}
	if (requested.length === 0) throw new Error("lane filter is empty — name at least one lane of the wave");
	const valid = lanes.map((l) => l.name);
	const known = new Set(valid);
	const unknown = [...new Set(requested)].filter((n) => !known.has(n));
	if (unknown.length > 0) {
		throw new Error(`unknown lane ${unknown.map((n) => `'${n}'`).join(", ")} in this wave — valid lanes: ${valid.join(", ")}`);
	}
	const wanted = new Set(requested);
	return lanes.filter((l) => wanted.has(l.name));
}

// --- /lanes command surface (TUI-only; the lanes tool keeps its own contract) ---

/** Parsed `/lanes` invocation: at most one wave and one lane, whitespace-split. */
export function parseLanesArgs(args: string): { wave?: string; lane?: string } {
	const parts = args.trim().split(/\s+/).filter((p) => p !== "");
	if (parts.length > 2) throw new Error(`/lanes takes at most two arguments (wave, lane) — got ${parts.length}`);
	const [wave, lane] = parts;
	return { wave, lane };
}

/**
 * Two-level completion over the full argument text: level 1 filters wave slugs,
 * level 2 lane slugs of the selected wave via `laneNamesOf`. Whitespace runs
 * collapse and leading blanks trim; a trailing space is the level-1 commit
 * ("wave " completes lanes, empty prefix = all). Item values are the full
 * replacement text, wave values ending in the separator — the host splices
 * value over the whole argument span and appends nothing.
 */
export function lanesCompletions(
	argText: string,
	waveSlugs: string[],
	laneNamesOf: (wave: string) => string[],
): Array<{ value: string; label: string }> {
	const parts = argText.replace(/\s+/g, " ").trimStart().split(" ");
	if (parts.length > 2) return [];
	if (parts.length <= 1) {
		return [...new Set(waveSlugs)]
			.sort()
			.filter((w) => w.startsWith(parts[0]))
			.map((w) => ({ value: `${w} `, label: w }));
	}
	const [wave, lanePrefix] = parts;
	return laneNamesOf(wave)
		.filter((n) => n.startsWith(lanePrefix))
		.map((n) => ({ value: `${wave} ${n}`, label: n }));
}

/**
 * Bare `/lanes` default: the lone readable wave's scan — prior-session waves
 * included (any session may re-adopt). Undefined keeps the wave-list rendering;
 * the caller renders the wave table from the scan's own workDir, no re-find.
 */
export function defaultWaveOf(scans: WaveScan[]): { wave: string; workDir: string } | undefined {
	if (scans.length !== 1 || !scans[0].ok) return undefined;
	return { wave: scans[0].wave, workDir: scans[0].workDir };
}
