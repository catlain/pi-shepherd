/**
 * settings.json block 规则测试
 *
 * 以硬编码副本锁定 rules.json 中 [settings] tool_call block 规则（不读盘上数据）：
 * - edit/write settings.json → block；read → 不拦截；其他文件 → 不拦截
 * - bash 写入 → block（段锚定语义，2026-12 收窄，见 change shepherd-settings-bash-guard-narrowing）：
 *   白名单词须与 settings.json 同段且位于段首（命令位）才放行——git/grep/find/ls/cat/head/tail/diff/
 *   test/wc/rg、sed -n（段内无 -i 与重定向）、python3 含 json.load；跨段白名单词与路径片段（/git/）不豁免
 * 副本说明：bash 规则 pattern/flags/reason 与盘上逐字一致；edit/write 盘上已合并为一条
 * tool:"edit|write" 规则，此处分写两条（等价形态，isBlocked 按 tool 精确过滤）。
 */

import { describe, expect, it } from "vitest";
import type { ToolEvent } from "../shepherd/tool-event-types";
import type { Rule } from "../shepherd/rules";
import { compileRules, getMatchTargets, ruleMatches } from "../shepherd/rules";

// ====== 规则副本（bash 版为 2026-12 收窄定稿，与 rules.json 盘上规则逐字一致） ======

const settingsBlockRules: Rule[] = [
	{
		hook: "tool_call",
		tool: "edit",
		action: "block",
		comment: "[settings] 禁止 edit 直接修改 settings.json",
		reason: "直接编辑 settings.json 曾导致配置丢失。必须使用 patchSettingsSectionWithBackup 或 settings_rollback。",
		conditions: [{ field: "path", pattern: "settings\\.json$|settings\\.json\\.bak" }],
	} as Rule,
	{
		hook: "tool_call",
		tool: "write",
		action: "block",
		comment: "[settings] 禁止 write 直接修改 settings.json",
		reason: "直接编辑 settings.json 曾导致配置丢失。必须使用 patchSettingsSectionWithBackup 或 settings_rollback。",
		conditions: [{ field: "path", pattern: "settings\\.json$|settings\\.json\\.bak" }],
	} as Rule,
	{
		hook: "tool_call",
		tool: "bash",
		action: "block",
		comment: "[settings] 禁止 bash 直接修改 settings.json — 必须用 patchSettingsSectionWithBackup 或 settings_rollback",
		reason: "禁止通过 bash 直接写入 settings.json（重定向/sed -i/tee/cp/mv 等）。白名单词须与 settings.json 同段且位于段首（命令位）才放行：git、grep、find、ls、cat、head、tail、diff、test、wc、rg、sed -n（段内无 -i 与重定向）、python3 含 json.load；跨段白名单词与路径片段（如 /git/）不豁免（2026-12 实测 3 条 cp 备份恢复链借后段白名单词绕过）。必须使用 settings_patch 工具（自动备份+文件锁+校验），或 settings_rollback 回滚。",
		conditions: [
			{
				field: "command",
				pattern:
					"^(?:(?:[^\"'|;&\\n]|\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*'|[|;&])*?)(?:^|[|;&])(?!\\s*(?:(?:git|grep|find|ls|cat|head|tail|diff|test|wc|rg)\\b|sed\\s+-n\\b(?![^|;&\\n]*(?:\\s-i\\b|>))|python3[^|;&\\n]*json\\.load))(?:(?:[^\"'|;&\\n]|\"(?:[^\"\\\\\\n]|\\\\.)*\"|'(?:[^'\\\\\\n]|\\\\.)*')*)settings\\.json",
				flags: "m",
			},
		],
	} as Rule,
];

compileRules(settingsBlockRules);

// ====== 辅助函数 ======

function isBlocked(toolName: string, input: Record<string, unknown>): boolean {
	const event = { toolName, input } as ToolEvent;
	const targets = getMatchTargets(toolName, event, "tool_call");
	if (Object.keys(targets).length === 0) return false;
	return settingsBlockRules.some((rule) => {
		if (rule.tool !== toolName) return false;
		return ruleMatches(rule, toolName, targets);
	});
}

// ====== 用例数据表：[描述, 工具, 输入] ======

type Case = [string, string, Record<string, unknown>];

