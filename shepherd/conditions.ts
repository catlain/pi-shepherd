import { hasGitUntracked, isGitDirty } from "./git";

/** 内置条件类型：不依赖正则，直接检查环境状态。
 * 单一来源：合法枚举常量在此，类型、运行时校验（rules-validate）、工具描述文案均从此派生。 */
export const VALID_CONDITION_BUILTINS = [
	"git_dirty", // git 有已跟踪文件的未提交改动（M/A/D/R）
	"git_untracked", // git 有未跟踪文件（??）
	"git_uncommitted", // 旧 check 字段迁移兼容：dirty || untracked
	"has_edits", // 本轮调用过 edit/write
	"not_question_ending", // AI 最后一条消息不以问句结尾（用于抑制“等待回复”场景的 agent_end 提醒）
	"has_read", // 会话内已成功 read 过匹配 condition.pattern（路径正则）的文件
	"always", // 始终匹配
	"command_hit", // 当前命令文本（事件原始入参 command trim 后）本会话已被 block 拦过——查 StateTracker.blockedCommandKeys 含与否；tool_call 供能；无附加参数（常配 negate:true 实现「未被拦过才通过」）
	"timeout_gte", // 当前工具入参 timeout（秒制数值）≥ threshold——数值参数 threshold 挂 Condition（秒制阈值、必填由写入校验保证）；tool_call 供能
] as const;
export type ConditionBuiltin = (typeof VALID_CONDITION_BUILTINS)[number];

/** 内置条件匹配上下文 */
export interface BuiltinContext {
	hasEdits?: boolean;
	gitDirty?: boolean;
	gitUntracked?: boolean;
	lastAssistantText?: string;
	/** 会话内已成功 read 的文件路径集合（has_read 谓词数据源，由 StateTracker 供能） */
	readPaths?: readonly string[];
	/** 会话内已被 block 拦截的命令键集合（command_hit 谓词数据源，由 StateTracker 供能） */
	blockedCommandKeys?: readonly string[];
	/** 当前工具调用入参（tool_call 场景经 extra 透传供入；command_hit / timeout_gte 谓词数据源） */
	toolInput?: Readonly<Record<string, unknown>>;
}

/** toolState 中工厂可提取的字段（避免 tool-hooks 循环 import，用结构子集） */
export interface ToolStateLike {
	hasEdits?: boolean;
	tracker?: {
		getReadPaths?(): readonly string[];
		getBlockedCommandKeys?(): readonly string[];
	};
}

/**
 * BuiltinContext 统一组装工厂（单一来源）：
 * - 从 toolState 提取 hasEdits / readPaths / blockedCommandKeys（所有 hook 场景可用）
 * - extra 承载场景特定字段（agent 系的 git_*、lastAssistantText；tool_call 的 toolInput）
 *
 * 所有 ruleMatches 调用点 SHALL 走本工厂——散装组装会导致字段覆盖漂移
 * （历史实证：has_read 在 agent_end 恒 false、has_edits 在 tool 场景恒 false）。
 */
export function buildBuiltinContext(
	toolState?: ToolStateLike,
	extra?: Partial<BuiltinContext>,
): BuiltinContext {
	return {
		hasEdits: toolState?.hasEdits ?? false,
		readPaths: toolState?.tracker?.getReadPaths?.() ?? [],
		blockedCommandKeys:
			toolState?.tracker?.getBlockedCommandKeys?.() ?? [],
		...extra,
	};
}

/** builtin 条件的逐条件附加上下文（per-condition 参数，如 has_read 的 pattern、timeout_gte 的 threshold） */
export interface BuiltinConditionParams {
	pattern?: string;
	/** timeout_gte 数值参数：秒制阈值（必填，由写入校验保证） */
	threshold?: number;
	_compiled?: RegExp;
}

/**
 * 宽松检测 AI 消息是否包含问句/确认模式（等待用户回复）
 *
 * 策略：全文搜索，只要出现任何问句模式就返回 true（宁可多跳，不误打扰用户）
 * 排除代码块和引用块内的内容，避免误判技术文本中的 ? 运算符等
 */
