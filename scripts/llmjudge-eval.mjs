// llmJudge prompt 评估脚本：对给定语料跑真实 LLM 判断，输出判定矩阵
// 用法: node scripts/llmjudge-eval.mjs <语料.json> [prompt覆盖文本] [provider/model]
// 拼装/截断/超时/温度/parse/模型回退链全部经 ./llmjudge-eval-lib.mjs（线上管线镜像，
// 对照断言见 tests/llmjudge-eval-fidelity.test.ts）——本文件不内联任何判定字段值。
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import {
	JUDGE_SYSTEM_PROMPT,
	JUDGE_TIMEOUT_MS,
	JUDGE_REQUEST_OPTIONS,
	buildJudgeUserText,
	buildJudgeMessages,
	parseYesNo,
	resolveEvalModel,
} from "./llmjudge-eval-lib.mjs";
const require = createRequire(import.meta.url);
const compat = require("C:/Users/Administrator/.pi/agent/git/github.com/catlain/_sdk-link/node_modules/@earendil-works/pi-ai/dist/compat.js");

const SETTINGS_PATH = `${homedir()}/.pi/agent/settings.json`;

const casesFile = process.argv[2] ?? ".pi/tmp/llmjudge-cases.json";
const promptOverride = process.argv[3];
const modelArg = process.argv[4]; // 可选：provider/model（回退链第一步，显式优先）
const spec = JSON.parse(readFileSync(casesFile, "utf8"));
const judgePrompt = promptOverride || spec.prompt_under_test; // || 空串回退文件版（?? 不吃空串，2026-12-20 传参事故）

function loadSettings() {
	try {
		return JSON.parse(readFileSync(SETTINGS_PATH, "utf8"));
	} catch {
		return {};
	}
}

async function main() {
	// 模型回退链镜像 judge.ts resolveModel：显式 → settings.judgeModel → shepherd.judgeModel
	// → 会话默认（eval 无 ctx.model，以 settings defaultProvider/defaultModel 解析等价；
	// 全部落空报错退出 = 线上 CALL_FAIL 的 fail-fast，无硬编码兜底模型）
	const settings = loadSettings();
	const modelId = resolveEvalModel(modelArg, settings, settings.shepherd);
	if (!modelId)
		throw new Error(
			"模型不可用：argv[4] / settings.judgeModel / shepherd.judgeModel / defaultProvider+defaultModel 全部落空",
		);
	const [mp, mi] = modelId.split("/"); // 5.4 由 models.json 追加，下方合并复刻线上
	let model;
	try {
		model = compat.getModel(mp, mi);
	} catch {
		/* 内置 catalog 无此 id 时走 models.json 合并 */
	}
	if (!model) {
		const custom = JSON.parse(
			readFileSync(`${homedir()}/.pi/agent/models.json`, "utf8"),
		).providers?.[mp]?.models?.find((m) => m.id === mi);
		if (!custom)
			throw new Error(`model ${mp}/${mi} 不在内置 catalog 也不在 models.json`);
		const skeleton = compat.getModel(mp, "glm-5.3"); // 同 provider 内置骨架（api/baseUrl 语义）
		model = { ...skeleton, ...custom };
	}
	const auth = JSON.parse(readFileSync(`${homedir()}/.pi/agent/auth.json`, "utf8"));
	const apiKey = auth[mp]?.key
		?? (mp === "zai" ? process.env.ZAI_API_KEY : process.env.ZAI_CODING_CN_API_KEY);
	if (!apiKey) throw new Error(`无 ${mp} key（auth.json 或 env）`);
	let pass = 0,
		fail = 0;
	console.log(
		`prompt（${promptOverride ? "覆盖版" : "基线"}）：${judgePrompt.slice(0, 40)}…\n`,
	);
	for (const c of spec.cases) {
		const user = buildJudgeUserText(judgePrompt, c.text); // ①截断 8000 + 分隔符包裹
		let verdict = "ERR",
			raw = "";
		try {
			const ac = new AbortController();
			const timer = setTimeout(() => ac.abort(), JUDGE_TIMEOUT_MS); // ④超时对齐线上 message_end 15s
			const result = await compat.completeSimple(
				model,
				{ systemPrompt: JUDGE_SYSTEM_PROMPT, messages: buildJudgeMessages(user) }, // ⑥content 数组形态
				{ apiKey, headers: auth[mp]?.headers, signal: ac.signal, ...JUDGE_REQUEST_OPTIONS }, // ②maxTokens 4096 ⑦temperature 0.1
			);
			clearTimeout(timer);
			raw = (result.content ?? [])
				.filter((b) => b.type === "text")
				.map((b) => b.text)
				.join("\n"); // llm.ts 同款 \n 拼接
			verdict = parseYesNo(raw) ?? "PARSE_FAIL"; // ③是/否/yes/no 任意位置语义
		} catch (e) {
			verdict = "ERR:" + String(e?.message ?? e).slice(0, 60);
		}
		const ok = c.expect.split("|").includes(verdict);
		ok ? pass++ : fail++;
		console.log(`${ok ? "✓" : "✗"} [${c.id}] 预期=${c.expect} 判定=${verdict}  ${c.note}`);
		if (!ok) console.log(`    原始回复: ${JSON.stringify(raw.slice(0, 80))}`);
	}
	console.log(`\n结果: ${pass} 通过 / ${fail} 失败（共 ${spec.cases.length}）`);
	process.exit(fail === 0 ? 0 : 1);
}
main();
