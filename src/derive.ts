/**
 * pi-minimal-dispatch derived-state core — manifest registry, process
 * liveness, and lane state derivation. Pure Node builtins: importable and
 * testable without the pi host. Contract: README.md + docs/API.md.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { hostname } from "node:os";
import * as path from "node:path";
import { type LaneEvent, type StreamMessage, assistantMessageEnd, assistantMessageStart, messageText, parseEvents, parseEventsTail } from "./events.ts";

export type LaneRecord = {
	name: string;
	briefPath: string; // absolute
	eventsPath: string;
	errPath: string;
	pid: number | null;
	processStart: string | null; // start token captured at spawn — /proc ticks (Linux) or `ps -o lstart=`
	startedAt: string; // ISO, stamped at creation
	deadlineSec: number;
	model?: string;
	/** Pinned thinking level from the dispatch call; wins over the model's `:level` suffix. */
	thinking?: string;
	tools?: string;
	spawned: boolean;
	spawnError?: string;
	killedAt?: string; // tombstone — the only post-spawn write
};

export type Manifest = {
	version: 1;
	wave: string;
	workDir: string;
	createdAt: string;
	/** Dispatcher identity, stamped at claim time — the release/kill ownership guard. */
	owner?: WaveOwner;
	lanes: LaneRecord[];
};

/** Dispatcher identity recorded at dispatch; `lstart` is the process start token captured then (see `processStartId`). */
export type WaveOwner = {
	sid: string;
	pid: number;
	host: string;
	lstart: string;
};

export type LaneFailureCause = "spawn" | "killed" | "deadline" | "crashed" | "error";

/** A lane's summed usage in pi-ai's `Usage` shape, so a collected record is a faithful copy of what pi would have written. */
export type Usage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
};

export type LaneStatus = {
	name: string;
	state: "starting" | "running" | "settled" | "failed";
	cause?: LaneFailureCause;
	/** Set while a lane is alive past its deadline (leash misfire) — informational. */
	overdue?: boolean;
	turns: number;
	usage: Usage;
	/** Model answering the last assistant message; before the first, the pinned model (pi's `id:thinking` suffix split off). */
	model?: string;
	/** Thinking level of the last assistant message; before the first, the pinned level (explicit `thinking` over the model's suffix). */
	thinkingLevel?: string;
	/** Latest `tool_execution_start` with no matching `_end` yet — the tool running right now. */
	inflightTool?: string;
	stopReason?: string;
	lastEventAgeSec: number | null;
	spawnError?: string;
	errTail?: string;
};

/**
 * Whether a failed lane left its `bash` command running: pi spawns bash commands detached, in their
 * own session, and only its own SIGTERM dispose kills them — a `crashed` death never ran that dispose.
 */
export function orphanedCommand(s: Pick<LaneStatus, "cause" | "inflightTool">): boolean {
	return s.cause === "crashed" && s.inflightTool === "bash";
}

// --- manifest --------------------------------------------------------------

/** Path of a wave's manifest inside its workDir. */
export function manifestPathFor(workDir: string, wave: string): string {
	return path.join(workDir, `${wave}-manifest.json`);
}

/** Read and parse a wave manifest; throws with the path when absent or invalid. */
export function readManifest(workDir: string, wave: string): Manifest {
	const p = manifestPathFor(workDir, wave);
	let raw: string;
	try {
		raw = fs.readFileSync(p, "utf8");
	} catch (e: any) {
		if (e.code === "ENOENT") {
			// The refusal enumerates sibling slugs so the caller never needs an ls round-trip
			// to find the wave it meant — bounded to the workDir's manifests.
			const live = waveSlugsIn(workDir);
			const listing = live.length > 0 ? `live waves: ${live.join(", ")}` : "no live waves";
			throw new Error(`unknown wave '${wave}' (no manifest at ${p}) — ${listing}`);
		}
		throw e;
	}
	if (raw === "") throw new Error(`manifest for wave '${wave}' at ${p} is empty — a dispatch may be mid-publish; retry`);
	try {
		return JSON.parse(raw) as Manifest;
	} catch (e: any) {
		throw new Error(`invalid manifest JSON at ${p}: ${e.message}`);
	}
}