const shouldBlock: Case[] = [
	["edit settings.json（绝对路径）", "edit", { path: "/home/lain/.pi/agent/settings.json", edits: [] }],
	["edit settings.json（相对路径）", "edit", { path: "settings.json", edits: [] }],
	["edit settings.json.bak", "edit", { path: "/home/lain/.pi/agent/settings.json.bak", edits: [] }],
	["edit 子目录中的 settings.json", "edit", { path: "/home/lain/.pi/agent/git/github.com/catlain/pi-shepherd/settings.json", edits: [] }],
	["write settings.json（绝对路径）", "write", { path: "/home/lain/.pi/agent/settings.json", content: "{}" }],
	["write settings.json（相对路径）", "write", { path: "settings.json", content: "{}" }],
	["write settings.json.bak", "write", { path: "settings.json.bak", content: "{}" }],
	["bash echo 重定向写入", "bash", { command: "echo '{}' > settings.json" }],
	["bash echo 追加写入", "bash", { command: "echo 'foo' >> settings.json" }],
	["bash cp 覆盖", "bash", { command: "cp backup.json settings.json" }],
	["bash mv 覆盖", "bash", { command: "mv temp.json settings.json" }],
	["bash sed -i 修改", "bash", { command: "sed -i 's/foo/bar/' settings.json" }],
	// 段锚定：跨段白名单词不豁免（2026-12 收窄）
	["bash cd && cp 备份覆盖（混合命令）", "bash", { command: "cd x && cp bak settings.json" }],
	["bash sed -n 重定向自写（特例段内禁 >）", "bash", { command: "sed -n '1p' settings.json > settings.json" }],
	["edit my-settings.json（后缀仍匹配）", "edit", { path: "my-settings.json", edits: [] }],
];

const shouldNotBlock: Case[] = [
	["edit 其他 .json 文件", "edit", { path: "/home/lain/.pi/agent/git/github.com/catlain/pi-shepherd/rules.json", edits: [] }],
	["edit .ts 文件", "edit", { path: "src/index.ts", edits: [] }],
	["edit settings.ts（不是 .json）", "edit", { path: "settings.ts", edits: [] }],
	["write 其他文件", "write", { path: "output.txt", content: "hello" }],
	["bash git restore", "bash", { command: "git restore settings.json" }],
	["bash git checkout", "bash", { command: "git checkout settings.json" }],
	["bash git diff", "bash", { command: "git diff settings.json" }],
	["bash git add", "bash", { command: "git add settings.json" }],
	["bash git status 含 settings.json", "bash", { command: "git status settings.json" }],
	["bash cat 读取（只读）", "bash", { command: "cat /home/lain/.pi/agent/settings.json" }],
	["bash grep 搜索（只读）", "bash", { command: "grep 'mcp' settings.json" }],
	["bash diff 比较（只读）", "bash", { command: "diff settings.json settings.json.bak" }],
	// 段锚定：段首白名单精确放行 + 引号内分隔符不作段锚（2026-12 收窄）
	["bash wc -l 统计（段首白名单放行）", "bash", { command: "wc -l settings.json" }],
	["bash rg 搜索（段首白名单放行）", "bash", { command: "rg 'mcp' settings.json" }],
	['bash rg 引号内竖线（不作段锚）', "bash", { command: 'rg "a|b" settings.json' }],
	['bash grep -c 引号内分号（不作段锚）', "bash", { command: 'grep -c "a;b" settings.json' }],
	// python3 分支现状基线（**锁定现状、非设计意图**）：引号原子化后 settings.json 在引号内不裸出现 → 放行。
	// 这是 design Risks 登记的存量「白名单词 + 引号内目标」洞（与现行规则行为一致，本案不扩大不缩小）；
	// 二期治理 pattern 时这两条应转为 block——届时此处的红是预期信号，不是回归。
	["bash python3 纯写（存量放行洞：目标在引号内）", "bash", { command: "python3 -c \"import json; json.dump({}, open('settings.json', 'w'))\"" }],
	["bash python3 读写混合（存量放行洞：目标在引号内）", "bash", { command: "python3 -c \"import json; d = json.load(open('settings.json')); json.dump(d, open('settings.json', 'w'))\"" }],
	["bash sed -n 纯读（特例段首命中、段内无 -i 与重定向）", "bash", { command: "sed -n '1,20p' settings.json" }],
	["bash 不含 settings.json 的命令", "bash", { command: "npm test" }],
];

// ====== 测试 ======

describe("settings.json block 规则", () => {
	it.each(shouldBlock)("%s → block", (_desc, tool, input) => {
		expect(isBlocked(tool, input)).toBe(true);
	});

	it.each(shouldNotBlock)("%s → 放行", (_desc, tool, input) => {
		expect(isBlocked(tool, input)).toBe(false);
	});

	it("read settings.json 无对应 block 规则", () => {
		expect(settingsBlockRules.filter((r) => r.tool === "read")).toHaveLength(0);
	});
});
