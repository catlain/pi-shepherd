/**
 * eval 限流形态判定测试（快修 5c，2026-12-02，来源 change llmjudge-runtime-alignment 批 5b 事故）
 *
 * 背景：批 5b 全量回归 15 轮中 8 轮无效——供应商限流返回空 200 体，eval 逐 case 记为
 * PARSE_FAIL raw=""，一轮 12~16 case 仅耗 3 秒；当时差点被当作 prompt 失败记入矩阵。
 * 本测试钉住「失败全为空回复 → 本轮无效」的判定函数；llmjudge-eval.mjs 据此退出码 2
 * （区别于 1 = 真实失败），并支持 --sleep=<ms> case 间节流。
 */
import { describe, expect, it } from "vitest";
import { detectThrottledRun } from "../scripts/llmjudge-eval-lib.mjs";

const ok = { ok: true, verdict: "是", raw: "是" };
const emptyFail = { ok: false, verdict: "PARSE_FAIL", raw: "" };
const nonEmptyFail = { ok: false, verdict: "PARSE_FAIL", raw: "无法判断" };
const callFail = { ok: false, verdict: "ERR", raw: "HTTP 429" };

describe("eval 限流形态判定 detectThrottledRun", () => {
	it("失败项全部是空回复 PARSE_FAIL → throttled（限流空体形态）", () => {
		const r = detectThrottledRun([ok, emptyFail, emptyFail]);
		expect(r.throttled).toBe(true);
		expect(r.emptyFails).toBe(2);
		expect(r.fails).toBe(2);
	});

	it("含非空 PARSE_FAIL 或 CALL_FAIL/ERR → 不算限流（真实 prompt/解析/调用失败）", () => {
		expect(detectThrottledRun([ok, emptyFail, nonEmptyFail]).throttled).toBe(false);
		expect(detectThrottledRun([ok, emptyFail, callFail]).throttled).toBe(false);
	});

	it("无失败或空输入 → 不算限流（不误伤）", () => {
		expect(detectThrottledRun([ok, ok]).throttled).toBe(false);
		expect(detectThrottledRun([]).throttled).toBe(false);
	});
});
