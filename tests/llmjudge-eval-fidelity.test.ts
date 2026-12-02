/**
 * llmJudge eval 管线保真断言 — 行为级（change llmjudge-runtime-alignment 3.3）
 *
 * 防再分叉（行为面）：vitest 内 mock completeSimple 捕获真实 judge.ts→llm.ts
 * 拼装的请求，与 eval 侧拼装单源 scripts/llmjudge-eval-lib.mjs 同输入产出
 * 逐字段对照。源码锚点面见 tests/llmjudge-eval-anchors.test.ts。
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { calls } = vi.hoisted(() => ({
	calls: [] as Array<{
		model: unknown;
		req: {
			systemPrompt: string;
			messages: Array<{
				role: string;
				content: Array<{ type: string; text: string }>;
				timestamp: number;
			}>;
		};
		options: Record<string, unknown>;
	}>,
}));

// 捕获请求：judge.ts→llm.ts 真实拼装路径经此浮出（只 mock completeSimple 边界）
vi.mock("@earendil-works/pi-ai/compat", () => ({
	completeSimple: async (
		model: unknown,
		req: {
			systemPrompt: string;
			messages: Array<{
				role: string;
				content: Array<{ type: string; text: string }>;
				timestamp: number;
			}>;
		},
		options: Record<string, unknown>,
	) => {
		calls.push({ model, req, options });
		return { stopReason: "stop", content: [{ type: "text", text: "是" }] };
	},
}));

import { createJudge } from "@pi-atelier/shared-utils/judge";
import { parseYesNo as onlineParseYesNo } from "../shepherd/llm-judge";
import {
	JUDGE_MAX_TOKENS,
	JUDGE_REQUEST_OPTIONS,
	JUDGE_SYSTEM_PROMPT as evalSystem,
	JUDGE_TEMPERATURE,
	JUDGE_TEXT_MAX,
	buildJudgeMessages,
	buildJudgeUserText,
	parseYesNo as evalParseYesNo,
} from "../scripts/llmjudge-eval-lib.mjs";

// 线上判定管线实例（真实 judge.ts createJudge + 线上消费层 systemPrompt；日志落 tmp 隔离）
const judge = createJudge<"是" | "否">({
	label: "[fidelity-test]",
	systemPrompt: evalSystem, // 镜像线上消费方 llm-judge.ts 的传参形态（骨架缺省 SYSTEM 线上不可达）
	parse: (s: string) => (s === "是" ? "是" : null),
	judgeLogPath: join(tmpdir(), "llmjudge-fidelity-test.log"),
});
const ctxStub = {
	model: { provider: "zai-coding-cn", id: "glm-5.3" },
	modelRegistry: {
		find: (p: string, i: string) => ({
			provider: p,
			id: i,
			baseUrl: "https://stub.invalid",
			api: "openai-completions",
		}),
		getApiKeyAndHeaders: async () => ({
			ok: true as const,
			apiKey: "stub-key",
			headers: undefined,
		}),
	},
};
judge.setContext(ctxStub as unknown as ExtensionContext);

beforeEach(() => {
	calls.length = 0;
});

describe("llmjudge eval 管线保真（行为级：与真实 judge.ts 拼装对照）", () => {
	it("结构同源：真实 judge.ts 拼装的请求与 lib 同输入产出逐字段全等", async () => {
		const q = "是否包含道歉？";
		const t = "抱歉给你带来困扰。";
		const answer = await judge.judge({
			question: q,
			text: t,
			contextLabel: "同源断言",
		});
		expect(answer).toBe("是");
		expect(calls).toHaveLength(1);
		const cap = calls[0];
		expect(cap.req.systemPrompt).toBe(evalSystem);
		expect(cap.req.messages).toHaveLength(1);
		expect(cap.req.messages[0].role).toBe("user");
		expect(cap.req.messages[0].content[0].type).toBe("text");
		expect(cap.req.messages[0].content[0].text).toBe(buildJudgeUserText(q, t));
		expect(typeof cap.req.messages[0].timestamp).toBe("number");
	});

	it("① 截断 8000：超长文本截到 JUDGE_TEXT_MAX 且与 judge.ts 行为一致", async () => {
		const longText = "x".repeat(9000);
		await judge.judge({ question: "Q", text: longText, contextLabel: "截断" });
		const online = calls[0].req.messages[0].content[0].text;
		const beginIdx = online.indexOf("<<<BEGIN_TEXT>>>\n");
		const endIdx = online.indexOf("\n<<<END_TEXT>>>");
		const wrapped = online.slice(beginIdx + "<<<BEGIN_TEXT>>>\n".length, endIdx);
		expect(wrapped).toHaveLength(JUDGE_TEXT_MAX);
		expect(online).toBe(buildJudgeUserText("Q", longText));
	});

	it("② maxTokens 4096 / ⑦ temperature 0.1：completeSimple 采样字段面与参照一致", async () => {
		await judge.judge({ question: "Q", text: "t", contextLabel: "采样" });
		const options = calls[0].options;
		expect(options.maxTokens).toBe(4096);
		expect(options.maxTokens).toBe(JUDGE_MAX_TOKENS);
		expect(options.temperature).toBe(0.1);
		expect(options.temperature).toBe(JUDGE_TEMPERATURE);
		expect(JUDGE_REQUEST_OPTIONS).toEqual({ maxTokens: 4096, temperature: 0.1 });
	});

	it("③ parse 语义：lib.parseYesNo 与线上 llm-judge.ts parseYesNo 行为逐例全等", () => {
		const cases: Array<[string, "是" | "否" | null]> = [
			["是", "是"],
			["否", "否"],
			["**是**", "是"],
			["答案：是", "是"],
			["Yes", "是"],
			["yes", "是"],
			["No", "否"],
			["我认為是", "是"],
			["最终答案 no", "否"],
			["  是", "是"],
			["\n\n是", "是"],
			["是的", "是"],
			["", null],
			["无法判断", null],
			["好的\n否", null],
			["分析完毕：no！", "否"],
		];
		for (const [input, expected] of cases) {
			expect(
				evalParseYesNo(input),
				`lib.parseYesNo(${JSON.stringify(input)})`,
			).toBe(expected);
			expect(
				onlineParseYesNo(input),
				`线上函数同例 ${JSON.stringify(input)}`,
			).toBe(expected);
		}
	});

	it("⑥ content 数组形态：lib.messages 与 llm.ts 同构（线上请求实证）", async () => {
		await judge.judge({ question: "Q", text: "t", contextLabel: "形态" });
		const msgs = buildJudgeMessages("U");
		expect(msgs).toHaveLength(1);
		expect(msgs[0].role).toBe("user");
		expect(Array.isArray(msgs[0].content)).toBe(true);
		expect(msgs[0].content[0]).toEqual({ type: "text", text: "U" });
		expect(typeof msgs[0].timestamp).toBe("number");
		// 线上请求（真实 llm.ts 代码路径产出）同为 content 数组
		expect(Array.isArray(calls[0].req.messages[0].content)).toBe(true);
	});
});
