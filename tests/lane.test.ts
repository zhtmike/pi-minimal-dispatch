/**
 * Unit tests for src/lane.ts — slug validation, brief validation, executable
 * resolution, argv construction, kill-target selection.
 * Run: node tests/lane.test.ts
 */

import * as fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import {
	assertActionParams,
	assertBriefTools,
	assertBriefXor,
	assertDefaultLaneCap,
	assertLaneTools,
	assertSlugs,
	buildLaneArgs,
	DEFAULT_LANE_TOOLS,
	defaultWaveOf,
	isDefaultModelPin,
	laneEnv,
	lanesCompletions,
	missingBriefs,
	missingBriefsError,
	PARAM_ACTIONS,
	parseLanesArgs,
	resolveExecutable,
	resolveLaneFilter,
	resolveLaneModels,
	resolveWaitMode,
	resolveResumes,
	selectKillTargets,
	toolEntries,
	waveClaimedError,
	writeInlineBriefs,
} from "../src/lane.ts";
import type { LaneParams, ScopedModel } from "../src/lane.ts";
import { processStartId, writeManifestAtomic } from "../src/derive.ts";
import type { LaneRecord, WaveScan } from "../src/derive.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
	if (cond) console.log(`ok   ${name}`);
	else {
		failures++;
		console.error(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
	}
}
function throwsWith(fn: () => unknown, needle: string): boolean {
	try {
		fn();
		return false;
	} catch (e: any) {
		return e.message.includes(needle);
	}
}

// --- assertSlugs -----------------------------------------------------------

check("slugs: valid wave + names pass", (() => { assertSlugs("wave-1", ["docs", "review-2"]); return true; })());
check("slugs: malformed listed per violation", throwsWith(() => assertSlugs("Bad_Slug", ["UP", "UP"]), "wave 'Bad_Slug'")
	&& throwsWith(() => assertSlugs("ok", ["UP", "UP"]), "duplicate lane 'UP'")
	&& throwsWith(() => assertSlugs("ok", ["a".repeat(65)]), "lane 'aaaa"));
check("slugs: duplicates reported even when well-formed", throwsWith(() => assertSlugs("w", ["lane", "lane"]), "duplicate lane 'lane'"));
check(
	"slugs: the refusal spells the shape and the start/end-alphanumeric rule",
	throwsWith(() => assertSlugs("-lead", ["ok"]), "must start and end alphanumeric") &&
		throwsWith(() => assertSlugs("trail-", ["docs-"]), "wave 'trail-', lane 'docs-'") &&
		throwsWith(() => assertSlugs("Bad_Slug", []), "lowercase letters/digits with hyphens inside"),
);

// --- missingBriefs ----------------------------------------------------------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-minimal-dispatch-lane-"));
fs.writeFileSync(path.join(tmp, "exists.md"), "brief");
const briefs = [
	{ name: "a", briefPath: path.join(tmp, "exists.md") },
	{ name: "b", briefPath: path.join(tmp, "gone.md") },
	{ name: "c", briefPath: path.join(tmp, "also-gone.md") },
];
check("briefs: every missing path listed, existing kept", (() => {
	const missing = missingBriefs(briefs);
	return missing.length === 2 && missing.includes(briefs[1].briefPath) && missing.includes(briefs[2].briefPath);
})());
check("briefs: a directory is not a brief", missingBriefs([{ name: "d", briefPath: tmp }]).length === 1);
check(
	"briefs: missing paths are resolved absolute (what the refusal names)",
	missingBriefs([{ name: "r", briefPath: "relative-gone.md" }], tmp)[0] === path.join(tmp, "relative-gone.md"),
);
const refusal = missingBriefsError(["/x/gone.md"]);
check(
	"briefs: refusal names paths and the parallel-batch remedy",
	refusal.includes("/x/gone.md") && refusal.includes("nothing spawned") && refusal.includes("parallel tool-call batch") && refusal.includes("re-run the same dispatch"),
	refusal,
);

// --- waveClaimedError ------------------------------------------------------

const claimed = waveClaimedError("w-1", "/x/w-1-manifest.json");
check(
	"claimed slug: cause names wave and manifest path",
	claimed.startsWith("wave 'w-1' already exists (/x/w-1-manifest.json)"),
	claimed,
);
check(
	"claimed slug: remedy names status, release, and the new-slug escape",
	claimed.includes("action='status'") && claimed.includes("action='release'") && claimed.includes("new slug"),
	claimed,
);

// --- resolveExecutable ------------------------------------------------------

const bin = path.join(tmp, "bin");
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, "good-bin"), "#!/bin/sh\nexit 0\n");
fs.chmodSync(path.join(bin, "good-bin"), 0o755);
fs.mkdirSync(path.join(bin, "dir-bin"), { recursive: true }); // X_OK passes on dirs — must be rejected
fs.writeFileSync(path.join(bin, "noexec-bin"), "#!/bin/sh\nexit 0\n"); // no +x
const prevPath = process.env.PATH;
process.env.PATH = bin;
check("executable: found and executable", resolveExecutable("good-bin", "piBin").endsWith("good-bin"));
check("executable: a directory on PATH is not an executable", throwsWith(() => resolveExecutable("dir-bin", "piBin"), "not found"));
check("executable: non-executable file is not found", throwsWith(() => resolveExecutable("noexec-bin", "timeoutBin"), "not found"));
check("executable: absent name errors naming it", throwsWith(() => resolveExecutable("definitely-absent", "piBin"), "'definitely-absent'"));
let piBinMsg = "";
try {
	resolveExecutable("definitely-absent", "piBin");
} catch (e: any) {
	piBinMsg = e.message;
}
check(
	"executable: not-found names its own config key only",
	throwsWith(() => resolveExecutable("definitely-absent", "timeoutBin"), "set config's timeoutBin") &&
		piBinMsg.includes("set config's piBin to its PATH-visible name") && !piBinMsg.includes("timeoutBin"),
	piBinMsg,
);
if (prevPath === undefined) delete process.env.PATH;
else process.env.PATH = prevPath;

// --- buildLaneArgs ----------------------------------------------------------

