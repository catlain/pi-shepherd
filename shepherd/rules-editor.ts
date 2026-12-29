/**
 * Shepherd 规则文件安全编辑器
 *
 * 提供 rules.json 的安全增删改查：
 * - 写入前校验（必填字段、正则合法性、枚举值）
 * - 自动备份（.bak）
 * - 写入后回读验证
 * - 失败自动回滚
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { validateHookActionCombo, validateRule } from "./rules-validate";

export type { ValidationResult } from "./rules-validate";
export { validateRule } from "./rules-validate";

// ── 类型 ──────────────────────────────────────────────────

export interface RuleSummary {
	index: number;
	comment: string;
	action?: string;
	tool?: string;
	hook?: string;
	enabled?: boolean;
	pattern?: string;
}

export interface ListResult {
	rules: RuleSummary[];
	count: number;
	error?: string;
}

export interface RuleDetail {
	index: number;
	[key: string]: unknown;
}

export interface ListDetailResult {
	rules: RuleDetail[];
	count: number;
	error?: string;
}

export interface WriteResult {
	success: boolean;
	error?: string;
	index?: number;
	deleted?: { comment: string; [key: string]: unknown };
	duplicate?: { index: number; comment: string; rule: Record<string, unknown> };
	warning?: string;
}

// ── 文件操作辅助 ──────────────────────────────────────────

interface FileData {
	rules: Record<string, unknown>[];
	error?: string;
}

function readFile(filePath: string): FileData {
	if (!fs.existsSync(filePath)) return { rules: [] };
	try {
		const raw = fs.readFileSync(filePath, "utf-8");
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) {
			return {
				rules: [],
				error: `顶层必须是 JSON 数组，当前是 ${typeof parsed}`,
			};
		}
		return { rules: parsed };
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : String(e);
		return { rules: [], error: `JSON 解析失败: ${msg}` };
	}
}

function safeWrite(
	filePath: string,
	rules: Record<string, unknown>[],
): WriteResult {
	const backupPath = `${filePath}.bak`;
	if (fs.existsSync(filePath)) fs.copyFileSync(filePath, backupPath);
	const dir = path.dirname(filePath);
	if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(filePath, JSON.stringify(rules, null, "\t"), "utf-8");
	try {
		const raw = fs.readFileSync(filePath, "utf-8");
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) throw new Error("not array");
		return { success: true };
	} catch {
		if (fs.existsSync(backupPath)) fs.copyFileSync(backupPath, filePath);
		return { success: false, error: "写入后验证失败，已从备份恢复" };
	}
}

// ── 去重签名 ─────────────────────────────────────────────

/** 规范化 conditions 数组：按 field+pattern 排序，取关键属性 */
function normalizeConditions(
	conditions: Array<Record<string, unknown>>,
): string {
	const normalized = conditions
		.map((c) => ({
			f: (c.field as string) || "",
			p: (c.pattern as string) || "",
		}))
		.sort((a, b) => (a.f + a.p).localeCompare(b.f + b.p));
	return JSON.stringify(normalized);
}

/** 生成规则去重签名 key */
export function dedupKey(rule: Record<string, unknown>): string {
	const tool = (rule.tool as string) || "";
	const hook = (rule.hook as string) || "";
	const action = (rule.action as string) || "";
	let trigger: string;
	if (Array.isArray(rule.conditions) && rule.conditions.length > 0) {
		trigger = normalizeConditions(
			rule.conditions as Array<Record<string, unknown>>,
		);
	} else if (rule.pattern) {
		trigger = rule.pattern as string;
	} else if (rule.check) {
		trigger = rule.check as string;
	} else {
		trigger = "";
	}
	return `${tool}|${hook}|${trigger}|${action}`;
}

/** 在规则数组中查找签名相同的规则，返回 index 或 null */
export function findDuplicateBySignature(
	rules: Record<string, unknown>[],
	newRule: Record<string, unknown>,
): number | null {
	const newKey = dedupKey(newRule);
	for (let i = 0; i < rules.length; i++) {
		if (dedupKey(rules[i]) === newKey) return i;
	}
	return null;
}

// ── 公开 API ─────────────────────────────────────────────

export function listRules(filePath: string): ListResult {
	const { rules, error } = readFile(filePath);
	if (error) return { rules: [], count: 0, error };
	return {
		rules: rules.map((r, i) => ({
			index: i,
			comment: (r.comment as string) || "",
			action: r.action as string | undefined,
			tool: r.tool as string | undefined,
			hook: r.hook as string | undefined,
			enabled: r.enabled as boolean | undefined,
			pattern: r.pattern as string | undefined,
		})),
		count: rules.length,
	};
}

