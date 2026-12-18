/**
 * collectContextDocReads 激活源提取测试 — smart-compact-summary-boundaries §5
 * （任务 5.6）
 *
 * 纯函数层：会话分支条目 → read 工具成功调用的路径清单（读取序，尾部最近）。
 * fixture 形状以会话实录为铁锚（2026-12-05 抽样 ~/.pi/agent/sessions/ 下
 * 1630 份 JSONL：toolCall 块键为 id、arguments 恒为对象；toolResult 为独立
 * 消息，toolCallId/isError 在消息顶层且 isError 恒为布尔，content 只有
 * text 块）。谓词过滤在 filterContextDocs（见 context-restore.test.ts），
 * 本文件首例以 collect→filter 管线断言三族命中（与 handler 取数路径一致）。
 */

import { describe, expect, it } from "vitest";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	collectContextDocReads,
	filterContextDocs,
} from "../shepherd/context-restore";

/** 实录形状的分支条目构造（不抄类型定义，抄实录：type=message + message 顶层） */
function entry(message: Record<string, unknown>): SessionEntry {
	return { type: "message", message } as unknown as SessionEntry;
}

/** read 发起：assistant 消息 content[] 里的 toolCall 块（键为 id 不是 toolCallId） */
function readCall(id: string, path: string): SessionEntry {
	return entry({
		role: "assistant",
		content: [{ type: "toolCall", id, name: "read", arguments: { path } }],
	});
}

/** read 结果：独立 toolResult 消息（toolCallId/isError 在消息顶层，恒有 timestamp） */
function readResult(id: string, isError: boolean): SessionEntry {
	return entry({
		role: "toolResult",
		toolCallId: id,
		toolName: "read",
		content: [{ type: "text", text: isError ? "Error: ENOENT" : "ok" }],
		isError,
		timestamp: "t",
	});
}

describe("collectContextDocReads 激活源提取", () => {
	it("保护文档三族命中：SKILL.md / design.md / ADR 全部提取且读取序保序", () => {
		const entries = [
			readCall("c1", "C:/a/.pi/skills/code-graph/SKILL.md"),
			readResult("c1", false),
			readCall("c2", "openspec/changes/foo/design.md"),
			readResult("c2", false),
			readCall("c3", "docs/agent/adr/0088-workspace-dual-home.md"),
			readResult("c3", false),
		];
		expect(collectContextDocReads(entries)).toEqual([
			"C:/a/.pi/skills/code-graph/SKILL.md",
			"openspec/changes/foo/design.md",
			"docs/agent/adr/0088-workspace-dual-home.md",
		]);
		// handler 管线（collect → filter）：三族全部入选候选清单
		expect(filterContextDocs(collectContextDocReads(entries))).toHaveLength(3);
	});

	it("读取失败（toolResult isError: true）不计入；成功与失败混合只留成功", () => {
		const entries = [
			readCall("c1", "C:/a/.pi/skills/ok/SKILL.md"),
			readResult("c1", false),
			readCall("c2", "C:/a/.pi/skills/bad/SKILL.md"),
			readResult("c2", true), // 读取报错（文件不存在等）
		];
		expect(collectContextDocReads(entries)).toEqual([
			"C:/a/.pi/skills/ok/SKILL.md",
		]);
	});

	it("同路径两次读取保留最近位置：去重为一条且排序按最近成功位置", () => {
		const entries = [
			readCall("c1", "C:/s/SKILL.md"),
			readResult("c1", false),
			readCall("c2", "C:/d/design.md"),
			readResult("c2", false),
			readCall("c3", "C:/s/SKILL.md"), // 重读：位置更新为最后一次
			readResult("c3", false),
		];
		// SKILL.md 只出现一条；其最近位置晚于 design.md → 排尾部（尾部 = 最近激活）
		expect(collectContextDocReads(entries)).toEqual([
			"C:/d/design.md",
			"C:/s/SKILL.md",
		]);
	});

	it("非 read 工具的路径不计入（bash/grep 即使 arguments.path 形似保护文档）", () => {
		const entries = [
			entry({
				role: "assistant",
				content: [
					{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "cat SKILL.md" } },
					{ type: "toolCall", id: "g1", name: "grep", arguments: { pattern: "fn", path: "openspec/changes/x/design.md" } },
				],
			}),
			readResult("b1", false),
			readResult("g1", false),
		];
		expect(collectContextDocReads(entries)).toEqual([]);
	});

	it("空分支返回空数组", () => {
		expect(collectContextDocReads([])).toEqual([]);
	});

	it("配不到结果的调用不计入（中止/崩溃尾巴：toolCall 无后续 toolResult）", () => {
		const entries = [
			readCall("c1", "C:/a/.pi/skills/orphan/SKILL.md"), // 无结果配对
			readCall("c2", "C:/a/.pi/skills/ok/SKILL.md"),
			readResult("c2", false),
		];
		expect(collectContextDocReads(entries)).toEqual([
			"C:/a/.pi/skills/ok/SKILL.md",
		]);
	});

	it("畸形调用跳过不抛：arguments 非对象 / path 非字符串或空串 / id 缺失", () => {
		const entries = [
			entry({
				role: "assistant",
				content: [
					{ type: "toolCall", id: "x1", name: "read", arguments: '{"path":"a.md"}' },
					{ type: "toolCall", id: "x2", name: "read", arguments: { path: "" } },
					{ type: "toolCall", id: "x3", name: "read", arguments: { mode: "rw" } },
					{ type: "toolCall", name: "read", arguments: { path: "a.md" } },
				],
			}),
			readResult("x1", false),
			readResult("x2", false),
			readResult("x3", false),
		];
		expect(collectContextDocReads(entries)).toEqual([]);
	});
});