const cfg = { piBin: "pi" };
const SD = "/w/wv-sessions";
const lane = { name: "x", briefPath: "b.md", model: "m1", thinking: "high", deadlineSec: 42, tools: "read,bash", noExtensions: true, mcp: false };
const args = buildLaneArgs(lane, cfg, 42, 5, SD);
check(
	"argv: -k grace, deadline, fixed protocol (session dir + id under the slug), flags, resolved brief",
	args[0] === "-k" && args[1] === "5" && args[2] === "42" && args[3] === "pi" &&
		args.slice(4, 11).join(" ") === `--mode json --session-dir ${SD} --session-id x -ns` &&
		!args.includes("--no-session") &&
		args.includes("-ne") && args.includes("--tools") && args[args.indexOf("--tools") + 1] === "read,bash" &&
		args.includes("--no-mcp") && args.includes("--model") && args[args.indexOf("--model") + 1] === "m1" &&
		args.includes("--thinking") && args[args.indexOf("--thinking") + 1] === "high" &&
		args[args.length - 1] === `@${path.resolve("b.md")}`,
	JSON.stringify(args),
);
const bare = buildLaneArgs({ name: "x", briefPath: "b.md" }, cfg, 900, 5, SD);
check(
	"argv: omitted tools defaults to the read-only allowlist; omitted mcp spawns offline (--no-mcp); no fork flag",
	bare[bare.indexOf("--tools") + 1] === "read,grep,find,ls" && bare.includes("--no-mcp") && !bare.includes("--fork") && bare.length === 15,
	JSON.stringify(bare),
);
const online = buildLaneArgs({ name: "x", briefPath: "b.md", mcp: true }, cfg, 900, 5, SD);
check(
	"argv: mcp:true drops --no-mcp (explicit opt-in)",
	!online.includes("--no-mcp"),
	JSON.stringify(online),
);
const both = buildLaneArgs({ name: "x", briefPath: "b.md", model: "m1:low", thinking: "high" }, cfg, 900, 5, SD);
check(
	"argv: thinking passes through beside a `:level` model suffix (pi resolves precedence)",
	both[both.indexOf("--model") + 1] === "m1:low" && both[both.indexOf("--thinking") + 1] === "high",
	JSON.stringify(both),
);
const forked = buildLaneArgs({ name: "x", briefPath: "b.md" }, cfg, 900, 5, SD, { path: "/src/2026-12-03T09-07-10-760Z_x.jsonl" });
check(
	"argv: a continued lane forks its source right after the session flags, before -ns; a settled source adds no positional message",
	forked.slice(6, 13).join(" ") === `--session-dir ${SD} --session-id x --fork /src/2026-12-03T09-07-10-760Z_x.jsonl -ns` && forked.at(-1) === `@${path.resolve("b.md")}`,
	JSON.stringify(forked),
);
const notified = buildLaneArgs({ name: "x", briefPath: "b.md" }, cfg, 900, 5, SD, { path: "/src/2026-12-03T09-07-10-760Z_x.jsonl", notice: "\n[notice]" });
check(
	"argv: a failed source's notice is the lane's one positional message, after the brief",
	notified.at(-2) === `@${path.resolve("b.md")}` && notified.at(-1) === "\n[notice]" && notified.length === forked.length + 1,
	JSON.stringify(notified),
);
check(
	"child env: carries the lane marker over the parent env",
	(() => {
		process.env.TEST_MARKER = "present";
		const env = laneEnv();
		const ok = env.PI_MINIMAL_DISPATCH_CHILD === "1" && env.TEST_MARKER === "present";
		delete process.env.TEST_MARKER;
		return ok;
	})(),
);

// --- assertLaneTools -------------------------------------------------------

const L = (name: string, over: Partial<LaneParams> = {}): LaneParams => ({ name, briefPath: "b.md", ...over });

check("lane tools: default is the read-only allowlist", DEFAULT_LANE_TOOLS === "read,grep,find,ls");
check(
	"lane tools: parsing mirrors pi (split commas, trim, drop empties)",
	(() => {
		const a = toolEntries(L("x", { tools: "read, bash ,mcp__web__*" }));
		const b = toolEntries(L("x", { tools: " , " }));
		return a.join("|") === "read|bash|mcp__web__*" && b.length === 0;
	})(),
);
check(
	"lane tools: offline default lane (no tools, no mcp) passes",
	(() => { assertLaneTools([L("a")]); return true; })(),
);
check(
	"lane tools: mcp:true default tools are rejected as blind",
	throwsWith(() => assertLaneTools([L("web", { mcp: true })]), "lane 'web'") && throwsWith(() => assertLaneTools([L("web", { mcp: true })]), "no route to MCP tools"),
);
check(
	"lane tools: rejection names both remedies",
	throwsWith(() => assertLaneTools([L("web", { mcp: true })]), "codemode") && throwsWith(() => assertLaneTools([L("web", { mcp: true })]), "drop mcp:true"),
);
check("lane tools: mcp:false and omitted-mcp default tools pass", (() => { assertLaneTools([L("a", { mcp: false }), L("b", { tools: "read,bash", mcp: false }), L("c")]); return true; })());
check("lane tools: noExtensions:true skips the reach check even with mcp:true", (() => { assertLaneTools([L("a", { noExtensions: true, mcp: true })]); return true; })());
check(
	"lane tools: every exposure-independent reach route passes with mcp enabled",
	(() => {
		for (const tools of [
			"read,grep,find,ls,codemode",
			"read,tool_search",
			"read,grep,find,ls,codemode,mcp__websearch__*", // entry scopes a direct-exposure server
			"read,*", // catch-all pattern names codemode too
			"read, codemode", // trimmed like pi
		]) {
			assertLaneTools([L("x", { tools, mcp: true })]);
		}
		return true;
	})(),
);
check(
	"lane tools: mcp__ entries alone are not a route (exposure-dependent)",
	throwsWith(() => assertLaneTools([L("web", { tools: "read,grep,find,ls,mcp__websearch__*", mcp: true })]), "direct-exposure") &&
		throwsWith(() => assertLaneTools([L("web", { tools: "read,mcp__websearch__web_search", mcp: true })]), "no route to MCP tools") &&
		throwsWith(() => assertLaneTools([L("web", { tools: "read,mcp*", mcp: true })]), "no route to MCP tools") &&
		throwsWith(() => assertLaneTools([L("web", { tools: "read,read_mcp_resource", mcp: true })]), "no route to MCP tools"),
);
check(
	"lane tools: shell-quoted entries are rejected even offline",
	throwsWith(() => assertLaneTools([L("x", { tools: "'read','bash'", mcp: false })]), "shell quoting") &&
		throwsWith(() => assertLaneTools([L("web", { tools: "read,grep,find,ls,'mcp__websearch__*'", mcp: true })]), "shell quoting"),
);
check(
	"lane tools: +name/-name modifiers are rejected as silent widening",
	throwsWith(() => assertLaneTools([L("x", { tools: "+codemode" })]), "+name/-name modifiers") &&
		throwsWith(() => assertLaneTools([L("x", { tools: "+codemode" })]), "bash/edit/write") &&
		throwsWith(() => assertLaneTools([L("x", { tools: "read,-write", mcp: false })]), "+name/-name modifiers"),
);
check(
	"lane tools: empty allowlist is rejected",
	throwsWith(() => assertLaneTools([L("x", { tools: "" })]), "empty") && throwsWith(() => assertLaneTools([L("x", { tools: " , " })]), "empty"),
);
check(
	"lane tools: every offending lane is listed in one error",
	throwsWith(() => assertLaneTools([L("a", { mcp: false }), L("b", { mcp: true }), L("c", { mcp: true })]), "lane 'b'") &&
		throwsWith(() => assertLaneTools([L("a", { mcp: false }), L("b", { mcp: true }), L("c", { mcp: true })]), "lane 'c'"),
);

// --- selectKillTargets ------------------------------------------------------

