/**
 * addRule 同签名拒绝 / update 回归 — 3.1 / 3.2 / 3.5
 * 场景对齐 2026-12-28 事故形态：bash / tool_call / timeout_gte 双 threshold / notify
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addRule, updateRule } from "../shepherd/rules-editor";

let tmpDir: string;
let rulesPath: string;
let backupPath: string;

beforeEach(() => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shepherd-sig-"));
	rulesPath = path.join(tmpDir, "rules.json");
	backupPath = `${rulesPath}.bak`;
});

afterEach(() => {
	try {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	} catch {}
});

function writeRules(rules: object[]): void {
	fs.writeFileSync(rulesPath, JSON.stringify(rules, null, "\t"), "utf-8");
}

function readRulesFile(): object[] {
	return JSON.parse(fs.readFileSync(rulesPath, "utf-8"));
}

// ── 3.1 addRule 同签名拒绝 ────────────────────────────────

describe("addRule 同签名拒绝", () => {
	it("同签名拒绝：不落盘、不建备份、返回 duplicate", () => {
		const existing = {
			comment: "毫秒级超时提醒",
			reason: "长超时工具调用提醒",
			tool: "bash",
			hook: "tool_call",
			conditions: [{ builtin: "timeout_gte", threshold: 86400 }],
			action: "notify",
		};
		writeRules([existing]);
		const before = fs.readFileSync(rulesPath, "utf-8");
		const result = addRule(rulesPath, {
			comment: "同签名探针",
			reason: "长超时工具调用提醒",
			tool: "bash",
			hook: "tool_call",
			conditions: [{ builtin: "timeout_gte", threshold: 600 }],
			action: "notify",
		});
		expect(result.success).toBe(false);
		// 不落盘：拒绝前后文件内容一致，已有规则未被改写
		expect(fs.readFileSync(rulesPath, "utf-8")).toBe(before);
		// 不创建备份：备份仅伴随真实写入发生
		expect(fs.existsSync(backupPath)).toBe(false);
		// duplicate 携带已有规则详情：index + comment + 完整规则对象
		expect(result.duplicate?.index).toBe(0);
		expect(result.duplicate?.comment).toBe("毫秒级超时提醒");
		expect(result.duplicate?.rule).toEqual(existing);
		expect(
			(result.duplicate?.rule.conditions as Array<Record<string, unknown>>)[0]
				.threshold,
		).toBe(86400); // threshold 原值原样在列
	});
});

// ── 3.2 签名不同不拦 ──────────────────────────────────────

describe("addRule 签名不同不拦", () => {
	it("顶层 pattern 不同照常写入", () => {
		writeRules([
			{
				comment: "push 拦截",
				reason: "r",
				tool: "bash",
				pattern: "git push",
				action: "block",
			},
		]);
		const result = addRule(rulesPath, {
			comment: "force push 拦截",
			reason: "r",
			tool: "bash",
			pattern: "git push --force",
			action: "block",
		});
		expect(result.success).toBe(true);
		expect(result.index).toBe(1);
		expect(readRulesFile()).toHaveLength(2);
	});

	it("条件 field/pattern 值对内容不同照常写入", () => {
		writeRules([
			{
				comment: "ts 文件规则",
				reason: "r",
				conditions: [{ field: "path", pattern: "\\.ts$" }],
				action: "notify",
			},
		]);
		const result = addRule(rulesPath, {
			comment: "js 文件规则",
			reason: "r",
			conditions: [{ field: "path", pattern: "\\.js$" }],
			action: "notify",
		});
		expect(result.success).toBe(true);
		expect(result.index).toBe(1);
		expect(readRulesFile()).toHaveLength(2);
	});

	it("条件仅换序内容相同仍同签名拒绝（反向对照）", () => {
		writeRules([
			{
				comment: "首条",
				reason: "r",
				conditions: [
					{ field: "path", pattern: "\\.ts$" },
					{ field: "text", pattern: "TODO" },
				],
				action: "notify",
			},
		]);
		const result = addRule(rulesPath, {
			comment: "换序探针",
			reason: "r",
			conditions: [
				{ field: "text", pattern: "TODO" },
				{ field: "path", pattern: "\\.ts$" },
			],
			action: "notify",
		});
		// normalizeConditions 对 {field, pattern} 排序归一：换序不构成不同签名 → 仍被拒
		expect(result.success).toBe(false);
		expect(result.duplicate?.index).toBe(0);
	});
});

// ── 3.5 update 回归 ───────────────────────────────────────

describe("updateRule 不受同签名拒绝影响", () => {
	it("同签名规则存在时 update 按 index 正常更新", () => {
		// update / delete 按 index 定位、不走签名，不受同签名拒绝影响
		writeRules([
			{
				comment: "毫秒级超时提醒",
				reason: "r",
				tool: "bash",
				hook: "tool_call",
				conditions: [{ builtin: "timeout_gte", threshold: 86400 }],
				action: "notify",
			},
		]);
		const result = updateRule(rulesPath, 0, {
			conditions: [{ builtin: "timeout_gte", threshold: 3600 }],
		});
		expect(result.success).toBe(true);
		const r = readRulesFile()[0] as Record<string, any>;
		expect(r.conditions[0].threshold).toBe(3600);
	});
});
