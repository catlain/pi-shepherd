/**
 * §3.5 回归 — 既有 builtin 求值行为不变 + tool_call 工厂化 hasEdits 供能恢复
 *   + compileRules 对 enabled:false 规则不编译（ADR-0085 停用语义）
 *
 * 接线：vi.mock("../shepherd/rules.js") importOriginal 部分替换（保留真实求值链 /
 * matchBuiltinCondition / compileRules），只替换 loadRules / toolMatches / isSubagent /
 * isRtkAvailable —— 与 has-read-e2e.test.ts 同构。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockPi, type MockPi } from "./helpers/tool-hooks-mock";
import { StateTracker } from "../shepherd/state-tracker";

const mockedLoadRules = vi.hoisted(() => vi.fn<(which?: string) => unknown[]>());
const mockedPushWarning = vi.hoisted(() => vi.fn<(msg: string) => void>());

vi.mock("../shepherd/rules.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../shepherd/rules.js")>();
	return {
		...actual,
		loadRules: mockedLoadRules,
		toolMatches: (_ruleTool: string | undefined, eventTool: string) => {
			if (!_ruleTool) return true;
			return _ruleTool
				.split("|")
				.map((t) => t.trim())
				.includes(eventTool);
		},
		isSubagent: () => false,
		isRtkAvailable: false,
	};
});

vi.mock("../shepherd/ephemeral.js", () => ({
	pushWarning: mockedPushWarning,
	pushRuleError: vi.fn(),
}));

function makeCompiledRule(pattern: string, builtin: string, negate = false) {
	return {
		comment: "回归测试规则",
		reason: "回归",
		hook: "tool_call",
		tool: "bash",
		action: "notify",
		conditions: [
			{ field: "command", pattern, _compiled: new RegExp(pattern, "i") },
			{ builtin, negate },
		],
	} as any;
}

describe("§A 既有 builtin 求值行为不变（显式 ctx 注入，不触发 git/文件系统）", () => {
	it("always → 恒 true", async () => {
		const { matchBuiltinCondition } = await import("../shepherd/rules.js");
		expect(matchBuiltinCondition("always", {})).toBe(true);
	});

	it("has_edits 跟随 ctx.hasEdits", async () => {
		const { matchBuiltinCondition } = await import("../shepherd/rules.js");
		expect(matchBuiltinCondition("has_edits", { hasEdits: true })).toBe(true);
		expect(matchBuiltinCondition("has_edits", { hasEdits: false })).toBe(false);
	});

	it("git_dirty 跟随 ctx 显式值（惰性求值短路）", async () => {
		const { matchBuiltinCondition } = await import("../shepherd/rules.js");
		expect(matchBuiltinCondition("git_dirty", { gitDirty: true })).toBe(true);
		expect(matchBuiltinCondition("git_dirty", { gitDirty: false })).toBe(false);
	});

	it("git_untracked 跟随 ctx 显式值", async () => {
		const { matchBuiltinCondition } = await import("../shepherd/rules.js");
		expect(matchBuiltinCondition("git_untracked", { gitUntracked: true })).toBe(true);
		expect(matchBuiltinCondition("git_untracked", { gitUntracked: false })).toBe(false);
	});

	it("git_uncommitted = dirty || untracked（ctx 显式组合）", async () => {
		const { matchBuiltinCondition } = await import("../shepherd/rules.js");
		expect(
			matchBuiltinCondition("git_uncommitted", { gitDirty: false, gitUntracked: true }),
		).toBe(true);
		expect(
			matchBuiltinCondition("git_uncommitted", { gitDirty: true, gitUntracked: false }),
		).toBe(true);
		expect(
			matchBuiltinCondition("git_uncommitted", { gitDirty: false, gitUntracked: false }),
		).toBe(false);
	});

	it("not_question_ending 陈述句 true / 问句 false", async () => {
		const { matchBuiltinCondition } = await import("../shepherd/rules.js");
		expect(matchBuiltinCondition("not_question_ending", { lastAssistantText: "总结一下进度。" })).toBe(true);
		expect(matchBuiltinCondition("not_question_ending", { lastAssistantText: "继续吗？" })).toBe(false);
	});

	it("has_read 路径命中（_compiled 正则）→ true；未命中 → false", async () => {
		const { matchBuiltinCondition } = await import("../shepherd/rules.js");
		const compiled = new RegExp("src/shepherd", "i");
		expect(matchBuiltinCondition("has_read", { readPaths: ["src/shepherd/a.ts"] }, { _compiled: compiled } as any)).toBe(true);
		expect(matchBuiltinCondition("has_read", { readPaths: ["docs/other.md"] }, { _compiled: compiled } as any)).toBe(false);
	});
});

describe("§B tool_call 场景经工厂化后 has_edits 供能恢复（新增断言）", () => {
	let state: any;
	let pi: MockPi;

	beforeEach(() => {
		vi.resetAllMocks();
		mockedLoadRules.mockReturnValue([]);
		mockedPushWarning.mockClear();
		state = { hasEdits: true, tracker: new StateTracker(), cachedTools: null };
		pi = createMockPi();
	});

	it("state.hasEdits=true 时 has_edits 规则经 buildBuiltinContext 组装命中", async () => {
		const { registerToolCall } = await import("../shepherd/tool-hooks");
		mockedLoadRules.mockReturnValue([makeCompiledRule("long-task", "has_edits")]);
		registerToolCall(pi as never, state);
		await pi.handlers.tool_call({ toolName: "bash", input: { command: "long-task x" } });
		expect(mockedPushWarning).toHaveBeenCalledTimes(1);
	});

	it("state.hasEdits=false 时同规则不命中", async () => {
		const { registerToolCall } = await import("../shepherd/tool-hooks");
		state.hasEdits = false;
		mockedLoadRules.mockReturnValue([makeCompiledRule("long-task", "has_edits")]);
		registerToolCall(pi as never, state);
		await pi.handlers.tool_call({ toolName: "bash", input: { command: "long-task x" } });
		expect(mockedPushWarning).not.toHaveBeenCalled();
	});
});

describe("§C compileRules 对 enabled:false 规则不编译（ADR-0085 停用语义回归）", () => {
	it("enabled:false 不进编译产物；enabled:true 与缺省均编译", async () => {
		const { compileRules } = await import("../shepherd/rules.js");
		const rules = [
			{ comment: "停用", reason: "x", hook: "tool_call", action: "block", enabled: false, conditions: [] },
			{ comment: "启用", reason: "y", hook: "tool_call", action: "block", enabled: true, conditions: [] },
			{ comment: "缺省", reason: "z", hook: "tool_call", action: "block", conditions: [] },
		];
		const compiled = compileRules(rules as never[]) as { comment?: string }[];
		expect(compiled.map((r) => r.comment)).toEqual(["启用", "缺省"]);
	});
});