function fakeLane(over: Partial<LaneRecord>): LaneRecord {
	return { name: "l", briefPath: "/dev/null", eventsPath: "/dev/null", errPath: "/dev/null", pid: 1, processStart: "s", startedAt: new Date().toISOString(), deadlineSec: 900, spawned: true, ...over };
}
const lanes = [
	fakeLane({ name: "killme", pid: 11 }),
	fakeLane({ name: "wrong-start", pid: 12, processStart: "other" }), // reused PID — must be skipped
	fakeLane({ name: "settled", pid: 13 }),
	fakeLane({ name: "never-spawned", pid: null, spawned: false }),
];
const targets = selectKillTargets(lanes, (l) => pidAliveFake(l), (l) => l.name === "settled");
function pidAliveFake(l: LaneRecord): boolean {
	return l.processStart === "s" && l.pid !== null;
}
check("kill targets: only spawned, start-matching, unsettled lanes", targets.length === 1 && targets[0].name === "killme");
check(
	"kill targets: a tombstoned-but-alive lane stays eligible (asking again re-signals it)",
	selectKillTargets([...lanes, fakeLane({ name: "tombstoned-alive", pid: 14, killedAt: new Date().toISOString() })], (l) => pidAliveFake(l), (l) => l.name === "settled").some((l) => l.name === "tombstoned-alive"),
);
check(
	"kill targets: filter intersects eligibility (untargeted lanes never selected)",
	(() => {
		const t = selectKillTargets(lanes, (l) => pidAliveFake(l), (l) => l.name === "settled", new Set(["wrong-start", "settled"]));
		return t.length === 0; // wrong-start fails liveness, settled is excluded — nothing eligible in the filter
	})(),
);
check(
	"kill targets: filter naming an eligible lane selects exactly it",
	selectKillTargets(lanes, (l) => pidAliveFake(l), (l) => l.name === "settled", new Set(["killme", "never-spawned"])).length === 1,
);

// --- assertActionParams ----------------------------------------------------

check(
	"action params: lane accepted by kill and collect, rejected elsewhere naming both",
	(() => {
		assertActionParams("kill", { lane: ["a"] });
		assertActionParams("collect", { lane: "a" });
		return (
			throwsWith(() => assertActionParams("status", { lane: ["a"] }), "applies only to: kill, collect") &&
			throwsWith(() => assertActionParams("wait", { lane: ["a"] }), "'lane'") &&
			throwsWith(() => assertActionParams("release", { lane: ["a"] }), "'release'")
		);
	})(),
);
check(
	"action params: waitMode accepted by wait only; the error names wait",
	(() => {
		assertActionParams("wait", { waitMode: "any" });
		assertActionParams("wait", { waitMode: "hold" });
		assertActionParams("status", {});
		return (
			throwsWith(() => assertActionParams("status", { waitMode: "any" }), "applies only to: wait") &&
			throwsWith(() => assertActionParams("kill", { waitMode: "all" }), "'kill'") &&
			throwsWith(() => assertActionParams("collect", { waitMode: "any" }), "'waitMode'")
		);
	})(),
);
check(
	"action params: kill with both lane and waitMode reports waitMode (one problem at a time)",
	throwsWith(() => assertActionParams("kill", { lane: ["a"], waitMode: "any" }), "applies only to: wait"),
);
check(
	"action params: waitMode value itself is validated on wait",
	throwsWith(() => assertActionParams("wait", { waitMode: "bogus" }), `waitMode must be "all", "hold", or "any"`),
);
check(
	"action params: the table is the one source — every action×parameter pair refuses exactly where the table says",
	(() => {
		const sample = { lane: ["a"], waitMode: "any", waitSec: 1, inlineMaxBytes: 0 };
		for (const action of ["status", "wait", "kill", "collect", "release"]) {
			for (const [name, value] of Object.entries(sample) as [keyof typeof sample, unknown][]) {
				let refused = false;
				try {
					assertActionParams(action, { [name]: value });
				} catch {
					refused = true;
				}
				if (refused !== !PARAM_ACTIONS[name].includes(action)) return false;
			}
		}
		return true;
	})(),
);
check(
	"resolveWaitMode: forwards the validated enum and defaults to all — the tool layer's single forwarding call",
	resolveWaitMode(undefined) === "all" &&
		resolveWaitMode("all") === "all" &&
		resolveWaitMode("hold") === "hold" &&
		resolveWaitMode("any") === "any" &&
		throwsWith(() => resolveWaitMode("sometimes"), `waitMode must be "all", "hold", or "any"`),
);
check(
	"action params: inlineMaxBytes accepted by collect only, rejected elsewhere naming collect",
	(() => {
		assertActionParams("collect", { inlineMaxBytes: 512 });
		assertActionParams("collect", { inlineMaxBytes: 0 });
		return throwsWith(() => assertActionParams("status", { inlineMaxBytes: 512 }), "applies only to: collect");
	})(),
);
check(
	"action params: inlineMaxBytes rejects negative and non-integer values",
	throwsWith(() => assertActionParams("collect", { inlineMaxBytes: -1 }), "integer >= 0") &&
		throwsWith(() => assertActionParams("collect", { inlineMaxBytes: 1.5 }), "integer >= 0") &&
		throwsWith(() => assertActionParams("collect", { inlineMaxBytes: "512" }), "integer >= 0"),
);
check(
	"action params: waitSec accepted by wait only, rejected elsewhere naming wait (no legacy silent-ignore)",
	(() => {
		assertActionParams("wait", { waitSec: 30 });
		return (
			throwsWith(() => assertActionParams("status", { waitSec: 30 }), "'waitSec'") &&
			throwsWith(() => assertActionParams("status", { waitSec: 30 }), "applies only to: wait") &&
			throwsWith(() => assertActionParams("kill", { waitSec: 30 }), "'kill'")
		);
	})(),
);

// --- resolveLaneFilter ------------------------------------------------------

const fl = ["alpha", "beta", "gamma"].map((name) => fakeLane({ name }));
check(
	"lane filter: undefined means no filter (whole wave)",
	resolveLaneFilter(fl, undefined) === undefined,
);
check(
	"lane filter: subset in manifest order, same records",
	(() => {
		const sub = resolveLaneFilter(fl, ["gamma", "alpha"])!;
		return sub.length === 2 && sub[0] === fl[0] && sub[1] === fl[2];
	})(),
);
check("lane filter: duplicates name a lane once", resolveLaneFilter(fl, ["beta", "beta"])!.length === 1);
check(
	"lane filter: unknown slug error lists the wave's valid lanes",
	throwsWith(() => resolveLaneFilter(fl, ["alpha", "nope"]), "unknown lane 'nope'") &&
		throwsWith(() => resolveLaneFilter(fl, ["alpha", "nope"]), "valid lanes: alpha, beta, gamma"),
);
check("lane filter: empty array is rejected, never a silent no-op", throwsWith(() => resolveLaneFilter(fl, []), "at least one lane"));
check(
	"lane filter: non-array shapes are boundary errors, not raw TypeErrors",
	throwsWith(() => resolveLaneFilter(fl, null as unknown as string[]), "must be an array of lane names") &&
		throwsWith(() => resolveLaneFilter(fl, "alpha" as unknown as string[]), "must be an array of lane names") &&
		throwsWith(() => resolveLaneFilter(fl, { name: "alpha" } as unknown as string[]), "must be an array of lane names") &&
		throwsWith(() => resolveLaneFilter(fl, ["alpha", 5] as unknown as string[]), "must be an array of lane names"),
);

// --- assertBriefTools ------------------------------------------------------

