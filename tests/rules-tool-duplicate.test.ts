/**
 * rules-tool.ts 同签名拒绝文案 — 3.3
 * 验证工具 execute 胶水层在 addRule 拒绝（duplicate）时的输出：
 * 「✅ 与拒绝不并存」不变量 + index/comment/conditions 详情 + update 修订指引
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerRulesEditorTool } from "../shepherd/rules-tool";

/** 模拟 pi.registerTool，捕获 execute 回调供测试调用 */
function createMockPi() {
	let captured: {
		name: string;
		parameters: any;
		execute: (id: string, params: any) => Promise<string>;
	} | null = null;

	const pi = {
		registerTool: vi.fn((def: any) => {
			captured = {
				name: def.name,
				parameters: def.parameters,
				execute: def.execute,
			};
		}),
	} as any;

	return {
		pi,
		getTool: () => captured!,
	};
}

describe("rules-tool 同签名拒绝文案", () => {
	let tmpDir: string;
	let rulesDir: string;
	let rulesPath: string;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shepherd-tool-sig-"));
		rulesDir = tmpDir;
		rulesPath = path.join(tmpDir, "rules.json");
	});

	afterEach(() => {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	async function callExecute(params: any): Promise<any> {
		const { pi, getTool } = createMockPi();
		registerRulesEditorTool(pi, rulesDir, tmpDir);
		const tool = getTool();
		expect(tool.name).toBe("shepherd_rules");
		return tool.execute("call-1", params);
	}

	/** 从 { content: [{ text }] } 格式中提取文本 */
	function extractText(result: any): string {
		if (typeof result === "string") return result;
		return result.content?.[0]?.text ?? "";
	}

	function seedExisting(): void {
		fs.writeFileSync(
			rulesPath,
			JSON.stringify(
				[
					{
						comment: "毫秒级超时提醒",
						reason: "长超时工具调用提醒",
						tool: "bash",
						hook: "tool_call",
						conditions: [{ builtin: "timeout_gte", threshold: 86400 }],
						action: "notify",
					},
				],
				null,
				"\t",
			),
			"utf-8",
		);
	}

	it("add 同签名拒绝：无成功文案、带详情与 update 指引", async () => {
		seedExisting();
		const result = await callExecute({
			action: "add",
			rule: {
				comment: "同签名探针",
				reason: "长超时工具调用提醒",
				tool: "bash",
				hook: "tool_call",
				conditions: [{ builtin: "timeout_gte", threshold: 600 }],
				action: "notify",
			},
		});
		const text = extractText(result);
		// 「✅ 与拒绝不并存」不变量
		expect(text).not.toContain("✅");
		expect(text).not.toContain("已添加");
		// 拒绝详情：index + comment + 已有规则完整 JSON（threshold 原值在列）
		expect(text).toContain("拒绝写入");
		expect(text).toContain("[global:0]");
		expect(text).toContain("毫秒级超时提醒");
		expect(text).toContain("86400");
		// 修订指引：update 按 index 定位既有规则
		expect(text).toContain("update index=0");
	});
});
