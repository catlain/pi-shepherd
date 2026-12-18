/**
 * session_compact 回归测试 — smart-compact-summary-boundaries §5（任务 5.8）
 *
 * 回归——取数段改造后四个既有行为不变（handler 取数改为 getBranch() →
 * collectContextDocReads(...)，取数之后的行为必须前后一致）：
 * 1. 预算截断：候选从新到旧装填，超预算不注入并进 skipped（点名 + 审计行）；
 * 2. isSubagent 短路：子代理不回补（连 empty 审计行都无），steer 同样不发；
 * 3. contextRestore.enabled=false 短路：不回补、无 empty 行，steer 维持原行为；
 * 4. steer 联动：restoredDocs > 0 → 跳过 steer 文本（skipped 点名照发）；
 *    restoredDocs = 0 → steer 照常发出。
 * fixture 以会话实录为铁锚（tests/helpers/compaction-session-fixture），复用
 * helpers/message-end-helper；规则矩阵见 index-compaction.test.ts，供数与
 * 审计见 compaction-branch-source.test.ts，注入内容见 compaction-payload.test.ts。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logRestore } from "../shepherd/restore-log";
import {
	makeBudgetPair,
	makeCompactRule,
	makeReadBranch,
	makeSkillFactory,
} from "./helpers/compaction-session-fixture";
import {
	makeCtx,
	makeMockPi,
	mockGetEffectiveConfig,
	mockHints,
	mockIsSubagent,
	mockLoadRules,
} from "./helpers/message-end-helper";

// 恢复审计日志 mock：拦截真实写盘并供断言
vi.mock("../shepherd/restore-log", () => ({ logRestore: vi.fn() }));

describe("session_compact 回归——取数段改造后四个既有行为不变", () => {
	let pi: ReturnType<typeof makeMockPi>;
	let makeSkill: (dirName: string, content: string) => string;

	const auditLines = () =>
		vi.mocked(logRestore).mock.calls.map((c) => String(c[0]));

	beforeEach(() => {
		vi.clearAllMocks();
		mockHints.length = 0;
		mockLoadRules.mockReturnValue([]);
		mockIsSubagent.mockReturnValue(false);
		vi.useFakeTimers();
		({ makeSkill } = makeSkillFactory());
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	/** 注册扩展；contextRestore 配置在注册时被消费，用例须先定配置再调本函数 */
	async function register(config?: { enabled: boolean; maxTokens: number }) {
		mockGetEffectiveConfig.mockReturnValue({
			config: { contextRestore: config ?? { enabled: true, maxTokens: 40000 } },
			sources: {},
		});
		vi.resetModules();
		const mod = await import("../index");
		pi = makeMockPi();
		mod.default(pi as unknown as ExtensionAPI);
	}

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

	it("行为1+4正向 预算截断：从新到旧装填，超预算进 skipped；restoredDocs>0 → steer 跳过、点名照发", async () => {
		// 等长正文 → 两块仅路径段有差异，谁先装谁进 restored：
		// 最近激活（分支靠后）的 new 必须先装，以此钉住装填方向。
		const { oldPath, newPath, maxTokens } = makeBudgetPair(makeSkill);
		await register({ enabled: true, maxTokens });
		const rule = makeCompactRule();
		mockLoadRules.mockReturnValue([rule]);

		await fire(
			{ type: "session_compact", reason: "threshold", willRetry: false },
			makeReadBranch([oldPath, newPath]), // old 先读、new 后读 → 倒序装填
		);

		// 最近的 new 注入，更早的 old 超预算不注入
		expect(pi.sendMessage).toHaveBeenCalledTimes(1);
		const [msg] = pi.sendMessage.mock.calls[0] as [Record<string, unknown>];
		expect(msg.customType).toBe("shepherd.contextRestore");
		const content = String(msg.content);
		expect(content).toContain("NEW-MARKER");
		expect(content).not.toContain("OLD-MARKER");
		const details = msg.details as { restored: string[]; skipped: string[] };
		expect(details.restored).toEqual([newPath]);
		expect(details.skipped).toEqual([oldPath]);

		// restored=1 > 0 → steer 文本被跳过；hints 只剩 skipped 无条件点名
		expect(mockHints).toHaveLength(1);
		expect(mockHints[0].text).not.toContain(rule.reason);
		expect(mockHints[0].text).toContain("未能自动恢复");
		expect(mockHints[0].text).toContain(oldPath);
		expect(mockHints[0].label).toBe("context-restore-skipped");

		const logged = auditLines();
		expect(logged.map((l) => l.split(" ")[0])).toEqual([
			"entry",
			"skipped",
			"ok",
		]);
		expect(logged[1]).toContain(`names=${oldPath}`);
		expect(logged[2]).toContain("restored=1 skipped=1");
	});

	it("行为2 isSubagent 短路：子代理不回补（无注入、无 empty 行），规则 steer 同样不发", async () => {
		mockIsSubagent.mockReturnValue(true);
		mockLoadRules.mockReturnValue([makeCompactRule()]);
		const skillPath = makeSkill("my-skill", "---\nname: my-skill\n---\n正文");
		await register({ enabled: true, maxTokens: 40000 });

		await fire(
			{ type: "session_compact", reason: "threshold", willRetry: false },
			makeReadBranch([skillPath]), // 分支有真实候选——短路失效就会注入
		);

		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(mockHints).toHaveLength(0);
		// 短路发生在 performContextRestore 最前：连 empty 审计行都无
		expect(auditLines().map((l) => l.split(" ")[0])).toEqual(["entry"]);
	});

	it("行为3 contextRestore.enabled=false 短路：不回补、无 empty 行，steer 维持原提醒", async () => {
		const rule = makeCompactRule();
		mockLoadRules.mockReturnValue([rule]);
		const skillPath = makeSkill("my-skill", "---\nname: my-skill\n---\n正文");
		await register({ enabled: false, maxTokens: 40000 });

		await fire(
			{ type: "session_compact", reason: "threshold", willRetry: false },
			makeReadBranch([skillPath]), // 分支有真实候选——短路失效就会注入
		);

		expect(pi.sendMessage).not.toHaveBeenCalled();
		// restoredDocs=0 → steer 文本照常发出（text 带推送前缀，正文为规则原样）
		expect(mockHints).toEqual([
			{ text: expect.stringContaining(rule.reason), label: rule.comment },
		]);
		// 短路发生在空集判定之前：无 empty 审计行
		expect(auditLines().map((l) => l.split(" ")[0])).toEqual(["entry"]);
	});

	it("行为4反向 开启但空集：restoredDocs=0 → steer 照常发出，且空集有 empty 行", async () => {
		const rule = makeCompactRule();
		mockLoadRules.mockReturnValue([rule]);
		await register();

		await fire(
			{ type: "session_compact", reason: "manual", willRetry: false },
			[],
		);

		expect(pi.sendMessage).not.toHaveBeenCalled();
		expect(mockHints).toEqual([
			{ text: expect.stringContaining(rule.reason), label: rule.comment },
		]);
		// 空集路径有 empty 审计行（与关闭/子代理短路的仅-entry 形态区分）
		expect(auditLines().map((l) => l.split(" ")[0])).toEqual([
			"entry",
			"empty",
		]);
	});
});