const bashBrief = path.join(tmp, "bash-brief.md");
fs.writeFileSync(bashBrief, "Run the checks:\n\n```bash\nnpm test\n```\n");
const textBrief = path.join(tmp, "text-brief.md");
fs.writeFileSync(textBrief, "Observed output:\n\n```text\n$ npm test\nall passed\n```\n");
const shBrief = path.join(tmp, "sh-brief.md");
fs.writeFileSync(shBrief, "```sh\nps -o lstart= -p 1\n```\n");

function BL(over: Partial<LaneParams>): LaneParams {
	return { name: "bl", briefPath: bashBrief, mcp: false, ...over };
}
check(
	"brief tools: fenced bash block without bash in tools is rejected",
	throwsWith(() => assertBriefTools([BL({})]), "grants no 'bash'"),
);
check(
	"brief tools: default tools (no bash) rejected on a fenced block too",
	throwsWith(() => assertBriefTools([{ name: "bl", briefPath: bashBrief }]), "read,grep,find,ls"),
);
check(
	"brief tools: bash granted passes the fenced block",
assertBriefTools([BL({ tools: "read,grep,find,ls,bash" })]) === undefined,
);
check(
	"brief tools: text-fenced output never demands bash",
assertBriefTools([{ name: "bl", briefPath: textBrief, mcp: false }]) === undefined,
);
check(
	"brief tools: sh fence rejected like bash",
	throwsWith(() => assertBriefTools([{ name: "bl", briefPath: shBrief, mcp: false }]), "fenced bash/shell"),
);
check(
	"brief tools: every offending lane is listed",
	throwsWith(() => assertBriefTools([BL({}), BL({ name: "bl2" })]), "lane 'bl2'"),
);
const inlineBrief = path.join(tmp, "inline-brief.md");
fs.writeFileSync(inlineBrief, "Judge, never run: the payload says `git worktree add -b` and `ps -o lstart= -p 1`.\n");
const infoBrief = path.join(tmp, "info-brief.md");
fs.writeFileSync(infoBrief, "```bash title=example\ngit status\n```\n");
const prefixBrief = path.join(tmp, "prefix-brief.md");
fs.writeFileSync(prefixBrief, "```bashscript\nnot a shell fence\n```\n");
check(
	"brief tools: inline backticks, info-string fences, and prefix lookalikes never demand bash",
	assertBriefTools([{ name: "i", briefPath: inlineBrief, mcp: false }, { name: "n", briefPath: infoBrief, mcp: false }, { name: "p", briefPath: prefixBrief, mcp: false }]) === undefined,
);
check(
	"brief tools: a wildcard tools entry granting bash passes a fenced block",
	assertBriefTools([BL({ tools: "read,*" })]) === undefined,
);
check(
	"brief tools: an inline brief's fenced bash block demands bash too",
	throwsWith(() => assertBriefTools([{ name: "ib", brief: "run:\n```bash\nnpm i\n```\n" }]), "grants no 'bash'"),
);

// --- assertBriefXor ---------------------------------------------------------

check("brief xor: briefPath alone passes", (() => { assertBriefXor([L("a")]); return true; })());
check("brief xor: brief alone passes", (() => { assertBriefXor([L("a", { brief: "do it", briefPath: undefined })]); return true; })());
check(
	"brief xor: both given is refused, naming both params and the conflict",
	throwsWith(() => assertBriefXor([L("a", { brief: "x" })]), "briefPath or brief") &&
		throwsWith(() => assertBriefXor([L("a", { brief: "x" })]), "both given"),
);
check("brief xor: neither given is refused", throwsWith(() => assertBriefXor([{ name: "a" }]), "neither given"));
check("brief xor: an empty brief is neither — refused as empty, not spawned", throwsWith(() => assertBriefXor([{ name: "a", brief: "" }]), "must not be empty"));
check(
	"brief xor: every offending lane is listed",
	throwsWith(() => assertBriefXor([{ name: "a" }, L("b", { brief: "x" }), L("c", { brief: "y" })]), "lane 'c'"),
);
check("briefs: an inline-brief lane needs no file", missingBriefs([{ name: "i", brief: "x" }]).length === 0);

// --- writeInlineBriefs ------------------------------------------------------

{
	const wl = fs.mkdtempSync(path.join(os.tmpdir(), "pi-minimal-dispatch-inline-"));
	const inline = [L("docs", { brief: "# brief\nread the module\n", briefPath: undefined }), L("filed", { briefPath: path.join(wl, "f.md") })];
	writeInlineBriefs("wv", inline, wl);
	check(
		"inline briefs: content written verbatim to <wave>-<name>-brief.md, path recorded as briefPath",
		inline[0].briefPath === path.join(wl, "wv-docs-brief.md") && fs.readFileSync(inline[0].briefPath!, "utf8") === "# brief\nread the module\n",
		JSON.stringify(inline[0]),
	);
	check(
		"inline briefs: lanes with briefPath are untouched",
		!fs.existsSync(path.join(wl, "f.md")) && inline[1].briefPath === path.join(wl, "f.md"),
	);
	const notDir = path.join(wl, "not-a-dir");
	fs.writeFileSync(notDir, "x");
	check(
		"inline briefs: a failed write aborts loudly naming the lane, path, and rollback",
		throwsWith(() => writeInlineBriefs("wv", [L("docs", { brief: "x" })], notDir), "could not write lane 'docs' brief") &&
			throwsWith(() => writeInlineBriefs("wv", [L("docs", { brief: "x" })], notDir), "nothing spawned, the wave slug was freed"),
	);
	fs.rmSync(wl, { recursive: true, force: true });
}

// --- resolveResumes: the continue refusals -------------------------------------