export function isQuestionEnding(text: string): boolean {
	if (!text) return false;

	// 去除代码块（```...```），避免 ?. 可选链、?: 三元等误判
	const noCodeBlocks = text.replace(/```[\s\S]*?```/g, "");
	// 去除行内代码（`...`）
	const noInlineCode = noCodeBlocks.replace(/`[^`]+`/g, "");
	// 宽松方案：保留所有行（含引用块），不做过滤
	const prose = noInlineCode;

	if (!prose.trim()) return false;

	// 1. 中英文问号出现在行末或句末（后面可能跟空格/换行/标点）
	if (/[？?][\s]*(?:[\n]|$|[。.!,，、；;:：)）\]])/m.test(prose)) return true;
	// 独立问号结尾
	if (/[？?]\s*$/m.test(prose)) return true;

	// 2. 中文疑问语气词结尾（非代码上下文）
	// "呢/吗/吧/嘛/么/啦/呗" 出现在句末
	if (/(?:呢|吗|吧|嘛|么|啦|呗)\s*[？?。.!！,，、；;:\s]*$/m.test(prose)) return true;

	// 3. 选择/确认类句式（全文搜索）
	const confirmPatterns = [
		/要不要/,
		/你觉得/,
		/你想/,
		/确认(?:一下)?/,
		/可以吗/,
		/行不行/,
		/好不好/,
		/是不是/,
		/还是说/,
		/还是先/,
		/先(?:讨论|确认|看看)/,
		/等(?:你|你(?:的)?回复)/,
		/你(?:还)?(?:有|有没有)/,
		/(?:你|您)(?:觉得|想|希望|倾向|偏好)/,
		/请(?:确认|回复|告诉)/,
		/你来(?:决定|选|定)/,
		/直接改还是/,
	];
	for (const p of confirmPatterns) {
		if (p.test(prose)) return true;
	}

	return false;
}

/** 判断单个内置条件是否满足
 * @param cond 逐条件参数（has_read 的 pattern 预编译正则等）；不需要参数的 builtin 可不传 */
export function matchBuiltinCondition(
	builtin: ConditionBuiltin,
	ctx: BuiltinContext,
	cond?: BuiltinConditionParams,
): boolean {
	switch (builtin) {
		case "always":
			return true;
		case "has_edits":
			return !!ctx.hasEdits;
		case "git_dirty":
			return (ctx.gitDirty ?? isGitDirty()) === true;
		case "git_untracked":
			return (ctx.gitUntracked ?? hasGitUntracked()) === true;
		case "git_uncommitted": {
			// 旧 check 字段迁移兼容：git_uncommitted = dirty || untracked
			const dirty = ctx.gitDirty !== undefined ? ctx.gitDirty : isGitDirty();
			const untracked =
				ctx.gitUntracked !== undefined ? ctx.gitUntracked : hasGitUntracked();
			return dirty || untracked;
		}
		case "not_question_ending":
			return !isQuestionEnding(ctx.lastAssistantText ?? "");
		case "has_read": {
			// pattern（预编译于 cond._compiled）匹配任一已读路径 → 通过；无 pattern 或无已读记录 → 不通过
			const re = cond?._compiled;
			if (!re) return false;
			return (ctx.readPaths ?? []).some((p) => re.test(p));
		}
		case "command_hit": {
			// 当前命令文本（trim 后）是否在会话已拦键集合中；toolInput 缺失或无 command 入参（非 bash 工具）→ false
			const command = ctx.toolInput?.command;
			if (typeof command !== "string") return false;
			return (ctx.blockedCommandKeys ?? []).includes(command.trim());
		}
		case "timeout_gte": {
			// 当前工具入参 timeout（秒制数值）≥ threshold；timeout 缺省/非数值（NaN 比较恒 false）→ false；
			// threshold 由写入校验保证存在，防御性兜底取 +∞（缺参不误通过）
			return (
				Number(ctx.toolInput?.timeout) >=
				(cond?.threshold ?? Number.POSITIVE_INFINITY)
			);
		}
	}
}