export function listRulesDetail(filePath: string): ListDetailResult {
	const { rules, error } = readFile(filePath);
	if (error) return { rules: [], count: 0, error };
	return {
		rules: rules.map((r, i) => ({ index: i, ...r })),
		count: rules.length,
	};
}

export function getRuleDetail(
	filePath: string,
	index: number,
): RuleDetail | { error: string } {
	const { rules, error } = readFile(filePath);
	if (error) return { error };
	if (index < 0 || index >= rules.length)
		return { error: `编号越界: ${index}（共 ${rules.length} 条）` };
	return { index, ...rules[index] };
}

export function addRule(
	filePath: string,
	rule: Record<string, unknown>,
): WriteResult {
	const { rules, error } = readFile(filePath);
	if (error) return { success: false, error };
	const validation = validateRule(rule);
	if (!validation.valid)
		return { success: false, error: validation.errors.join("; ") };
	// 去重检测：签名相同则拒绝写入（不落盘、不触发备份创建）
	const dupIdx = findDuplicateBySignature(rules, rule);
	if (dupIdx !== null) {
		return {
			success: false,
			error: `签名重复：已存在同签名规则 [${dupIdx}]，未写入`,
			duplicate: {
				index: dupIdx,
				comment: (rules[dupIdx].comment as string) || "",
				rule: rules[dupIdx],
			},
		};
	}
	rules.push(rule);
	const writeResult = safeWrite(filePath, rules);
	return writeResult.success
		? { success: true, index: rules.length - 1 }
		: writeResult;
}

export function updateRule(
	filePath: string,
	index: number,
	changes: Record<string, unknown>,
): WriteResult {
	if (index < 0) return { success: false, error: `编号越界: ${index}` };
	const { rules, error } = readFile(filePath);
	if (error) return { success: false, error };
	if (index >= rules.length)
		return {
			success: false,
			error: `编号越界: ${index}（共 ${rules.length} 条）`,
		};
	// D2 分层校验：changes 中出现的字段严格校验（非法即拒绝）；
	// 合并后的存量字段问题降级为警告（不阻塞写入），附带修复指引。
	const changesValidation = validateRule(changes, { partial: true });
	if (!changesValidation.valid)
		return {
			success: false,
			error: `changes 非法: ${changesValidation.errors.join("; ")}`,
		};
	const merged = { ...rules[index], ...changes };
	// 组合维度分层（hook-action-validation）：changes 触及 hook/action 时，
	// 合并后的无效组合升级为拒绝（本次改动直接造成，当场拦）；未触及则降级警告（存量债不锁死，防 8-31 连坐）。
	const touchesCombo = "hook" in changes || "action" in changes;
	const comboErrors = validateHookActionCombo(merged);
	if (touchesCombo && comboErrors.length > 0) {
		return {
			success: false,
			error: `changes 将产生无效组合: ${comboErrors.join("; ")}`,
		};
	}
	const mergedValidation = validateRule(merged);
	// mergedValidation 完整模式已含组合错误——剥离后再拼装，避免与 comboErrors 重复
	const comboSet = new Set(comboErrors);
	const otherErrors = mergedValidation.errors.filter((e) => !comboSet.has(e));
	const warnings: string[] = [];
	if (otherErrors.length > 0) {
		warnings.push(
			`存量字段警告（不阻塞写入）: ${otherErrors.join("; ")}`,
			`建议 update(index, changes={...}) 修复对应字段`,
		);
	}
	if (!touchesCombo && comboErrors.length > 0)
		warnings.push(
			`存量 hook×action 组合无效（未触及不阻塞）: ${comboErrors.join("; ")}`,
		);
	const warning = warnings.length > 0 ? warnings.join("。") : undefined;
	rules[index] = merged;
	const writeResult = safeWrite(filePath, rules);
	return writeResult.success ? { ...writeResult, warning } : writeResult;
}

export function deleteRule(filePath: string, index: number): WriteResult {
	if (index < 0) return { success: false, error: `编号越界: ${index}` };
	const { rules, error } = readFile(filePath);
	if (error) return { success: false, error };
	if (index >= rules.length)
		return {
			success: false,
			error: `编号越界: ${index}（共 ${rules.length} 条）`,
		};
	const deleted = rules.splice(index, 1)[0];
	const writeResult = safeWrite(filePath, rules);
	return writeResult.success
		? {
				success: true,
				deleted: { comment: (deleted.comment as string) || "", ...deleted },
			}
		: writeResult;
}