{
	const wd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-minimal-dispatch-resume-"));
	const sd = path.join(wd, "src-sessions");
	fs.mkdirSync(sd);
	const dead = spawnSync("sh", ["-c", "exit 0"]);
	const live = spawn("sleep", ["30"], { stdio: "ignore" });
	await new Promise((r) => setTimeout(r, 200));
	const eventsOf = (name: string, settled: boolean) => {
		const p = path.join(wd, `src-${name}.events.jsonl`);
		fs.writeFileSync(p, JSON.stringify({ type: "session", id: name }) + "\n" + (settled ? JSON.stringify({ type: "agent_settled", aborted: false }) + "\n" : ""));
		return p;
	};
	const rec = (name: string, over: Partial<LaneRecord>): LaneRecord => ({
		name, briefPath: "/dev/null", eventsPath: eventsOf(name, name !== "run"), errPath: path.join(wd, `src-${name}.err`),
		pid: dead.pid, processStart: null, startedAt: new Date().toISOString(), deadlineSec: 900, spawned: true, ...over,
	});
	const sessionFile = (lane: string, cwd: string, stamp = "2026-12-03T09-07-10-760Z") => {
		const p = path.join(sd, `${stamp}_${lane}.jsonl`);
		fs.writeFileSync(p, JSON.stringify({ type: "session", version: 3, id: lane, timestamp: stamp, cwd }) + "\n");
		return p;
	};
	const okFile = sessionFile("ok", process.cwd());
	const plainFile = sessionFile("plain", process.cwd());
	sessionFile("multi", process.cwd(), "2026-12-03T09-00-00-000Z");
	sessionFile("multi", process.cwd(), "2026-12-03T09-05-00-000Z");
	sessionFile("far", "/elsewhere");
	// Failed sources, one per shape the notice must tell apart: dead with no tool in flight, dead with a
	// tool in flight (bash spawns a detached child, read does not), and a tombstoned kill. Their events
	// are written after rec(): rec stamps every lane settled unless it is "run".
	const toolStart = (name: string, tool: string) => JSON.stringify({ type: "tool_execution_start", toolCallId: "c1", toolName: tool, args: {} });
	const failedEvents = (name: string, tool?: string) =>
		fs.writeFileSync(path.join(wd, `src-${name}.events.jsonl`), JSON.stringify({ type: "session", id: name }) + "\n" + (tool === undefined ? "" : toolStart(name, tool) + "\n"));
	for (const name of ["dead", "hung", "stuck", "tokill"]) sessionFile(name, process.cwd());
	writeManifestAtomic({
		version: 1, wave: "src", workDir: wd, createdAt: new Date().toISOString(),
		lanes: [
			rec("ok", { model: "m1" }),
			rec("plain", {}),
			rec("run", { pid: live.pid, processStart: processStartId(live.pid!) }),
			rec("nosess", {}),
			rec("multi", {}),
			rec("far", {}),
			rec("unborn", { spawned: false, spawnError: "ENOENT pi" }),
			rec("dead", {}),
			rec("hung", {}),
			rec("stuck", {}),
			rec("tokill", { killedAt: new Date().toISOString() }),
		],
	});
	failedEvents("dead");
	failedEvents("hung", "bash");
	failedEvents("stuck", "read");
	failedEvents("tokill", "bash");
	const R = (name: string, resume?: string): LaneParams => ({ name, briefPath: "b.md", ...(resume !== undefined ? { resume } : {}) });
	const refusal = (resume: string): string => {
		try {
			resolveResumes([R("a", resume)], wd);
			return "";
		} catch (e: any) {
			return e.message;
		}
	};
	const src = resolveResumes([R("a", "src/ok"), R("b", "src/plain"), R("c")], wd);
	check(
		"resolveResumes: a continued lane maps to its source session file and the source's model pin; an unpinned source stays unpinned; fresh lanes are absent",
		src.get("a")?.path === okFile && src.get("a")?.model === "m1" && src.get("b")?.path === plainFile && src.get("b")?.model === undefined && !src.has("c") && src.size === 2 && src.get("a")?.notice === undefined,
		JSON.stringify([...src]),
	);
	const notices = resolveResumes([R("d", "src/dead"), R("h", "src/hung"), R("s", "src/stuck"), R("k", "src/tokill")], wd);
	const noticeOf = (name: string) => notices.get(name)?.notice ?? "";
	check(
		"resolveResumes: a failed source's notice names its ref and cause, and claims no tool when none was in flight",
		noticeOf("d").startsWith("\n[pi-minimal-dispatch] This message continues lane 'src/dead', whose previous run ended failed:crashed") && !noticeOf("d").includes("in flight"),
		noticeOf("d"),
	);
	check(
		"resolveResumes: a tool in flight is named; only bash warns that its command may outlive the run",
		noticeOf("h").includes("bash step was in flight") && noticeOf("h").includes("may outlive the run") && noticeOf("s").includes("read step was in flight") && !noticeOf("s").includes("outlive"),
		JSON.stringify([noticeOf("h"), noticeOf("s")]),
	);
	check(
		"resolveResumes: a tombstoned source's notice names the kill and the bash step, and never warns the command outlived it — its dispose ran",
		noticeOf("k").includes("failed:killed") && noticeOf("k").includes("bash step was in flight") && !noticeOf("k").includes("outlive"),
		noticeOf("k"),
	);
	check(
		"resolveResumes (1): malformed values name the expected shape",
		refusal("ok").includes("lane 'a': resume 'ok' — expected '<wave>/<lane>' with kebab-case slugs") &&
			refusal("src/ok/extra").includes("expected '<wave>/<lane>'") &&
			refusal("Bad/ok").includes("expected '<wave>/<lane>'"),
	);
	check(
		"resolveResumes (2): an unknown wave is the unknown-wave refusal, listing live waves",
		refusal("nope/ok").includes("lane 'a': resume 'nope/ok' — unknown wave 'nope'") && refusal("nope/ok").includes("live waves: src"),
		refusal("nope/ok"),
	);
	check(
		"resolveResumes (3): an unknown lane lists the wave's lanes",
		refusal("src/nolane").includes("unknown lane 'nolane' in wave 'src' — valid lanes: ok, plain, run, nosess, multi, far, unborn, dead, hung, stuck, tokill"),
		refusal("src/nolane"),
	);
	check(
		"resolveResumes (4): a running source is refused — wait or kill first",
		refusal("src/run").includes("lane 'src/run' is running — wait or kill first"),
		refusal("src/run"),
	);
	check(
		"resolveResumes (5): no session file names the dir and the causes; a never-spawned source reads the same",
		refusal("src/nosess").includes(`no session file for 'src/nosess' in ${sd} — dispatched before sessions were persisted, killed before the first write, or its session files were deleted by hand`) &&
			refusal("src/unborn").includes("no session file for 'src/unborn'"),
		refusal("src/nosess"),
	);
	check(
		"resolveResumes (6): several matching files fail closed, naming them",
		refusal("src/multi").includes("2 session files match (") && refusal("src/multi").includes("keep exactly one"),
		refusal("src/multi"),
	);
	check(
		"resolveResumes (7): a session recorded in another cwd names the directory to run from",
		refusal("src/far").includes("that session was recorded in /elsewhere — run from there"),
		refusal("src/far"),
	);
	check(
		"resolveResumes: refusals aggregate across lanes into one error, one line each",
		(() => {
			try {
				resolveResumes([R("a", "ok"), R("b", "src/run"), R("c", "src/ok")], wd);
				return false;
			} catch (e: any) {
				const lines = e.message.split("\n");
				return lines.length === 2 && lines[0].startsWith("lane 'a':") && lines[1].startsWith("lane 'b':");
			}
		})(),
	);
	try {
		live.kill("SIGKILL");
	} catch {}
	fs.rmSync(wd, { recursive: true, force: true });
}

fs.rmSync(tmp, { recursive: true, force: true });

// --- /lanes parsing + two-level completion -----------------------------------

