/**
 * session_compact 域测试 fixture — smart-compact-summary-boundaries §5（任务 5.8）
 * 供 tests/context-restore-regression.test.ts 使用；分支条目形状以会话实录
 * 为铁锚（toolCall 键 id、toolResult 独立消息且 toolCallId/isError 在顶层）。
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateTokens } from "@pi-atelier/shared-utils";

/** 构造「assistant 发起 read → toolResult 成功」的分支条目（实录形状） */
export function makeReadBranch(paths: string[]) {
	const entries: Array<Record<string, unknown>> = [];
	let n = 0;
	for (const path of paths) {
		const id = `call-${n++}`;
		entries.push(
			{
				type: "message",
				message: {
					role: "assistant",
					content: [
						{ type: "toolCall", id, name: "read", arguments: { path } },
					],
				},
			},
			{
				type: "message",
				message: {
					role: "toolResult",
					toolCallId: id,
					toolName: "read",
					content: [{ type: "text", text: "ok" }],
					isError: false,
				},
			},
		);
	}
	return entries;
}

/** session_compact 规则最小形状：无 conditions 无 pattern = 无条件触发 */
export const makeCompactRule = () =>
	({
		hook: "session_compact",
		comment: "steer-reread",
		action: "steer",
		reason: "压缩后上下文文档正文已挥发，需要时请重新阅读",
	}) as const;

/** 复现实现内部块拼装（仅用于计算预算边界 maxTokens，非断言目标） */
export function expectedBlock(p: string, content: string): string {
	const segs = p.replace(/\\/g, "/").split("/").filter(Boolean);
	const display = `${segs[segs.length - 2]}/${segs[segs.length - 1]}`;
	return `===== 上下文恢复: ${display} (${p}) =====\n${content}`;
}

/** 建临时根目录；返回 makeSkill(dirName, content)：在 tmp 下创建真实 SKILL.md */
export function makeSkillFactory(): {
	tmp: string;
	makeSkill: (dirName: string, content: string) => string;
} {
	const tmp = mkdtempSync(join(tmpdir(), "crr-"));
	const makeSkill = (dirName: string, content: string): string => {
		mkdirSync(join(tmp, "skills", dirName), { recursive: true });
		const p = join(tmp, "skills", dirName, "SKILL.md");
		writeFileSync(p, content);
		return p;
	};
	return { tmp, makeSkill };
}

/** 等长正文的一对 SKILL.md + 「两块之和 -1」预算：单独都装得下，合装不下 */
export function makeBudgetPair(
	makeSkill: (dirName: string, content: string) => string,
) {
	const pad = "x".repeat(600);
	const oldPath = makeSkill("old-skill", `OLD-MARKER\n${pad}`);
	const newPath = makeSkill("new-skill", `NEW-MARKER\n${pad}`);
	const maxTokens =
		estimateTokens(expectedBlock(oldPath, `OLD-MARKER\n${pad}`)) +
		estimateTokens(expectedBlock(newPath, `NEW-MARKER\n${pad}`)) -
		1;
	return { oldPath, newPath, maxTokens };
}
