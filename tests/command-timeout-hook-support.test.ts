/**
 * §3.4 供能矩阵回归 — command_hit / timeout_gte（S1 新增谓词）
 *
 * 参照 builtin-hook-support.test.ts 先例接线：直接走 validateRule（真实校验器）。
 * 行为契约（specs/rule-conditions/spec.md + tasks.md 3.4）：
 * - 两谓词配非 tool_call hook → 写入被拒（错误信息含谓词名 + 受支持 hook 列表）
 * - timeout_gte 缺 threshold / threshold 非数值 / threshold 非正数 → 写入被拒
 * - 两谓词配 tool_call（threshold 合法）→ 写入通过
 */
import { describe, expect, it } from "vitest";
import { validateRule } from "../shepherd/rules-validate";

function makeCondRule(hook: string, conditions: unknown[]) {
	return {
		comment: "3.4 供能矩阵回归",
		reason: "矩阵验证",
		hook,
		action: "block",
		conditions,
	} as any;
}

describe("command_hit / timeout_gte 供能矩阵（validateRule）", () => {
	it("command_hit 配 agent_end → 拒绝，错误含谓词名与受支持 hook 列表", () => {
		const res = validateRule(makeCondRule("agent_end", [{ builtin: "command_hit" }]));
		expect(res.valid).toBe(false);
		const joined = res.errors.join("\n");
		expect(joined).toContain("不供能");
		expect(joined).toContain("command_hit");
		expect(joined).toContain("tool_call");
	});

	it("timeout_gte 配 tool_result → 拒绝，错误含谓词名与受支持 hook 列表", () => {
		const res = validateRule(
			makeCondRule("tool_result", [{ builtin: "timeout_gte", threshold: 600 }]),
		);
		expect(res.valid).toBe(false);
		const joined = res.errors.join("\n");
		expect(joined).toContain("不供能");
		expect(joined).toContain("timeout_gte");
		expect(joined).toContain("tool_call");
	});

	it("timeout_gte 缺 threshold → 拒绝，错误含必填说明", () => {
		const res = validateRule(makeCondRule("tool_call", [{ builtin: "timeout_gte" }]));
		expect(res.valid).toBe(false);
		const joined = res.errors.join("\n");
		expect(joined).toContain("必须提供正数 threshold");
	});

	it("timeout_gte threshold 非数值（字符串）→ 拒绝", () => {
		const res = validateRule(
			makeCondRule("tool_call", [{ builtin: "timeout_gte", threshold: "600" }]),
		);
		expect(res.valid).toBe(false);
		expect(res.errors.join("\n")).toContain("必须提供正数 threshold");
	});

	it("timeout_gte threshold NaN → 拒绝", () => {
		const res = validateRule(
			makeCondRule("tool_call", [{ builtin: "timeout_gte", threshold: Number.NaN }]),
		);
		expect(res.valid).toBe(false);
		expect(res.errors.join("\n")).toContain("必须提供正数 threshold");
	});

	it("timeout_gte threshold 零 → 拒绝", () => {
		const res = validateRule(
			makeCondRule("tool_call", [{ builtin: "timeout_gte", threshold: 0 }]),
		);
		expect(res.valid).toBe(false);
		expect(res.errors.join("\n")).toContain("必须提供正数 threshold");
	});

	it("timeout_gte threshold 负数 → 拒绝", () => {
		const res = validateRule(
			makeCondRule("tool_call", [{ builtin: "timeout_gte", threshold: -1 }]),
		);
		expect(res.valid).toBe(false);
		expect(res.errors.join("\n")).toContain("必须提供正数 threshold");
	});

	it("command_hit 配 tool_call → 通过", () => {
		const res = validateRule(makeCondRule("tool_call", [{ builtin: "command_hit" }]));
		expect(res.valid).toBe(true);
		expect(res.errors).toEqual([]);
	});

	it("timeout_gte 配 tool_call 且 threshold 合法数值 → 通过", () => {
		const res = validateRule(
			makeCondRule("tool_call", [{ builtin: "timeout_gte", threshold: 600 }]),
		);
		expect(res.valid).toBe(true);
		expect(res.errors).toEqual([]);
	});
});
