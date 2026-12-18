/**
 * 上下文文档恢复注入（context-restore）
 *
 * 压缩把消息历史摘要化后，read 过的上下文文档正文随之挥发。本模块
 * 承担激活源提取与决策两职，回补范围 = 保护文档清单（与 aging 豁免
 * 单一事实源一致，见 @pi-atelier/shared-utils protected-docs）：
 *   1. 激活源：会话记录真源——ctx.sessionManager.getBranch() 当前分支
 *      全部条目（含历次 compaction entry 之前的）中 read 工具的成功
 *      调用（跨消息配对 toolResult，读取报错/配不到结果不计入）→
 *      谓词过滤为候选清单
 *   2. 注入决策：读盘取正文 → maxTokens 预算截断（最近激活优先）→
 *      产出注入正文与未恢复名单
 *
 * 保护文档 = 技能入口 SKILL.md（任意目录树）+ openspec/changes/{change}/design.md
 * + docs/agent/ 架构宪法文档（ADR/INVARIANTS/Design Note）。proposal/tasks/
 * specs 增量/主规格不回补——旧快照留在上下文是负资产，挥发逼着重读拿实况。
 *
 * 无自有状态：会话记录即激活真源（jsonl 连续统计）——resume / reload
 * / fork 等进程边界天然免疫。
 *
 * 注入调用（sendMessage）与提醒联动在 compaction.ts 的 session_compact
 * 回调里完成（职责分离：本模块纯函数，副作用集中在回调）。
 */

import { readFileSync } from "node:fs";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	isConstitutionalDocPath as isContextDocPath,
	estimateTokens,
} from "@pi-atelier/shared-utils";

/** contextRestore 配置（settings.json shepherd.contextRestore 子键）
 * 仅 token 预算约束（不限文档个数——超预算按最近激活优先截断） */
export interface ContextRestoreConfig {
	enabled: boolean;
	maxTokens: number;
}

export const DEFAULT_CONTEXT_RESTORE: ContextRestoreConfig = {
	enabled: true,
	maxTokens: 40000,
};

/** 纯函数谓词（单一事实源 shared-utils）：保护文档清单命中判断。
 *  本地历史导出名保留为别名（护住既有测试 import 与 filterContextDocs 调用），
 *  语义与实现见 @pi-atelier/shared-utils protected-docs。 */
export { isContextDocPath };

/**
 * 激活源提取：会话记录（ctx.sessionManager.getBranch() 当前分支全部
 * 条目，含历次 compaction entry 之前的）→ read 工具成功调用的路径清单。
 *
 * 形态契约（对齐会话实录）:
 * - read 调用在 assistant 消息 content[] 的 toolCall 块上（键 id / name /
 *   arguments，arguments 恒为对象，参数路径键 path）；arguments 非对象、
 *   path 非字符串或空串的畸形调用跳过不抛
 * - 工具结果是独立 toolResult 消息（toolCallId / isError 在消息顶层，
 *   isError 恒为布尔）；跨消息配对，读取报错与配不到结果（中止/崩溃
 *   尾巴）的调用不计入
 * - 按消息序去重：同路径保留最近读取位置；返回读取序清单（首条最早）
 */
export function collectContextDocReads(entries: readonly SessionEntry[]): string[] {
	// 已发起待配对的 read 调用：toolCallId → path
	const pending = new Map<string, string>();
	// 已确认成功的路径 → 最近一次成功所在的条目序（同路径后读覆盖先读）
	const latest = new Map<string, number>();
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		if (entry.type !== "message") continue;
		const msg = entry.message as {
			role?: unknown;
			content?: unknown;
			toolCallId?: unknown;
			isError?: unknown;
		};
		if (msg.role === "assistant" && Array.isArray(msg.content)) {
			for (const block of msg.content) {
				const tc = block as {
					type?: unknown;
					id?: unknown;
					name?: unknown;
					arguments?: unknown;
				};
				if (tc.type !== "toolCall" || tc.name !== "read") continue;
				if (typeof tc.id !== "string") continue;
				if (typeof tc.arguments !== "object" || tc.arguments === null) continue;
				const path = (tc.arguments as { path?: unknown }).path;
				if (typeof path !== "string" || path === "") continue;
				pending.set(tc.id, path);
			}
		} else if (msg.role === "toolResult" && typeof msg.toolCallId === "string") {
			const path = pending.get(msg.toolCallId);
			if (path === undefined) continue; // 配不到结果：中止/崩溃尾巴
			pending.delete(msg.toolCallId);
			if (msg.isError !== false) continue; // 读取报错不计入
			latest.set(path, i);
		}
	}
	// 读取序：按最近成功位置升序（首条最早）
	return [...latest.entries()].sort((a, b) => a[1] - b[1]).map(([path]) => path);
}

/**
 * 激活源适配：readFiles（collectContextDocReads 提取的 read 成功调用
 * 清单）→ 受保护文档候选清单。
 * 数组序即激活序（提取端：按最近成功读取位置升序，尾部 = 最近激活）；
 * Set 保序去重（防御重复读取）。
 * 非数组/缺失输入 → 空清单（空集路径，调用方负责观测提示）。
 */
export function filterContextDocs(readFiles: unknown): string[] {
	if (!Array.isArray(readFiles)) return [];
	const seen = new Set<string>();
	for (const p of readFiles) {
		if (typeof p !== "string") continue;
		if (!isContextDocPath(p)) continue;
		seen.add(p);
	}
	return [...seen];
}

/** 注入决策产物 */
export interface RestoreDecision {
	/** 恢复注入正文（空串 = 无可注入内容） */
	body: string;
	/** 成功注入的文档路径 */
	restored: string[];
	/** 未恢复路径（读盘失败或超上限截断） */
	skipped: string[];
}

/** 边界标记显示名：父目录/文件名 两段式（技能如 code-graph/SKILL.md，
 * 文档如 add-skill-restore-injection/design.md——两类都有区分度） */
function displayPath(path: string): string {
	const norm = path.replace(/\\/g, "/");
	const segs = norm.split("/").filter(Boolean);
	return segs.length >= 2 ? `${segs[segs.length - 2]}/${segs[segs.length - 1]}` : norm;
}

/**
 * 注入决策：按最近激活优先读盘取正文，受 maxTokens 预算约束
 * （不限文档个数）；被截断/读盘失败的路径进 skipped 名单（调用方负责
 * 提醒点名）。超限时继续尝试更早激活的文档（限额内最大化恢复数量）。
 */
export function buildRestoreDecision(
	docPaths: string[],
	config: ContextRestoreConfig,
): RestoreDecision {
	const restored: string[] = [];
	const skipped: string[] = [];
	const parts: string[] = [];
	let tokensUsed = 0;

	// 最近激活优先：倒序遍历
	for (const path of [...docPaths].reverse()) {
		let content: string;
		try {
			content = readFileSync(path, "utf-8");
		} catch {
			skipped.push(path);
			continue;
		}
		const block = `===== 上下文恢复: ${displayPath(path)} (${path}) =====\n${content}`;
		const blockTokens = estimateTokens(block);
		if (tokensUsed + blockTokens > config.maxTokens) {
			skipped.push(path);
			continue;
		}
		tokensUsed += blockTokens;
		restored.push(path);
		parts.push(block);
	}

	return { body: parts.join("\n\n"), restored, skipped };
}