check(
	"parseLanesArgs: empty, wave only, wave+lane; extra whitespace collapses",
	(() => {
		const e = parseLanesArgs("");
		const w = parseLanesArgs("  survey  ");
		const wl = parseLanesArgs(" survey docs ");
		return e.wave === undefined && e.lane === undefined && w.wave === "survey" && w.lane === undefined && wl.wave === "survey" && wl.lane === "docs";
	})(),
);
check(
	"parseLanesArgs: three arguments fail loudly",
	(() => {
		try {
			parseLanesArgs("a b c");
			return false;
		} catch (e: any) {
			return e.message.includes("at most two arguments");
		}
	})(),
);
check(
	"completions level 1: wave slugs filtered, deduped, sorted; values end in the separator",
	(() => {
		const out = lanesCompletions("al", ["beta", "alpha", "alpha"], () => []);
		return JSON.stringify(out) === JSON.stringify([{ value: "alpha ", label: "alpha" }]);
	})(),
);
check(
	"completions whitespace: leading blanks and runs collapse without losing the trailing-space level commit",
	(() => {
		const all = lanesCompletions("  ", ["beta", "alpha"], () => []);
		const lead = lanesCompletions(" al", ["beta", "alpha", "gamma"], () => []);
		const dbl = lanesCompletions("alpha  ", ["alpha"], (w) => (w === "alpha" ? ["docs", "search"] : []));
		return (
			JSON.stringify(all) === JSON.stringify([{ value: "alpha ", label: "alpha" }, { value: "beta ", label: "beta" }]) &&
			JSON.stringify(lead) === JSON.stringify([{ value: "alpha ", label: "alpha" }]) &&
			JSON.stringify(dbl) === JSON.stringify([
				{ value: "alpha docs", label: "docs" },
				{ value: "alpha search", label: "search" },
			])
		);
	})(),
);
check(
	"completions level 2: a trailing space completes lane names with full-replacement values",
	(() => {
		const out = lanesCompletions("alpha ", ["alpha"], (w) => (w === "alpha" ? ["docs", "search"] : []));
		return JSON.stringify(out) === JSON.stringify([
			{ value: "alpha docs", label: "docs" },
			{ value: "alpha search", label: "search" },
		]);
	})(),
);
check(
	"completions level 2: prefix filters lanes; three tokens and unknown waves complete nothing",
	lanesCompletions("alpha d", ["alpha"], (w) => (w === "alpha" ? ["docs", "search"] : [])).length === 1 &&
		lanesCompletions("a b c", ["alpha"], () => ["x"]).length === 0 &&
		lanesCompletions("nope ", ["alpha"], () => []).length === 0,
);

const scan = (wave: string, ok: boolean, prior = false, own = !prior): WaveScan =>
	ok
		? { ok: true, wave, workDir: `/w/${wave}`, statuses: [], own, priorSession: prior, createdAt: "2026-01-01T00:00:00Z" }
		: { ok: false, wave, workDir: `/w/${wave}`, error: "boom" };
check(
	"defaultWaveOf: the lone readable wave defaults; otherwise the wave list",
	(() => {
		const d = (s: WaveScan[]) => defaultWaveOf(s);
		return (
			d([]) === undefined &&
			JSON.stringify(d([scan("survey", true)])) === JSON.stringify({ wave: "survey", workDir: "/w/survey" }) &&
			JSON.stringify(d([scan("survey", true, true)])) === JSON.stringify({ wave: "survey", workDir: "/w/survey" }) &&
			d([scan("survey", false)]) === undefined &&
			d([scan("a", true), scan("b", true)]) === undefined
		);
	})(),
);

// --- isDefaultModelPin: the cap's tier classification ------------------------

check("isDefaultModelPin: an omitted pin always counts", isDefaultModelPin(undefined, "zai", "glm-5.3") && isDefaultModelPin("", "zai", "glm-5.3"));
check("isDefaultModelPin: a provider-qualified default pin counts", isDefaultModelPin("zai/glm-5.3", "zai", "glm-5.3"));
check(
	"isDefaultModelPin: a :level-suffixed default pin counts (suffix stripped)",
	isDefaultModelPin("glm-5.3:high", "zai", "glm-5.3") && isDefaultModelPin("zai/glm-5.3:high", "zai", "glm-5.3"),
);
check(
	"isDefaultModelPin: a literal :thinking suffix is not a level word — pi keeps it in the id",
	!isDefaultModelPin("glm-5.3:thinking", "zai", "glm-5.3"),
);
check("isDefaultModelPin: a non-default pin never counts", !isDefaultModelPin("zai/glm-5.3-flash", "zai", "glm-5.3"));
check(
	"isDefaultModelPin: a colon suffix that is not a level word stays in the id",
	isDefaultModelPin("qwen3-coder:exacto", "zai", "qwen3-coder:exacto") && !isDefaultModelPin("qwen3-coder:exacto", "zai", "qwen3-coder"),
);
check(
	"isDefaultModelPin: a literal colon pin compares whole before the suffix strip",
	isDefaultModelPin("qwen/coder:max", "qwen", "coder:max"),
);
check(
	"isDefaultModelPin: either setting empty → explicit pins never count, omitted still do",
	!isDefaultModelPin("glm-5.3", undefined, "glm-5.3") && !isDefaultModelPin("glm-5.3", "zai", undefined) && !isDefaultModelPin("zai/glm-5.3", "", "glm-5.3") && isDefaultModelPin(undefined, undefined, undefined),
);

// --- resolveLaneModels: config's default + the session's scoped set ----------

