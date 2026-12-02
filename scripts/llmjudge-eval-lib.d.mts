/**
 * scripts/llmjudge-eval-lib.mjs 的类型声明（同名邻近声明，供 tests/*.ts typecheck）
 */
export declare const JUDGE_TEXT_MAX: number;
export declare const JUDGE_MAX_TOKENS: number;
export declare const JUDGE_TIMEOUT_MS: number;
export declare const JUDGE_TEMPERATURE: number;
export declare const JUDGE_SYSTEM_PROMPT: string;
export declare function parseYesNo(output: string): "是" | "否" | null;
export declare function buildJudgeUserText(
	question: string,
	text: string,
): string;
export declare function buildJudgeMessages(userText: string): Array<{
	role: "user";
	content: Array<{ type: "text"; text: string }>;
	timestamp: number;
}>;
export declare const JUDGE_REQUEST_OPTIONS: Readonly<{
	maxTokens: number;
	temperature: number;
}>;
export declare function resolveEvalModel(
	explicit: string | undefined,
	settingsTop: Record<string, unknown> | undefined | null,
	shepherdSection: Record<string, unknown> | undefined | null,
): string | undefined;
export declare function detectThrottledRun(results: Array<{ ok: boolean; verdict: string; raw: string }>): {
	throttled: boolean;
	emptyFails: number;
	fails: number;
};
