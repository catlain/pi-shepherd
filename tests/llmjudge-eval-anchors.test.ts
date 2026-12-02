/**
 * llmJudge eval 管线保真断言 — 源码锚点级（change llmjudge-runtime-alignment 3.3）
 *
 * 防再分叉（锚点面）：线上参照源文件文本提取，守 eval 侧常量与参照实现一致、
 * eval.mjs 无旧分叉形态回归。行为级对照见 tests/llmjudge-eval-fidelity.test.ts。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	JUDGE_SYSTEM_PROMPT as evalSystem,
	JUDGE_TIMEOUT_MS as evalTimeout,
	resolveEvalModel,
} from "../scripts/llmjudge-eval-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readSrc = (p: string): string => readFileSync(join(root, p), "utf8");
// 镜像口径 = node_modules 副本（与线上判定同源），非源码仓
const onlineJudgeTs = readSrc(
	"node_modules/@pi-atelier/shared-utils/src/judge.ts",
);
const onlineLlmJudgeTs = readSrc("shepherd/llm-judge.ts");
const evalMjs = readSrc("scripts/llmjudge-eval.mjs");
const libMjs = readSrc("scripts/llmjudge-eval-lib.mjs");

function extractString(src: string, constName: string): string {
	const m = src.match(new RegExp(`const ${constName} =\\s*"([^"]+)"`));
	expect(m, `${constName} 源码提取失败`).toBeTruthy();
	return m![1];
}

describe("llmjudge eval 管线保真（锚点级：参照实现文本守卫）", () => {
	it("SYSTEM prompt 同步：lib === llm-judge.ts 源码提取", () => {
		const online = extractString(onlineLlmJudgeTs, "JUDGE_SYSTEM_PROMPT");
		expect(evalSystem).toBe(online);
	});

	it("④ 超时 15s：lib === 线上 JUDGE_TIMEOUT_MS === judge.ts 缺省；eval.mjs 无 30000 残留", () => {
		expect(evalTimeout).toBe(15000);
		expect(onlineLlmJudgeTs).toMatch(/const JUDGE_TIMEOUT_MS = 15000/);
		expect(onlineJudgeTs).toMatch(/defaultTimeoutMs = 15000/);
		expect(evalMjs).not.toMatch(/30000/);
	});

	it("⑦ temperature 0.1：judge.ts judgeTemperature 缺省锚点", () => {
		expect(onlineJudgeTs).toMatch(/judgeTemperature = 0\.1/);
	});

	it("⑤ 模型回退链：lib 链序行为 + judge.ts resolveModel 参照锚点", () => {
		expect(
			resolveEvalModel("zai/glm-5.3", { judgeModel: "a/b" }, { judgeModel: "c/d" }),
		).toBe("zai/glm-5.3");
		expect(
			resolveEvalModel(undefined, { judgeModel: "a/b" }, { judgeModel: "c/d" }),
		).toBe("a/b");
		expect(resolveEvalModel(undefined, {}, { judgeModel: "c/d" })).toBe("c/d");
		expect(
			resolveEvalModel(
				undefined,
				{ defaultProvider: "zai-coding-cn", defaultModel: "glm-5.4" },
				undefined,
			),
		).toBe("zai-coding-cn/glm-5.4");
		expect(resolveEvalModel(undefined, {}, undefined)).toBeUndefined();
		expect(resolveEvalModel(undefined, undefined, undefined)).toBeUndefined();
		// 参照锚点：judge.ts resolveModel 链序未变（顶层 judgeModel → legacySectionKeys 循环）
		expect(onlineJudgeTs).toContain('getSettingsValue<string>("judgeModel", "")');
		expect(onlineJudgeTs).toContain("legacySectionKeys");
	});

	it("eval 必经 lib：eval.mjs 无手拼回归（无内联包裹分隔符/旧行首 parse/SYSTEM 手抄）", () => {
		expect(evalMjs).toContain('from "./llmjudge-eval-lib.mjs"');
		expect(evalMjs).not.toContain("<<<BEGIN_TEXT>>>");
		expect(evalMjs).not.toMatch(/^\W*\(是\|否\)/m); // 旧 parseYesNo 正则形态
		expect(evalMjs).not.toContain("你是判断器"); // SYSTEM 不手抄
		expect(libMjs).toContain("<<<BEGIN_TEXT>>>"); // lib 是拼装单源
	});
});