{
	const KEY = "zai/glm-5.3-flash:max";
	const scoped: ScopedModel[] = [
		{ provider: "zai", id: "glm-5.4" },
		{ provider: "zai", id: "glm-5.3-flash" },
	];
	const lp = (name: string, extra: Partial<LaneParams> = {}): LaneParams => ({ name, briefPath: `/tmp/${name}.md`, ...extra });
	const src = (file: string, model?: string) => ({ path: `/w/w-sessions/${file}`, ...(model !== undefined ? { model } : {}) });
	const resumes = new Map([
		["cont", src("1_a.jsonl", "zai/glm-5.3-flash")],
		["cont-default", src("1_b.jsonl")],
		["cont-pinned", src("1_c.jsonl", "zai/glm-5.3-flash")],
	]);
	const run = (lanes: LaneParams[], cfg: { defaultLaneModel?: string } = {}, set: readonly ScopedModel[] = scoped) => resolveLaneModels(lanes, cfg, resumes, set);

	const lanes = [lp("fresh"), lp("empty", { model: "" }), lp("pinned", { model: "zai/glm-5.4" }), lp("cont", { resume: "w/a" }), lp("cont-pinned", { resume: "w/c", model: "zai/glm-5.4" })];
	run(lanes, { defaultLaneModel: KEY });
	const [fresh, empty, pinned, cont, contPinned] = lanes;
	check(
		"resolveLaneModels: a fresh lane without a pin takes the config key, its suffix promoted to thinking",
		fresh.model === "zai/glm-5.3-flash" && fresh.thinking === "max" && fresh.modelProvider === "zai",
	);
	check("resolveLaneModels: an empty-string model is no pin — it takes the key like the other readers treat it", empty.model === "zai/glm-5.3-flash" && empty.thinking === "max");
	check("resolveLaneModels: an explicit pin stands", pinned.model === "zai/glm-5.4" && pinned.modelProvider === "zai");
	check("resolveLaneModels: a resumed lane without a pin stays unpinned, whatever its source pinned", cont.model === undefined && cont.modelProvider === undefined);
	check("resolveLaneModels: a resumed lane's explicit pin stands over key and source", contPinned.model === "zai/glm-5.4");
	const freshArgv = buildLaneArgs(fresh, cfg, 900, 5, SD);
	check(
		"resolveLaneModels: the effective pin reaches the spawn argv, provider-bound with the promoted level",
		freshArgv[freshArgv.indexOf("--provider") + 1] === "zai" &&
			freshArgv[freshArgv.indexOf("--model") + 1] === "zai/glm-5.3-flash" &&
			freshArgv[freshArgv.indexOf("--thinking") + 1] === "max",
	);
	const contArgv = buildLaneArgs(cont, cfg, 900, 5, SD, resumes.get("cont"));
	check("resolveLaneModels: a resumed lane still forks with no --model — pi restores the source's model", !contArgv.includes("--model") && contArgv.includes("--fork"));

	const casePin = [lp("a", { model: "ZAI/Glm-5.4" })];
	run(casePin, {});
	check("resolveLaneModels: a provider/id pin passes and canonicalises to the scoped spelling", casePin[0].model === "zai/glm-5.4" && casePin[0].modelProvider === "zai");
	const barePin = [lp("a", { model: "glm-5.4" })];
	run(barePin, {});
	check("resolveLaneModels: a bare id resolves to its single scoped provider", barePin[0].model === "zai/glm-5.4" && barePin[0].modelProvider === "zai");
	const suffixPin = [lp("a", { model: "glm-5.4:high" })];
	run(suffixPin, {});
	check("resolveLaneModels: a :thinking suffix is promoted out of the model text", suffixPin[0].model === "zai/glm-5.4" && suffixPin[0].thinking === "high");
	const noInherit = [lp("a", { model: "zai/glm-5.4" })];
	run(noInherit, {});
	check("resolveLaneModels: an explicit pin without a suffix gains none from the scoped entry", noInherit[0].model === "zai/glm-5.4" && noInherit[0].thinking === undefined);
	const literal = [lp("a", { model: "coder:max" })];
	run(literal, {}, [{ provider: "qwen", id: "coder:max" }]);
	check(
		"resolveLaneModels: a literal :max-suffixed id resolves by its full text, suffix kept in the model",
		literal[0].model === "qwen/coder:max" && literal[0].thinking === undefined && literal[0].modelProvider === "qwen",
	);
	const padded = [lp("a", { model: "  zai/glm-5.4  " })];
	run(padded, {});
	check("resolveLaneModels: whitespace around a pin trims before matching", padded[0].model === "zai/glm-5.4" && padded[0].modelProvider === "zai");
	const gateway = [lp("a", { model: "zai/glm-5.4" })];
	run(gateway, {}, [{ provider: "openrouter", id: "zai/glm-5.4" }]);
	check("resolveLaneModels: a slash-bearing id resolves as a bare id when no provider prefix matches", gateway[0].model === "openrouter/zai/glm-5.4" && gateway[0].modelProvider === "openrouter");
	const split = [lp("a", { model: "a/b/c" })];
	run(split, {}, [
		{ provider: "A", id: "b/c" },
		{ provider: "a/b", id: "C" },
	]);
	check("resolveLaneModels: several provider splits resolve by the longest provider", split[0].model === "a/b/C" && split[0].modelProvider === "a/b");

	// The child resolves --model catalogue-wide: a literal `:level` id would beat
	// base+level, and a slash-bearing id would split at another provider.
	const promoted = [lp("a", { model: "coder:max" })];
	run(promoted, {}, [{ provider: "qwen", id: "coder" }]);
	const promotedArgv = buildLaneArgs(promoted[0], cfg, 900, 5, SD);
	check(
		"resolveLaneModels: a stripped suffix leaves the --model text, so no literal id can capture it",
		promoted[0].model === "qwen/coder" &&
			promoted[0].thinking === "max" &&
			promotedArgv[promotedArgv.indexOf("--model") + 1] === "qwen/coder" &&
			promotedArgv[promotedArgv.indexOf("--thinking") + 1] === "max",
	);
	const pinnedThinking = [lp("a", { model: "glm-5.4:high", thinking: "low" })];
	run(pinnedThinking, {});
	const pinnedThinkingArgv = buildLaneArgs(pinnedThinking[0], cfg, 900, 5, SD);
	check(
		"resolveLaneModels: an explicit thinking pin wins while the suffix still leaves the model text",
		pinnedThinking[0].model === "zai/glm-5.4" && pinnedThinking[0].thinking === "low" && pinnedThinkingArgv[pinnedThinkingArgv.indexOf("--model") + 1] === "zai/glm-5.4",
	);
	const nested = [lp("a", { model: "b/c" })];
	run(nested, {}, [{ provider: "a", id: "b/c" }]);
	const nestedArgv = buildLaneArgs(nested[0], cfg, 900, 5, SD);
	check(
		"resolveLaneModels: a slash-bearing id is provider-bound so pi cannot split it at another provider",
		nested[0].model === "a/b/c" && nested[0].modelProvider === "a" && nestedArgv[nestedArgv.indexOf("--provider") + 1] === "a" && nestedArgv[nestedArgv.indexOf("--model") + 1] === "a/b/c",
	);

	check(
		"resolveLaneModels: an unknown pin refuses, naming the lane, the pin and the allowed list",
		throwsWith(() => run([lp("a", { model: "nope" })]), "lane 'a': model 'nope' is not in this session's scoped models") &&
			throwsWith(() => run([lp("a", { model: "nope" })]), "zai/glm-5.4, zai/glm-5.3-flash"),
	);
	const many: ScopedModel[] = Array.from({ length: 12 }, (_, i) => ({ provider: "p", id: `m${i}` }));
	let manyMsg = "";
	try {
		run([lp("a", { model: "nope" })], {}, many);
	} catch (e: any) {
		manyMsg = e.message;
	}
	check(
		"resolveLaneModels: the allowed list is bounded — first 10, then a count pointing at /scoped-models",
		manyMsg.includes("p/m9") && !manyMsg.includes("p/m10") && manyMsg.includes("(+2 more") && manyMsg.includes("/scoped-models"),
	);
	check(
		"resolveLaneModels: an ambiguous bare id refuses and names the candidates",
		throwsWith(() => run([lp("a", { model: "glm-5.4" })], {}, [
			{ provider: "zai", id: "glm-5.4" },
			{ provider: "openrouter", id: "glm-5.4" },
		]), "matches several scoped models") &&
			throwsWith(() => run([lp("a", { model: "glm-5.4" })], {}, [
				{ provider: "zai", id: "glm-5.4" },
				{ provider: "openrouter", id: "glm-5.4" },
			]), "openrouter/glm-5.4"),
	);
	check(
		"resolveLaneModels: an ambiguous config default names the key",
		throwsWith(() => run([lp("a")], { defaultLaneModel: "glm-5.4" }, [
			{ provider: "zai", id: "glm-5.4" },
			{ provider: "openrouter", id: "glm-5.4" },
		]), "config defaultLaneModel 'glm-5.4' matches several scoped models"),
	);
	let configMsg = "";
	try {
		run([lp("a")], { defaultLaneModel: "zai/nope" });
	} catch (e: any) {
		configMsg = e.message;
	}
	check(
		"resolveLaneModels: a refused defaultLaneModel names the key and both config files",
		configMsg.includes("config defaultLaneModel 'zai/nope'") &&
			configMsg.includes("pi-minimal-dispatch.json") &&
			configMsg.includes(".pi/pi-minimal-dispatch.json"),
	);
	check("resolveLaneModels: a resumed lane's explicit out-of-scope pin refuses", throwsWith(() => run([lp("cont", { resume: "w/a", model: "nope" })]), "lane 'cont': model 'nope'"));
	let aggregate = "";
	try {
		run([lp("one", { model: "nope1" }), lp("two", { model: "nope2" })]);
	} catch (e: any) {
		aggregate = e.message;
	}
	check("resolveLaneModels: refusals aggregate per lane", aggregate.includes("lane 'one'") && aggregate.includes("lane 'two'") && aggregate.split("\n").length === 2);

	const unset = [lp("fresh"), lp("cont", { resume: "w/a" })];
	run(unset);
	check("resolveLaneModels: an unset key leaves every lane as passed", unset.every((l) => l.model === undefined));
	const free = [lp("a", { model: "whatever/model" }), lp("b")];
	run(free, { defaultLaneModel: KEY }, []);
	check("resolveLaneModels: an empty scoped set leaves pins untouched and still applies the config key", free[0].model === "whatever/model" && free[1].model === KEY);

	// The cap reads the effective pin: canonicalisation keeps it honest.
	const cap = { cap: 1, existing: () => [{ wave: "w1", lane: { name: "a", model: undefined } }], provider: "zai", model: "glm-5.4", resumes };
	const inherited = [lp("fresh")];
	run(inherited);
	check(
		"resolveLaneModels: an unpinned lane still counts against maxDefaultLanes",
		throwsWith(() => assertDefaultLaneCap({ ...cap, incoming: inherited }), "fresh (this wave)"),
	);
	const keyed = [lp("keyed")];
	run(keyed, { defaultLaneModel: "zai/glm-5.3-flash" });
	try {
		assertDefaultLaneCap({ ...cap, incoming: keyed }); // 1 existing + 0 default-tier new = 1 ≤ 1
		check("resolveLaneModels: under the config key an unpinned lane stops counting against maxDefaultLanes", true);
	} catch (e: any) {
		check("resolveLaneModels: under the config key an unpinned lane stops counting against maxDefaultLanes", false, e.message);
	}
	const canonicalDefault = [lp("def", { model: "zai/glm-5.4" })];
	run(canonicalDefault);
	check(
		"resolveLaneModels: a canonical default pin still counts against maxDefaultLanes",
		throwsWith(() => assertDefaultLaneCap({ ...cap, incoming: canonicalDefault }), "def (this wave)"),
	);
	const otherProvider = [lp("other", { model: "glm-5.4" })];
	run(otherProvider, {}, [{ provider: "openrouter", id: "glm-5.4" }]);
	let otherPassed = true;
	try {
		assertDefaultLaneCap({ ...cap, incoming: otherProvider });
	} catch {
		otherPassed = false;
	}
	check(
		"resolveLaneModels: a bare pin resolving to another provider stops counting against maxDefaultLanes",
		otherProvider[0].model === "openrouter/glm-5.4" && otherPassed,
	);
	const literalDefault = [lp("lit", { model: "coder:max" })];
	run(literalDefault, {}, [{ provider: "qwen", id: "coder:max" }]);
	check(
		"resolveLaneModels: a literal-colon default id is compared whole by the cap",
		literalDefault[0].model === "qwen/coder:max" && isDefaultModelPin(literalDefault[0].model, "qwen", "coder:max"),
	);
	check(
		"resolveLaneModels: a continuation of an unpinned source still counts as default tier under the key",
		throwsWith(() => assertDefaultLaneCap({ ...cap, incoming: [lp("cont-default", { resume: "w/b" })] }), "cont-default (this wave)"),
	);
}