/** Atomically replace a wave manifest (pid-suffixed tmp, same-fs rename). */
export function writeManifestAtomic(m: Manifest): void {
	const p = manifestPathFor(m.workDir, m.wave);
	const tmp = `${p}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(m, null, "\t"));
	fs.renameSync(tmp, p);
}

// --- process liveness ------------------------------------------------------

/**
 * Parse a `/proc/<pid>/stat` line into its start token: field 22, clock ticks
 * since boot — uptime-based, immune to wall-clock steps. comm may contain
 * spaces and parens — fields are counted after the LAST `)`.
 */
export function startTokenFromStatLine(line: string): string {
	const close = line.lastIndexOf(")");
	if (close === -1) return "";
	const rest = line.slice(close + 1).trim().split(/\s+/);
	const ticks = rest[19]; // field 22 (starttime)
	return /^\d+$/.test(ticks ?? "") ? ticks : "";
}

/**
 * Process start token — a pid's identity for the reuse guard. On Linux,
 * `/proc/<pid>/stat` field 22; elsewhere `ps -o lstart=`. Empty string means
 * dead/unreadable — the same verdict a failed `ps` gives, never an exception.
 */
export function processStartId(pid: number): string {
	if (process.platform === "linux") {
		try {
			return startTokenFromStatLine(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
		} catch {
			return "";
		}
	}
	try {
		return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim();
	} catch {
		return ""; // a dead pid makes ps exit nonzero — empty means dead, never an exception
	}
}

/** PID alive AND its start-time still matches — a reused PID is a different process, never ours. */
export function pidAlive(pid: number, expectedStart: string | null): boolean {
	let reachable = false;
	try {
		process.kill(pid, 0);
		reachable = true;
	} catch (e: any) {
		if (e.code === "ESRCH") return false;
		// EPERM: exists but not signalable — fall through to the start-time check
	}
	if (expectedStart === null) return reachable;
	const actual = processStartId(pid);
	return actual !== "" && actual === expectedStart;
}

// An out-of-range pid (a foreign-host manifest on a shared workDir) makes BSD ps reject
// the whole ps batch — drop it instead; it is not a process on this host.
const MAX_PID = process.platform === "darwin" ? 99998 : 4194304;

/**
 * One liveness listing for many pids: pid → start token, absent = not running
 * here. On Linux a loop of `/proc` reads — no subprocess; elsewhere one `ps`
 * listing. A failed listing means no listed pid exists — the same verdict
 * `processStartId` gives a dead pid, never an exception.
 */
export function startIdBatch(pids: number[]): Map<number, string> {
	const unique = [...new Set(pids)].filter((p) => Number.isInteger(p) && p > 0);
	const map = new Map<number, string>();
	if (process.platform === "linux") {
		for (const p of unique) {
			const token = processStartId(p);
			if (token !== "") map.set(p, token);
		}
		return map;
	}
	const live = unique.filter((p) => p <= MAX_PID);
	if (live.length === 0) return map;
	let out: string;
	try {
		out = execFileSync("ps", ["-o", "pid=,lstart=", "-p", live.join(",")], { encoding: "utf8" });
	} catch {
		return map;
	}
	for (const line of out.split("\n")) {
		const m = line.trim().match(/^(\d+)\s+(.+)$/);
		if (m !== null) map.set(Number(m[1]), m[2].trim());
	}
	return map;
}

/** Liveness from a batch probe: listed with a matching start-time (a reused pid shows a different one). */
function probeAlive(probe: Map<number, string>, pid: number, expectedStart: string | null): boolean {
	const actual = probe.get(pid);
	return actual !== undefined && (expectedStart === null || actual === expectedStart);
}

/**
 * Whether any process remains in the group — the kill grace check. The leader
 * may already be dead on SIGTERM while a TERM-immune member lingers; a group
 * probe is the honest survivor test once the leader is gone.
 */
export function groupAlive(pgid: number): boolean {
	try {
		process.kill(-pgid, 0);
		return true;
	} catch (e: any) {
		return e.code !== "ESRCH"; // EPERM: the group exists
	}
}

// --- wave ownership --------------------------------------------------------

export type OwnerStatus = "own" | "live-foreign" | "foreign-host" | "dead" | "unknown";

/** Owner record for the current dispatcher; throws when the start token cannot be captured. */
export function currentOwner(sid: string): WaveOwner {
	const lstart = processStartId(process.pid);
	if (lstart === "") {
		throw new Error("could not capture the dispatcher's process start token (/proc or ps failed) — ownership guards would be blind");
	}
	return { sid, pid: process.pid, host: hostname(), lstart };
}

/**
 * Classify a manifest's owner against the calling session. `unknown` is any
 * absent or malformed record — fail-closed, never treated as dead.
 */
export function ownerStatus(owner: WaveOwner | undefined, selfSid: string, currentHost: string): OwnerStatus {
	if (
		owner == null || // null is a hand-edited manifest — same fail-closed path as absent
		typeof owner.sid !== "string" ||
		owner.sid === "" ||
		!Number.isInteger(owner.pid) ||
		owner.pid <= 0 ||
		typeof owner.host !== "string" ||
		owner.host === "" ||
		typeof owner.lstart !== "string" ||
		owner.lstart === ""
	) {
		return "unknown";
	}
	if (owner.sid === selfSid) return "own";
	if (owner.host !== currentHost) return "foreign-host";
	return pidAlive(owner.pid, owner.lstart) ? "live-foreign" : "dead";
}

export type OwnerGuard =
	| { ok: true; owner: "own" | "dead" }
	| { ok: false; owner: OwnerStatus; reason: string };

/**
 * Ownership gate for the destructive actions (kill, release). A foreign-host
 * owner is neither live nor provably dead — retained; the refusals bind
 * sessions, not people — a human may always intervene by hand.
 */
export function ownerGuard(owner: WaveOwner | undefined, selfSid: string, currentHost: string, wave: string): OwnerGuard {
	const status = ownerStatus(owner, selfSid, currentHost);
	switch (status) {
		case "own":
		case "dead": // provable same-host death — the wave is adoptable
			return { ok: true, owner: status };
		case "live-foreign":
			return { ok: false, owner: status, reason: `wave '${wave}' is owned by a live session (sid ${owner!.sid}, pid ${owner!.pid}) — refused; a human may intervene by hand` };
		case "foreign-host":
			return { ok: false, owner: status, reason: `wave '${wave}' is owned by a session on host '${owner!.host}' — neither live nor provably dead from this host; retained — a human may clean up by hand` };
		default:
			return { ok: false, owner: status, reason: `wave '${wave}' has no usable owner record (pre-owner manifest or malformed) — retained; a human may clean up by hand` };
	}
}

/** The one artifact path collect writes, release deletes, and the release guard checks. */
export function artifactPathFor(m: Manifest, lane: LaneRecord): string {
	return path.join(m.workDir, `${m.wave}-${lane.name}.md`);
}

/** Directory pi persists every lane's session into — dispatch creates it, release deletes it. */
export function sessionDirFor(workDir: string, wave: string): string {
	return path.join(workDir, `${wave}-sessions`);
}

/**
 * Session files pi wrote for `lane` in the wave's session dir (`*_<lane>.jsonl`, sorted) —
 * zero, one, or more. A dir that does not exist yet reads as none; an unreadable one throws.
 */
export function findSessionFiles(workDir: string, wave: string, lane: string): string[] {
	const dir = sessionDirFor(workDir, wave);
	let names: fs.Dirent[];
	try {
		names = fs.readdirSync(dir, { withFileTypes: true });
	} catch (e: any) {
		if (e.code === "ENOENT") return [];
		throw e;
	}
	return names
		.filter((d) => d.isFile() && d.name.endsWith(`_${lane}.jsonl`))
		.map((d) => path.join(dir, d.name))
		.sort();
}

/** The `session` header's `parentSession` — the source session a forked lane continues; undefined for a fresh lane. */
export function sessionParentOf(events: LaneEvent[]): string | undefined {
	for (const e of events) {
		if (e.type !== "session") continue;
		return typeof e.parentSession === "string" ? e.parentSession : undefined;
	}
	return undefined;
}

/** Every file a release may delete: manifest-enumerated paths, collect artifacts, the manifest. The session dir rides beside them (releaseWave). */
export function releasePaths(m: Manifest): string[] {
	const paths: string[] = [];
	for (const lane of m.lanes) {
		paths.push(lane.briefPath, lane.eventsPath, lane.errPath, artifactPathFor(m, lane));
	}
	paths.push(manifestPathFor(m.workDir, m.wave));
	return paths;
}

/**
 * Spawned lanes whose transcript was never consumed: events file present, collect artifact absent.
 * Keyed on events presence (idempotent release); a never-spawned lane can never be collected.
 */
export function unconsumedTranscripts(m: Manifest): string[] {
	const names: string[] = [];
	for (const lane of m.lanes) {
		if (lane.spawned && fs.existsSync(lane.eventsPath) && !fs.existsSync(artifactPathFor(m, lane))) names.push(lane.name);
	}
	return names;
}

/**
 * Delete exactly `releasePaths(m)` plus the wave's session dir, tolerating already-deleted
 * paths. The session dir is dispatch-owned — pi alone writes inside it. The decision is the caller's.
 */
export function releaseWave(m: Manifest): { deleted: string[]; absent: number } {
	const deleted: string[] = [];
	let absent = 0;
	for (const p of releasePaths(m)) {
		try {
			fs.unlinkSync(p);
			deleted.push(p);
		} catch (e: any) {
			if (e.code === "ENOENT") absent++;
			else throw e;
		}
	}
	const sessionDir = sessionDirFor(m.workDir, m.wave);
	if (fs.existsSync(sessionDir)) {
		fs.rmSync(sessionDir, { recursive: true, force: true });
		deleted.push(sessionDir);
	} else {
		absent++;
	}
	return { deleted, absent };
}

// --- state derivation ------------------------------------------------------

function emptyUsage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

const ERR_TAIL_BYTES = 8192;
const ERR_TAIL_LINES = 5;
const ERR_LINE_MAX_CHARS = 300;
// pi's first stderr line for every fresh lane — a session-creation notice, not a fault.
const SESSION_NOTICE = /^Warning: No project session found with id '.*'; creating a new session with that id\.$/;

/** One err line, width-capped — `.err` tails and transcript error messages share the cap. */
function capErrLine(l: string): string {
	return l.length > ERR_LINE_MAX_CHARS ? `${l.slice(0, ERR_LINE_MAX_CHARS)}…` : l;
}

/** Last few err lines, byte- and width-bounded — a tail read, never the whole file. */
function errTailFor(lane: LaneRecord): string | undefined {
	let st: fs.Stats;
	try {
		st = fs.statSync(lane.errPath);
	} catch {
		return undefined;
	}
	if (st.size === 0) return undefined;
	const len = Math.min(st.size, ERR_TAIL_BYTES);
	let body: string;
	const fd = fs.openSync(lane.errPath, "r");
	try {
		const buf = Buffer.alloc(len);
		fs.readSync(fd, buf, 0, len, st.size - len);
		body = buf.toString("utf8");
	} finally {
		fs.closeSync(fd);
	}
	if (len < st.size) {
		const nl = body.indexOf("\n");
		body = nl === -1 ? "" : body.slice(nl + 1); // the head line is partial — drop it
	}
	const lines = body.trim().split("\n").filter((l) => l !== "" && !SESSION_NOTICE.test(l));
	if (lines.length === 0) return undefined;
	return lines
		.slice(-ERR_TAIL_LINES)
		.map(capErrLine)
		.join("\n");
}

// --- incremental transcript cache ------------------------------------------

/** Event-derived transcript facts, independent of manifest identity. */
type LaneFold = {
	turns: number;
	hasSession: boolean;
	settled: boolean;
	usage: Usage;
	/** Most recent model named by message_start or message_end, in stream order. */
	lastModel?: string;
	/** Provider and model of the last message_end that carried a model — one message, so a usage record never mixes two. */
	lastEndModel?: string;
	lastEndProvider?: string;
	/** Thinking level of that same message_end — one without it (a non-thinking model) clears a stale level. */
	lastEndThinking?: string;
	stopReason?: string;
	/** Error text of the last assistant message that ended in `error`. */
	errorMessage?: string;
	/** Open tool calls keyed by id in start order; the last value is the tool running now. */
	openTools: Map<string, string>;
	lastText: string;
};

function emptyFold(): LaneFold {
	return { turns: 0, hasSession: false, settled: false, usage: emptyUsage(), openTools: new Map(), lastText: "" };
}

/** Fold events [from, end) into the accumulator — the single derivation pass over a transcript. */
function foldInto(fold: LaneFold, events: LaneEvent[], from: number): void {
	for (let i = from; i < events.length; i++) {
		const e = events[i];
		if (e.type === "turn_start") fold.turns++;
		// message_start reveals the answering model at generation start; it carries no
		// thinkingLevel — message_end stays the sole level authority.
		const starting = assistantMessageStart(e);
		if (starting !== null && typeof starting.model === "string") fold.lastModel = starting.model;
		const message = assistantMessageEnd(e);
		if (message !== null) {
			const u = message.usage ?? {};
			const input = u.input ?? 0;
			const output = u.output ?? 0;
			const cacheRead = u.cacheRead ?? 0;
			const cacheWrite = u.cacheWrite ?? 0;
			fold.usage.input += input;
			fold.usage.output += output;
			fold.usage.cacheRead += cacheRead;
			fold.usage.cacheWrite += cacheWrite;
			// pi-ai defines totalTokens as exactly this sum; a stream line without it still accounts its tokens.
			fold.usage.totalTokens += u.totalTokens ?? input + output + cacheRead + cacheWrite;
			const c = u.cost ?? {};
			fold.usage.cost.input += c.input ?? 0;
			fold.usage.cost.output += c.output ?? 0;
			fold.usage.cost.cacheRead += c.cacheRead ?? 0;
			fold.usage.cost.cacheWrite += c.cacheWrite ?? 0;
			fold.usage.cost.total += c.total ?? 0;
			if (typeof message.stopReason === "string") fold.stopReason = message.stopReason;
			if (message.stopReason === "error") fold.errorMessage = typeof message.errorMessage === "string" ? message.errorMessage : undefined;
			// The last assistant message carrying a model is authoritative for identity.
			if (typeof message.model === "string") {
				fold.lastModel = message.model;
				fold.lastEndModel = message.model;
				fold.lastEndProvider = typeof message.provider === "string" ? message.provider : undefined;
				fold.lastEndThinking = typeof message.thinkingLevel === "string" ? message.thinkingLevel : undefined;
			}
			fold.lastText = messageText(message);
		}
		if (e.type === "session") fold.hasSession = true;
		if (e.type === "agent_settled") fold.settled = true;
		if (e.type === "tool_execution_start" && typeof e.toolCallId === "string" && typeof e.toolName === "string") {
			fold.openTools.set(e.toolCallId, e.toolName);
		}
		if (e.type === "tool_execution_end" && typeof e.toolCallId === "string") {
			fold.openTools.delete(e.toolCallId);
		}
	}
}

export type LaneEvents = { events: LaneEvent[]; fold: LaneFold; mtimeMs: number | null };

type EventsCacheEntry = {
	/** Bytes confirmed parsed — through the last accepted line; a torn remainder waits here. */
	offset: number;
	size: number;
	mtimeMs: number;
	/** File identity — a recreated file (slug reuse after release) resets the entry. */
	ino: number;
	/** The stream's first bytes — a recycled inode must not pass a different stream as this one. */
	head: Buffer;
	lineNo: number;
	/** Shared read-only with callers; extended in place as the file grows. */
	events: LaneEvent[];
	fold: LaneFold;
	/** Prefix length of `events` already folded. */
	folded: number;
};

// Events files are append-only with a single writer; anything else — shrink, a new inode, or
// head bytes that stopped matching (release + slug reuse can recycle the inode on Linux) —
// resets the entry. Past the cap the table clears.
const eventsCache = new Map<string, EventsCacheEntry>();
const EVENTS_CACHE_MAX = 64;
const EVENTS_CACHE_HEAD_BYTES = 64;

/** Read until the buffer is full or the file ends — readSync may return short. */
function readFullSync(fd: number, buf: Buffer, position: number): void {
	let read = 0;
	while (read < buf.length) {
		const n = fs.readSync(fd, buf, read, buf.length - read, position + read);
		if (n === 0) break;
		read += n;
	}
}

/**
 * A lane's parsed transcript and derived fold, stat-gated and extended from the
 * last confirmed byte — an unchanged file costs one stat, a growing one parses
 * only its appended lines. Throws on a corrupt line.
 */
export function laneEvents(eventsPath: string): LaneEvents {
	let st: fs.Stats;
	try {
		st = fs.statSync(eventsPath);
	} catch {
		eventsCache.delete(eventsPath);
		return { events: [], fold: emptyFold(), mtimeMs: null };
	}
	let entry = eventsCache.get(eventsPath);
	if (entry !== undefined && (st.size < entry.offset || st.ino !== entry.ino)) entry = undefined; // replaced
	if (entry !== undefined && st.size === entry.size && st.mtimeMs === entry.mtimeMs) {
		return { events: entry.events, fold: entry.fold, mtimeMs: st.mtimeMs };
	}
	const fd = fs.openSync(eventsPath, "r");
	try {
		if (entry !== undefined && entry.head.length > 0) {
			const probe = Buffer.alloc(entry.head.length);
			readFullSync(fd, probe, 0);
			if (!probe.equals(entry.head)) entry = undefined; // same path, different stream
		} else if (entry !== undefined) {
			entry = undefined; // an empty first observation captured no head to verify — re-parse whole
		}
		const from = entry?.offset ?? 0;
		const buf = Buffer.alloc(Math.max(0, st.size - from));
		if (buf.length > 0) readFullSync(fd, buf, from);
		const tail = buf.toString("utf8");
		const events = entry?.events ?? [];
		const before = events.length;
		let parsed: { consumed: number; lineNo: number };
		try {
			parsed = parseEventsTail(tail, events, entry?.lineNo ?? 0, eventsPath);
		} catch (e) {
			events.length = before; // the shared array must not keep a half-extended prefix
			throw e;
		}
		const fold = entry?.fold ?? emptyFold();
		foldInto(fold, events, entry?.folded ?? 0);
		if (eventsCache.get(eventsPath) === undefined && eventsCache.size >= EVENTS_CACHE_MAX) eventsCache.clear();
		const head = entry !== undefined ? entry.head : Buffer.from(buf.subarray(0, Math.min(buf.length, EVENTS_CACHE_HEAD_BYTES)));
		eventsCache.set(eventsPath, { offset: from + parsed.consumed, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, head, lineNo: parsed.lineNo, events, fold, folded: events.length });
		return { events, fold, mtimeMs: st.mtimeMs };
	} finally {
		fs.closeSync(fd);
	}
}

// --- collected usage -------------------------------------------------------

/** What collect hands `pi.appendUsage` — pi's `UsageRecord` shape, built without the host type. */
export type LaneUsageRecord = { kind: "subagent"; provider: string; model: string; usage: Usage; note: string };

/**
 * The record for one collected lane: its summed stream usage attributed to the
 * provider/model of its last assistant message_end — the identity `/session`
 * keys usage on, never the manifest's pin (a resumed lane restores its source's
 * model, an unpinned lane runs the default). `note` is `<wave>/<lane>`, with
 * ` (failed)` when the lane failed — the manifest is gone after release, so
 * this entry is what remains. undefined when nothing is accountable: no
 * assistant message named a model with a provider, or the usage is all zero.
 */
export function usageRecordFor(wave: string, lane: string, state: LaneStatus["state"], fold: LaneEvents["fold"]): LaneUsageRecord | undefined {
	if (fold.lastEndModel === undefined || fold.lastEndProvider === undefined) return undefined;
	if (fold.usage.totalTokens === 0 && fold.usage.cost.total === 0) return undefined;
	return {
		kind: "subagent",
		provider: fold.lastEndProvider,
		model: fold.lastEndModel,
		// a copy: the cache's fold stays this module's, the session entry owns its own
		usage: { ...fold.usage, cost: { ...fold.usage.cost } },
		note: `${wave}/${lane}${state === "failed" ? " (failed)" : ""}`,
	};
}

// --- lane status ------------------------------------------------------------

// --- model pin identity ----------------------------------------------------

/** Split a model pin's `:level` suffix — last colon plus a valid level word; ids like `qwen3-coder:exacto` keep theirs. */
export function splitModelPin(pin: string): { model: string; thinking?: string } {
	const m = pin.match(/^(.+):(off|minimal|low|medium|high|xhigh|max)$/);
	return m === null ? { model: pin } : { model: m[1], thinking: m[2] };
}

/** Manifest-fact base for a lane no transcript could be derived for. */
function bareStatus(lane: LaneRecord): LaneStatus {
	const pinned = lane.model !== undefined ? splitModelPin(lane.model) : undefined;
	return {
		name: lane.name,
		state: "failed",
		turns: 0,
		usage: emptyUsage(),
		model: pinned?.model ?? lane.model,
		thinkingLevel: lane.thinking ?? pinned?.thinking,
		lastEventAgeSec: null,
	};
}

function statMtimeMs(p: string): number | null {
	try {
		return fs.statSync(p).mtimeMs;
	} catch {
		return null;
	}
}

/**
 * The lane's session file's last write, or null when there is none — the death date for a dead
 * lane. The events path is always `<workDir>/<wave>-<name>.events.jsonl` (spawnLane), so it names
 * the wave whose session dir holds the file.
 */
function sessionWriteMs(lane: LaneRecord): number | null {
	const base = path.basename(lane.eventsPath);
	const suffix = `-${lane.name}.events.jsonl`;
	if (!base.endsWith(suffix)) return null;
	let latest: number | null = null;
	for (const file of findSessionFiles(path.dirname(lane.eventsPath), base.slice(0, -suffix.length), lane.name)) {
		const m = statMtimeMs(file);
		if (m !== null && (latest === null || m > latest)) latest = m;
	}
	return latest;
}

/**
 * Compose a lane's status from its transcript fold, liveness, and manifest
 * facts. Precedence mirrors pi: an explicit --thinking beats the model's
 * `:thinking` suffix, which splits only on the last colon and a valid level
 * word (ids like `qwen3-coder:exacto` keep it).
 */
function laneStatus(lane: LaneRecord, now: number, fold: LaneFold, mtimeMs: number | null, alive: boolean): LaneStatus {
	const pinned = lane.model !== undefined ? splitModelPin(lane.model) : undefined;
	const base: LaneStatus = {
		name: lane.name,
		state: "failed",
		turns: fold.turns,
		usage: fold.usage,
		model: fold.lastModel ?? pinned?.model ?? lane.model,
		thinkingLevel: fold.lastEndModel !== undefined ? fold.lastEndThinking : lane.thinking ?? pinned?.thinking,
		lastEventAgeSec: mtimeMs === null ? null : Math.round((now - mtimeMs) / 100) / 10,
	};
	if (fold.stopReason !== undefined) base.stopReason = fold.stopReason;
	if (fold.openTools.size > 0) base.inflightTool = [...fold.openTools.values()].at(-1);

	const deadlineMs = Date.parse(lane.startedAt) + lane.deadlineSec * 1000;
	if (fold.settled) {
		// pi settles after an exhausted auto-retry too: the terminal stopReason decides, not the settle.
		if (fold.stopReason === "error") {
			return { ...base, state: "failed", cause: "error", errTail: fold.errorMessage === undefined ? undefined : capErrLine(fold.errorMessage) };
		}
		return { ...base, state: "settled" };
	}
	if (!alive) {
		if (lane.killedAt) return { ...base, cause: "killed" };
		// The session file's last write dates the death, not the observation: the leash dispose aborts into the
		// session (its event stream is unsubscribed first) at or after the deadline; a killed lane writes nothing after.
		const lastWrite = sessionWriteMs(lane);
		if (lastWrite !== null && lastWrite >= deadlineMs) return { ...base, cause: "deadline" };
		return { ...base, cause: "crashed", errTail: errTailFor(lane) };
	}
	return { ...base, state: fold.hasSession ? "running" : "starting", overdue: now > deadlineMs };
}

/**
 * Derive a lane's status from its events file, PID liveness, and manifest
 * facts. Without explicit events the stat-gated cache keeps the cost to the
 * appended bytes; a corrupt transcript fails soft per lane — failed/crashed
 * with the parse error as its err tail — so kill, collect, and release stay
 * available for the wave.
 */
export function deriveLane(lane: LaneRecord, now: number, events?: LaneEvent[]): LaneStatus {
	if (!lane.spawned) return { ...bareStatus(lane), cause: "spawn", spawnError: lane.spawnError };
	if (events !== undefined) {
		const fold = emptyFold();
		foldInto(fold, events, 0);
		return laneStatus(lane, now, fold, statMtimeMs(lane.eventsPath), lane.pid !== null && pidAlive(lane.pid, lane.processStart));
	}
	try {
		const s = laneEvents(lane.eventsPath);
		return laneStatus(lane, now, s.fold, s.mtimeMs, lane.pid !== null && pidAlive(lane.pid, lane.processStart));
	} catch (e: any) {
		return { ...bareStatus(lane), cause: "crashed", errTail: `${e.message} — kill/collect/release remain available` };
	}
}

/**
 * Derive a sweep of lanes with one ps probe for the pids whose verdict needs
 * liveness (not settled by events, not tombstoned) — the statusbar tick, wait
 * polls, and scans pay one subprocess per sweep, not one per lane.
 */
export function deriveLanes(lanes: LaneRecord[], now: number): LaneStatus[] {
	const states: (LaneEvents | undefined)[] = lanes.map((l) => {
		if (!l.spawned) return undefined;
		try {
			return laneEvents(l.eventsPath);
		} catch {
			return undefined; // fail-soft per lane in the derive below
		}
	});
	const probe = startIdBatch(
		lanes
			.filter((l, i) => l.spawned && l.pid !== null && l.killedAt === undefined && states[i] !== undefined && !states[i]!.fold.settled)
			.map((l) => l.pid!),
	);
	return lanes.map((lane, i) => {
		const state = states[i];
		if (!lane.spawned || state === undefined) return deriveLane(lane, now);
		return laneStatus(lane, now, state.fold, state.mtimeMs, lane.pid !== null && probeAlive(probe, lane.pid, lane.processStart));
	});
}

/** Whether a lane state will not change on its own — the wait/terminal family's one predicate. */
export function terminalState(s: Pick<LaneStatus, "state">): boolean {
	return s.state === "settled" || s.state === "failed";
}

/** Whether every lane of a wave has reached a terminal state (`settled` or `failed`). */
export function waveTerminal(lanes: LaneRecord[], now: number): boolean {
	return deriveLanes(lanes, now).every(terminalState);
}

/** Release's wave-intrinsic refusals only — every lane terminal, no unconsumed transcript; the caller-relative ownership guard composes at the call site. */
export function releaseUnblocked(m: Manifest, now: number): boolean {
	return waveTerminal(m.lanes, now) && unconsumedTranscripts(m).length === 0;
}

export type WaitMode = "all" | "hold" | "any";

/**
 * Poll a wave until its wake condition holds — every lane settled or any
 * lane failed (`all`), every lane terminal (`hold`), the first terminal
 * lane (`any`) — `waitMs` elapses, or the signal aborts; returns the final
 * statuses. A failed lane wakes `all` and `any` at the poll cadence —
 * never sat on behind running siblings; `hold` sits out already-known
 * failures while the siblings finish. Re-reads the manifest on every
 * poll — the same derived truth as the status action, held open.
 */
export async function waitForTerminal(
	workDir: string,
	wave: string,
	waitMs: number,
	pollMs: number,
	signal?: AbortSignal,
	mode: WaitMode = "all",
): Promise<LaneStatus[]> {
	const deadline = Date.now() + waitMs;
	for (;;) {
		const lanes = readManifest(workDir, wave).lanes;
		const now = Date.now();
		const statuses = deriveLanes(lanes, now);
		const woken =
			mode === "any"
				? statuses.some(terminalState)
				: mode === "hold"
					? statuses.every(terminalState)
					: statuses.every((s) => s.state === "settled") || statuses.some((s) => s.state === "failed");
		if (woken || now >= deadline || signal?.aborted) {
			return statuses;
		}
		// The sleep races the abort so a cancelled call returns at once, not at the next poll.
		await new Promise<void>((resolve) => {
			const delay = Math.min(pollMs, deadline - now);
			if (signal === undefined) {
				setTimeout(resolve, delay);
				return;
			}
			const timer = setTimeout(() => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			}, delay);
			const onAbort = () => {
				clearTimeout(timer);
				resolve();
			};
			signal.addEventListener("abort", onAbort, { once: true });
		});
	}
}

/** Final assistant message text (concatenated text blocks of the last assistant message_end). */
export function finalAssistantText(events: LaneEvent[]): string {
	let text = "";
	for (const e of events) {
		const message = assistantMessageEnd(e);
		if (message !== null) text = messageText(message);
	}
	return text;
}

// --- TUI-owned derivation (never wired to the lanes tool) -------------------

/** One tool call in a lane's trace; `inflight` marks a start with no matching end yet. */
export type TraceTool = {
	name: string;
	/** Raw `args` object as the event carried it — presentation snippets it later. */
	args: unknown;
	durationMs?: number;
	inflight?: boolean;
};

/** Recent-activity summary over a lane's parsed events — the inspector's core. */
export type TraceSummary = {
	/** Most recent tool calls, in execution order (a matched start/end is one entry). */
	tools: TraceTool[];
	/** Final assistant text so far — the last assistant message_end's text blocks. */
	lastText: string;
};

/**
 * Derive a lane's recent trace from its events: a start pushes an inflight entry,
 * its matching end (by toolCallId) closes it with durationMs. `maxTools` keeps the tail.
 */
export function deriveTrace(events: LaneEvent[], maxTools = 8): TraceSummary {
	const tools: TraceTool[] = [];
	const byId = new Map<string, TraceTool>();
	for (const e of events) {
		if (e.type === "tool_execution_start" && typeof e.toolCallId === "string" && typeof e.toolName === "string") {
			const tool: TraceTool = { name: e.toolName, args: e.args, inflight: true };
			tools.push(tool);
			byId.set(e.toolCallId, tool);
		}
		if (e.type === "tool_execution_end" && typeof e.toolCallId === "string") {
			const tool = byId.get(e.toolCallId);
			if (tool !== undefined) {
				tool.durationMs = typeof e.durationMs === "number" ? e.durationMs : undefined;
				tool.inflight = undefined;
			}
		}
	}
	return { tools: tools.slice(-maxTools), lastText: finalAssistantText(events) };
}

/** One wave in the scanned listing; `error` carries a read/parse failure, never a drop. */
export type WaveScan =
	| {
			ok: true;
			wave: string;
			workDir: string;
			/** Derivation snapshot at scan time — the listing renders, never re-derives. */
			statuses: LaneStatus[];
			/** Owner is this session. */
			own: boolean;
			/** Owner is provably a dead session (or a pre-owner manifest), not this one. */
			priorSession: boolean;
			createdAt: string;
		}
	| { ok: false; wave: string; workDir: string; error: string };

/** Wave slugs discoverable in `workDir` from `*-manifest.json` filenames — sorted, no parsing, cheap enough for completion. */
export function waveSlugsIn(workDir: string): string[] {
	try {
		return fs
			.readdirSync(workDir)
			.filter((f) => f.endsWith("-manifest.json"))
			.map((f) => f.slice(0, -"-manifest.json".length))
			.sort((a, b) => a.localeCompare(b));
	} catch {
			return []; // unreadable dir = no suggestions, not a crash
	}
}

/**
 * Wave slugs in `workDir` that session `sid` dispatched (`ownerStatus` = `own`) — the statusbar's
 * adoption set at session start. An unreadable manifest contributes nothing.
 */
export function ownedWavesIn(workDir: string, sid: string, currentHost: string): string[] {
	const out: string[] = [];
	for (const wave of waveSlugsIn(workDir)) {
		try {
			if (ownerStatus(readManifest(workDir, wave).owner, sid, currentHost) === "own") out.push(wave);
		} catch {
			// corrupt manifest: not adopted — /lanes and the lanes tool surface the error loudly
		}
	}
	return out;
}

/**
 * Scan `workDirs` (deduped) for wave manifests, fail-soft per wave: a corrupt
 * manifest is listed with its error. Pure derivation per found wave.
 */
export function scanWaves(workDirs: string[], selfSid: string, currentHost: string, now: number): WaveScan[] {
	const out: WaveScan[] = [];
	const seen = new Set<string>();
	for (const workDir of [...new Set(workDirs)]) {
		for (const wave of waveSlugsIn(workDir)) {
			const key = `${workDir}/${wave}`;
			if (seen.has(key)) continue;
			seen.add(key);
			try {
				const m = readManifest(workDir, wave);
				const owner = ownerStatus(m.owner, selfSid, currentHost);
				out.push({
					ok: true,
					wave,
					workDir,
					statuses: deriveLanes(m.lanes, now),
					own: owner === "own",
					priorSession: owner === "dead" || owner === "unknown",
					createdAt: m.createdAt,
				});
			} catch (e: any) {
				out.push({ ok: false, wave, workDir, error: e.message });
			}
		}
	}
	return out.sort((a, b) => a.wave.localeCompare(b.wave));
}

/**
 * The bare `/lanes` scope: this session's own waves plus any wave it has observed
 * through a `lanes` call (`tracked` maps wave slug to workDir). Corrupt manifests
 * stay listed — they carry no owner to classify, and errors are never dropped.
 */
export function sessionScans(scans: WaveScan[], tracked: ReadonlyMap<string, string>): WaveScan[] {
	return scans.filter((sc) => !sc.ok || sc.own || tracked.get(sc.wave) === sc.workDir);
}

/**
 * Live, not-yet-settled lanes across every wave manifest in `workDir` — the
 * default-model cap's census. A dead dispatcher's detached lanes count; a
 * settled-but-unreleased wave does not; an unreadable manifest contributes
 * nothing. A corrupt transcript reads unsettled — that lane is still consuming.
 */
export function liveUnsettledLanes(workDir: string): Array<{ wave: string; lane: LaneRecord }> {
	const candidates: Array<{ wave: string; lane: LaneRecord }> = [];
	for (const wave of waveSlugsIn(workDir)) {
		let m: Manifest;
		try {
			m = readManifest(workDir, wave);
		} catch {
			continue; // unreadable manifest: no lanes to count
		}
		for (const lane of m.lanes) {
			if (lane.spawned && lane.pid !== null) candidates.push({ wave, lane });
		}
	}
	const probe = startIdBatch(candidates.map((c) => c.lane.pid!));
	const out: Array<{ wave: string; lane: LaneRecord }> = [];
	for (const c of candidates) {
		if (!probeAlive(probe, c.lane.pid!, c.lane.processStart)) continue; // dead or reused pid
		try {
			if (laneEvents(c.lane.eventsPath).fold.settled) continue;
		} catch {
			// corrupt transcript reads unsettled — the lane is still consuming
		}
		out.push(c);
	}
	return out;
}

export { parseEvents };
