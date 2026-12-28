/**
 * command_hit / timeout_gte 谓词求值单元测试（change shepherd-long-task-once-block §3.1–3.2）
 *
 * 覆盖：
 * - command_hit：命中 / 未命中 / negate 反转 / 键 trim 一致性 / toolInput 缺失恒 false
 * - timeout_gte：600 边界 / timeout 缺省 / timeout 非数值 / 无 threshold 求值安全
 *
 * 接线：直接走真实 matchBuiltinCondition（negate 经 rules-match 的 ruleMatches 真实求值链），
 * 不 mock 生产模块；显式注入 BuiltinContext，不触发 git / 文件系统。
 */

import { describe, expect, it } from "vitest";

const { matchBuiltinCondition, ruleMatches } = await import("../shepherd/rules");

/** command_hit 上下文工厂：默认已拦键集合 + 当前命令入参 */
function hitCtx(command: unknown, keys: string[] = ["npm test"]) {
	return {
		blockedCommandKeys: keys,
		toolInput: { command } as Readonly<Record<string, unknown>>,
	};
}

describe("command_hit — 谓词求值", () => {
	it("命中：当前命令 trim 后在已拦键集合中 → true", () => {
		expect(
			matchBuiltinCondition("command_hit", hitCtx("npm test")),
		).toBe(true);
	});

	it("未命中：键集合不含当前命令 → false", () => {
		expect(
			matchBuiltinCondition("command_hit", hitCtx("npm run build")),
		).toBe(false);
	});

	it("空键集合 → false", () => {
		expect(
			matchBuiltinCondition("command_hit", hitCtx("npm test", [])),
		).toBe(false);
	});

	it("键 trim 一致性：查询侧 \"  npm test  \" 与键 \"npm test\" 同键 → true", () => {
		expect(
			matchBuiltinCondition("command_hit", hitCtx("  npm test  ")),
		).toBe(true);
	});

	it("toolInput 缺失 → false（非工具调用场景恒不命中）", () => {
		expect(
			matchBuiltinCondition("command_hit", {
				blockedCommandKeys: ["npm test"],
			}),
		).toBe(false);
	});

	it("toolInput.command 非字符串（数字 / undefined）→ false", () => {
		expect(matchBuiltinCondition("command_hit", hitCtx(123))).toBe(false);
		expect(
			matchBuiltinCondition("command_hit", hitCtx(undefined)),
		).toBe(false);
	});

	it("blockedCommandKeys 缺失 + command 存在 → false（防御空集）", () => {
		expect(
			matchBuiltinCondition("command_hit", {
				toolInput: { command: "npm test" },
			}),
		).toBe(false);
	});
});

describe("command_hit — negate 反转（经 ruleMatches 真实求值链）", () => {
	const rule = (negate: boolean) =>
		({
			comment: "t",
			hook: "tool_call",
			action: "block",
			conditions: [{ builtin: "command_hit", negate }],
		}) as any;

	it("未拦命令 + negate:true → 反转为 true（once-block 去重形态：没拦过才拦）", () => {
		const ctx = hitCtx("npm run build");
		expect(
			ruleMatches(rule(true), { command: "npm run build" }, ctx, "bash"),
		).toBe(true);
	});

	it("已拦键 + negate:true → 反转为 false（已拦过 → 规则不再命中）", () => {
		const ctx = hitCtx("npm test");
		expect(ruleMatches(rule(true), { command: "npm test" }, ctx, "bash")).toBe(
			false,
		);
	});

	it("已拦键 + negate:false → 保持 true", () => {
		expect(
			ruleMatches(rule(false), { command: "npm test" }, hitCtx("npm test"), "bash"),
		).toBe(true);
	});
});

describe("timeout_gte — 谓词求值", () => {
	const ctxWith = (timeout: unknown) =>
		({ toolInput: { timeout } }) as any;
	const cond600 = { threshold: 600 };

	it("600 边界：timeout 599 < 600 → false", () => {
		expect(
			matchBuiltinCondition("timeout_gte", ctxWith(599), cond600),
		).toBe(false);
	});

	it("600 边界：timeout 600 >= 600 → true", () => {
		expect(
			matchBuiltinCondition("timeout_gte", ctxWith(600), cond600),
		).toBe(true);
	});

	it("timeout 601 > 600 → true", () => {
		expect(
			matchBuiltinCondition("timeout_gte", ctxWith(601), cond600),
		).toBe(true);
	});

	it("timeout 缺省（undefined）→ false（NaN 比较恒 false）", () => {
		expect(
			matchBuiltinCondition("timeout_gte", { toolInput: {} } as any, cond600),
		).toBe(false);
	});

	it("timeout 非数值（字符串 / null）→ false", () => {
		expect(
			matchBuiltinCondition("timeout_gte", ctxWith("long"), cond600),
		).toBe(false);
		expect(
			matchBuiltinCondition("timeout_gte", ctxWith(null), cond600),
		).toBe(false);
	});

	it("无 threshold → 求值安全不抛错，恒 false（防御 +∞ 兜底）", () => {
		expect(() =>
			matchBuiltinCondition("timeout_gte", ctxWith(600), undefined),
		).not.toThrow();
		expect(
			matchBuiltinCondition("timeout_gte", ctxWith(600), undefined),
		).toBe(false);
		expect(
			matchBuiltinCondition("timeout_gte", ctxWith(999999), {}),
		).toBe(false);
	});

	it("toolInput 缺失 → false", () => {
		expect(matchBuiltinCondition("timeout_gte", {} as any, cond600)).toBe(
			false,
		);
	});
});