// --- assertDefaultLaneCap: the pre-claim refusal -----------------------------

{
	const lp = (name: string, model?: string): LaneParams => ({ name, briefPath: `/tmp/${name}.md`, ...(model !== undefined ? { model } : {}) });
	const existing = [
		{ wave: "w1", lane: { name: "a", model: undefined } }, // inherited default
		{ wave: "w1", lane: { name: "b", model: "zai/glm-5.3" } }, // explicit default
		{ wave: "w2", lane: { name: "c", model: "zai/glm-5.3-flash" } }, // other tier — never counts
	];
	const cap3 = { cap: 3, existing: () => existing, provider: "zai", model: "glm-5.3" };

	try {
		assertDefaultLaneCap({ ...cap3, incoming: [lp("x")] }); // 2 existing + 1 new = 3 ≤ 3
		check("assertDefaultLaneCap: at the cap passes", true);
	} catch (e: any) {
		check("assertDefaultLaneCap: at the cap passes", false, e.message);
	}
	check(
		"assertDefaultLaneCap: over the cap refuses naming existing wave/lane and the new lane",
		throwsWith(
			() => assertDefaultLaneCap({ ...cap3, incoming: [lp("x"), lp("y")] }),
			"w1/a",
			) &&
			throwsWith(() => assertDefaultLaneCap({ ...cap3, incoming: [lp("x"), lp("y")] }), "w1/b") &&
			throwsWith(() => assertDefaultLaneCap({ ...cap3, incoming: [lp("x"), lp("y")] }), "y (this wave)") &&
			throwsWith(() => assertDefaultLaneCap({ ...cap3, incoming: [lp("x"), lp("y")] }), "maxDefaultLanes=3"),
	);
	check(
		"assertDefaultLaneCap: the refusal does not name non-default-tier lanes",
		!throwsWith(() => assertDefaultLaneCap({ ...cap3, incoming: [lp("x"), lp("y")] }), "w2/c"),
	);
	try {
		assertDefaultLaneCap({ ...cap3, incoming: [lp("x"), lp("y", "zai/glm-5.3-flash"), lp("z", "zai/glm-5.3-flash")] }); // only x counts → 2+1 = 3 ≤ 3
		check("assertDefaultLaneCap: non-default pins in the new wave do not count", true);
	} catch (e: any) {
		check("assertDefaultLaneCap: non-default pins in the new wave do not count", false, e.message);
	}
	try {
		let censusCalled = false;
		const census = () => {
			censusCalled = true;
			return existing;
		};
		assertDefaultLaneCap({ cap: 3, existing: census, provider: "zai", model: "glm-5.3", incoming: [lp("x", "other/model"), lp("y", "other/model")] });
		check("assertDefaultLaneCap: zero incoming default-tier lanes never refuses, no census run", !censusCalled);
	} catch (e: any) {
		check("assertDefaultLaneCap: zero incoming default-tier lanes never refuses, no census run", false, e.message);
	}
	// A resumed lane without `model` counts as pinned to its source's pin — never wider than the source tier.
	const resumed = new Map([["r", { path: "/w/src-sessions/1_ok.jsonl", model: "zai/glm-5.3-flash" }]]);
	try {
		assertDefaultLaneCap({ cap: 1, existing: () => existing, provider: "zai", model: "glm-5.3", incoming: [lp("r")], resumes: resumed });
		check("assertDefaultLaneCap: a resumed lane without model counts as its source's pin (other tier → passes)", true);
	} catch (e: any) {
		check("assertDefaultLaneCap: a resumed lane without model counts as its source's pin (other tier → passes)", false, e.message);
	}
	check(
		"assertDefaultLaneCap: a source pinned to the default model still counts its resumed lane",
		throwsWith(
			() => assertDefaultLaneCap({ cap: 2, existing: () => existing, provider: "zai", model: "glm-5.3", incoming: [lp("r")], resumes: new Map([["r", { path: "/s.jsonl", model: "zai/glm-5.3" }]]) }),
			"r (this wave)",
		),
	);
}

console.log(failures === 0 ? "\nall passed" : `\n${failures} FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
