/**
 * session_compact 分支供数与审计行为测试 — smart-compact-summary-boundaries §5
 * （任务 5.7）
 *
 * 验证 handler 取数段改造（compaction.ts 原 :58-66）后的三个不变量：
 * 1. 不再读 compactionEntry.details.readFiles——事件 payload 带 stale/空
 *    readFiles 时照常从分支产出候选（旧实现会读 payload 产出空集）；
 * 2. getBranch() 含历次 compaction entry 之前的读取时候选完整（激活源 =
 *    当前分支全部条目，非「本次压缩后窗口」）；
 * 3. restored / skipped / 审计行行为不变（entry/empty/skipped/ok 行 +
 *    pushWarning 点名）。规则匹配矩阵见 index-compaction.test.ts，
 *    注入内容断言见 compaction-payload.test.ts。
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	makeCtx,
	makeMockPi,
	mockGetEffectiveConfig,
	mockHints,
	mockIsSubagent,
	mockLoadRules,
} from "./helpers/message-end-helper";
import { logRestore } from "../shepherd/restore-log";

// 恢复审计日志 mock：拦截真实写盘（~/.pi/agent/logs/）并供断言
vi.mock("../shepherd/restore-log", () => ({ logRestore: vi.fn() }));

/** 构造「assistant 发起 read → toolResult 成功」的分支条目（实录形状） */
function makeReadBranch(paths: string[]) {
	const entries: Array<Record<string, unknown>> = [];
	let n = 0;
	for (const path of paths) {
		const id = `call-${n++}`;
		entries.push({
			type: "message",
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id, name: "read", arguments: { path } }],
			},
		});
		entries.push({
			type: "message",
			message: {
				role: "toolResult",
				toolCallId: id,
				toolName: "read",
				content: [{ type: "text", text: "ok" }],
				isError: false,
			},
		});
	}
	return entries;
}

describe("session_compact — 分支供数与审计行为（§5 任务 5.7）", () => {
	let pi: ReturnType<typeof makeMockPi>;
	let tmp: string;
	let skillPath: string;
	let designPath: string;

	beforeEach(async () => {
		vi.clearAllMocks();
		mockGetEffectiveConfig.mockReturnValue({
			config: { contextRestore: { enabled: true, maxTokens: 40000 } },
			sources: {},
		});
		mockHints.length = 0;
		mockLoadRules.mockReturnValue([]);
		mockIsSubagent.mockReturnValue(false);
		vi.useFakeTimers();
		vi.resetModules();
		const mod = await import("../index");
		pi = makeMockPi();
		mod.default(pi as unknown as ExtensionAPI);

		tmp = mkdtempSync(join(tmpdir(), "cbs-"));
		const sdir = join(tmp, "skills", "my-skill");
		mkdirSync(sdir, { recursive: true });
		skillPath = join(sdir, "SKILL.md");
		writeFileSync(skillPath, "---\nname: my-skill\n---\n# my-skill\n正文");
		const ddir = join(tmp, "openspec", "changes", "c");
		mkdirSync(ddir, { recursive: true });
		designPath = join(ddir, "design.md");
		writeFileSync(designPath, "# Design\n正文");
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	/** 触发 session_compact；分支由 ctx.sessionManager.getBranch() 供数 */
	async function fire(
		event: Record<string, unknown>,
		branch: Array<Record<string, unknown>>,
	) {
		const ctx = makeCtx();
		ctx.sessionManager.getBranch.mockReturnValue(branch);
		const hs = pi._handlers.get("session_compact");
		expect(hs).toBeDefined();
		for (const h of hs!) {
			await h(event as never, ctx);
		}
	}

	it("事件 payload 带 stale details.readFiles=[] 时照常从分支产出候选（不再读 payload）", async () => {
		await fire(
			{
				type: "session_compact",
				reason: "threshold",
				willRetry: false,
				// 旧实现读这里：payload 说空集，分支实况有命中——分支必须胜出
				compactionEntry: { type: "compaction", details: { readFiles: [] } },
			},
			makeReadBranch([skillPath]),
		);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		const [msg] = pi.sendMessage.mock.calls[0] as [Record<string, unknown>];
		expect(msg.customType).toBe("shepherd.contextRestore");
		const logged = vi.mocked(logRestore).mock.calls.map((c) => String(c[0]));
		expect(logged[0]).toMatch(/^entry reason=threshold$/); // handler 入口审计行
		expect(logged.some((l) => l.startsWith("empty"))).toBe(false); // 空集路径未被误入
	});

	it("getBranch() 含历次 compaction entry：entry 之前的读取时候选完整", async () => {
		// 实录形状的 compaction entry 夹在两次读取之间（摘要化历史，非截断）
		const branch = [
			...makeReadBranch([skillPath]),
			{
				type: "compaction",
				id: "cp-1",
				parentId: null,
				timestamp: "t",
				summary: "旧总结",
				firstKeptEntryId: "e1",
				tokensBefore: 100,
			},
			...makeReadBranch([designPath]),
		];
		await fire(
			{ type: "session_compact", reason: "manual", willRetry: false },
			branch,
		);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		const content = String(
			(pi.sendMessage.mock.calls[0] as [Record<string, unknown>])[0].content,
		);
		expect(content).toContain("my-skill/SKILL.md"); // compaction entry 之前
		expect(content).toContain("c/design.md"); // compaction entry 之后
		const logged = vi.mocked(logRestore).mock.calls.map((c) => String(c[0]));
		expect(logged.some((l) => l.startsWith("ok") && l.includes("restored=2"))).toBe(
			true,
		);
	});

	it("skipped 行为不变：读盘失败文档点名（pushWarning）+ skipped 审计行 + ok 行计数", async () => {
		const gonePath = join(tmp, "skills", "gone", "SKILL.md"); // 从未创建
		await fire(
			{ type: "session_compact", reason: "threshold", willRetry: false },
			makeReadBranch([skillPath, gonePath]),
		);
		expect(pi.sendMessage).toHaveBeenCalledTimes(1); // 可恢复的仍注入
		const logged = vi.mocked(logRestore).mock.calls.map((c) => String(c[0]));
		expect(logged.map((l) => l.split(" ")[0])).toEqual(["entry", "skipped", "ok"]);
		expect(logged[1]).toContain(`names=${gonePath}`);
		expect(logged[2]).toContain("restored=1 skipped=1");
		// 点名提醒：独立于注入成败，无条件发
		expect(mockHints).toHaveLength(1);
		expect(mockHints[0].text).toContain("未能自动恢复");
		expect(mockHints[0].text).toContain(gonePath);
	});

	it("全部 skipped：零注入、无 ok 行，skipped 行与点名提醒仍在", async () => {
		const gonePath = join(tmp, "skills", "gone", "SKILL.md");
		await fire(
			{ type: "session_compact", reason: "overflow", willRetry: true },
			makeReadBranch([gonePath]),
		);
		expect(pi.sendMessage).not.toHaveBeenCalled();
		const logged = vi.mocked(logRestore).mock.calls.map((c) => String(c[0]));
		expect(logged.map((l) => l.split(" ")[0])).toEqual(["entry", "skipped"]);
		expect(logged[1]).toContain(`names=${gonePath}`);
		expect(mockHints).toHaveLength(1);
		expect(mockHints[0].text).toContain("需要时请重新 read");
	});
});
