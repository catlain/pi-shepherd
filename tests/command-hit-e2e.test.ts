/**
 * command_hit × tool_call 集成测试（change shepherd-long-task-once-block §3.3）
 *
 * 覆盖：block 命中写键 → 同命令重发不再触发（negate 生效）/ 不同命令各自拦一次 /
 * trim 一致性（写键侧）/ 双命中规则只拦一次 / notify 命中不写键。
 *
 * 接线：vi.mock rules.js 保留 actual（真实 ruleMatches 求值链 + 真实 StateTracker），
 * 只替换 loadRules / toolMatches / isSubagent / isRtkAvailable——同 tests/has-read-e2e.test.ts。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockedLoadRules, mockedPushWarning } = vi.hoisted(() => ({
	mockedLoadRules: vi.fn(),
	mockedPushWarning: vi.fn(),
}));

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
	isFloodControlActive: () => false,
}));

vi.mock("../shepherd/line-count.js", () => ({
	checkLineCount: vi.fn(() => null),
}));

const { registerToolCall } = await import("../shepherd/tool-hooks");
const { StateTracker } = await import("../shepherd/state-tracker");
const { createMockPi } = await import("./helpers/tool-hooks-mock");

/** 编译一条 tool_call 规则（手写 _compiled，同 has-read-e2e 先例） */
function makeRule(over: Record<string, unknown>, conds: Record<string, unknown>[]) {
	return {
		comment: "t",
		reason: "r",
		hook: "tool_call",
		tool: "bash",
		action: "block",
		conditions: conds,
		...over,
	} as any;
}

/** once-block 去重规则：命令命中 pattern 且未被拦过（command_hit + negate）→ block */
function makeOnceBlockRule(reason: string) {
	return makeRule(
		{ reason, comment: reason },
		[
			{ field: "command", pattern: "long-task", _compiled: /long-task/ },
			{ builtin: "command_hit", negate: true },
		],
	);
}

describe("command_hit × tool_call — block 写键与去重", () => {
	let state: any;
	let pi: any;

	beforeEach(() => {
		vi.resetAllMocks();
		mockedLoadRules.mockReturnValue([]);
		state = {
			hasEdits: false,
			tracker: new StateTracker(),
			cachedTools: null,
		};
		pi = createMockPi();
		registerToolCall(pi, state);
	});

	it("block 命中写键 → 同命令重发不再触发（negate 生效）", async () => {
		mockedLoadRules.mockReturnValue([makeOnceBlockRule("long task guard")]);
		const handler = pi.handlers.tool_call;

		const first = await handler({ toolName: "bash", input: { command: "long-task --run" } });
		expect(first).toMatchObject({ block: true });
		expect(state.tracker.getBlockedCommandKeys()).toContain("long-task --run");

		const second = await handler({ toolName: "bash", input: { command: "long-task --run" } });
		expect(second).toBeUndefined();
	});

	it("不同命令各自拦一次（键集独立累积）", async () => {
		mockedLoadRules.mockReturnValue([makeOnceBlockRule("long task guard")]);
		const handler = pi.handlers.tool_call;

		const a1 = await handler({ toolName: "bash", input: { command: "long-task -a" } });
		const b1 = await handler({ toolName: "bash", input: { command: "long-task -b" } });
		expect(a1).toMatchObject({ block: true });
		expect(b1).toMatchObject({ block: true });
		expect(state.tracker.getBlockedCommandKeys()).toEqual(["long-task -a", "long-task -b"]);

		expect(await handler({ toolName: "bash", input: { command: "long-task -a" } })).toBeUndefined();
		expect(await handler({ toolName: "bash", input: { command: "long-task -b" } })).toBeUndefined();
	});

	it("写键侧 trim 一致性：带首尾空格的命令写入 trim 后的键，重发无空格版不再拦", async () => {
		mockedLoadRules.mockReturnValue([makeOnceBlockRule("long task guard")]);
		const handler = pi.handlers.tool_call;

		expect(
			await handler({ toolName: "bash", input: { command: "  long-task --run  " } }),
		).toMatchObject({ block: true });
		expect(state.tracker.getBlockedCommandKeys()).toEqual(["long-task --run"]);

		expect(
			await handler({ toolName: "bash", input: { command: "long-task --run" } }),
		).toBeUndefined();
	});

	it("双命中规则只拦一次（第一条规则短路返回，键集只写一条）", async () => {
		mockedLoadRules.mockReturnValue([
			makeOnceBlockRule("rule A"),
			makeOnceBlockRule("rule B"),
		]);
		const handler = pi.handlers.tool_call;

		const result = await handler({ toolName: "bash", input: { command: "long-task --run" } });
		expect(result).toMatchObject({ block: true });
		expect((result as { reason?: string }).reason).toContain("rule A");
		expect(state.tracker.getBlockedCommandKeys()).toEqual(["long-task --run"]);

		expect(
			await handler({ toolName: "bash", input: { command: "long-task --run" } }),
		).toBeUndefined();
	});

	it("notify 命中不写键（只推送警告）", async () => {
		mockedLoadRules.mockReturnValue([
			makeRule(
				{ action: "notify", reason: "notify it" },
				[{ field: "command", pattern: "notify-cmd", _compiled: /notify-cmd/ }],
			),
		]);
		const handler = pi.handlers.tool_call;

		const result = await handler({ toolName: "bash", input: { command: "notify-cmd x" } });
		expect(result).toBeUndefined();
		expect(mockedPushWarning).toHaveBeenCalledTimes(1);
		expect(state.tracker.getBlockedCommandKeys()).toEqual([]);
	});
});
