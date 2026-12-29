/**
 * Shepherd 规则编辑工具注册
 *
 * 注册 shepherd_rules 工具到 pi，提供规则文件的安全增删改查。
 * 支持 scope 参数区分全局/项目级规则。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { VALID_CONDITION_BUILTINS } from "./conditions";
import { addRule, deleteRule, updateRule } from "./rules-editor";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
	checkCrossScopeDuplicate,
	ensureProjectDir,
	getRulesFilePath,
	type Scope,
} from "./rules-tool-helpers";
import {
	handleListByIndex,
	handleListSummary,
	handleListVerbose,
	scopeLabel,
	textResult,
} from "./rules-tool-list";

export function registerRulesEditorTool(
	pi: ExtensionAPI,
	rulesDir: string,
	cwd?: string,
) {
	const effectiveCwd = cwd || process.cwd();

	pi.registerTool({
		name: "shepherd_rules",
		label: "Shepherd Rules Editor",
		description:
			"安全编辑 shepherd 规则文件。支持 list（列出所有规则）、add（添加规则）、update（部分更新规则）、delete（删除规则）。" +
			`scope='global' 操作全局规则 (${getRulesFilePath("global", rulesDir, effectiveCwd)})；` +
			`scope='project' 操作当前项目规则 (${getRulesFilePath("project", rulesDir, effectiveCwd)})。` +
			"写入前自动校验必填字段和正则合法性，写入后回读验证，失败自动从备份恢复。" +
			"同签名规则（tool+hook+pattern/check+action）自动覆盖而非追加。" +
			"\n\n⚠️ 关闭/禁用规则：action 是规则匹配后的执行动作（block/notify/rewrite/steer），不能用来关闭规则。" +
			"想临时关掉某条提示请用 update(index=N, changes={enabled:false})（保留规则，以后改 enabled:true 恢复）；" +
			"彻底删除用 delete(index=N)。操作前先 list(verbose=true) 找到目标规则 index。",
		promptSnippet: "编辑 shepherd 防护规则",
		parameters: {
			type: "object",
			properties: {
				action: {
					type: "string",
					enum: ["list", "add", "update", "delete"],
					description: "操作类型",
				},
				scope: {
					type: "string",
					enum: ["global", "project"],
					description:
						"操作目标：global=全局规则（默认），project=当前项目规则。list 不传 scope 时返回全局+项目合并列表（标注来源），写操作默认 global。",
				},
				rule: {
					type: "object",
					description:
						`add 时传入的完整规则对象（必须含 comment 和 reason）。可选 llmJudge 字段（{ prompt, model?, invert? }）：正则初筛通过后调 LLM 语义精判（是/否，判断“否”则不触发），仅支持 message_end / before_provider_request hook，适用于高误判正则的降噪；判断失败按正则命中处理（fail-closed）。可选 judgeSource（仅 before_provider_request 生效，缺省 lastUser）：lastUser=判尾部用户消息（“用户是否在要求X”），lastAssistant=判尾部 AI 叙述（“AI 是否宣布了X意图”）。conditions 支持内置谓词 builtin：${VALID_CONDITION_BUILTINS.join("/")}；其中 has_read 需配 pattern（路径正则）：会话内已成功 read 过匹配路径则条件通过，配 negate:true 表达“未读过”（如提醒读技能后静音：命令特征条件 + {builtin:'has_read',pattern:'factor-optimizer',negate:true}）。command_hit / timeout_gte 仅 tool_call hook 供能；command_hit：当前命令文本（trim 后精确相等）在本会话已被 block 拦过则条件通过，常配 negate:true 表达“未被拦过才通过”（如长任务命令拦一次后放行重发：命令特征条件 + {builtin:'command_hit',negate:true}）；timeout_gte：工具入参 timeout ≥ threshold 则条件通过，threshold 必填且须为数值（秒制超时阈值，如 600 表示 10 分钟）。`,
				},
				index: {
					type: "number",
					description:
						"规则编号（0-based，仅在对应 scope 文件内的索引）。list 时传 index 显示该条规则的完整 JSON；update/delete 时指定要操作的规则。",
				},
				verbose: {
					type: "boolean",
					description:
						"list 时传 true 显示每条规则的完整字段（含 reason、conditions、pattern 等），默认 false 只显示摘要。",
				},
				changes: {
					type: "object",
					description: "update 时要修改的字段（只传需要改的）",
				},
			},
			required: ["action"],
		},
		// 注：SDK 的 registerTool 用 TypeBox Static<TParams> 推断 params 类型，
		// 但 shepherd 用手写 JSON schema，泛型退化为无意义类型（TS2322）。
		// 此处 execute params 用宽松类型（SDK 设计层面的逃生舱），
		// 内部用类型断言取精确值，any 不扩散到业务逻辑。
		async execute(
			_toolCallId: string,
			rawParams: Record<string, unknown>,
			_signal?: AbortSignal,
			_onUpdate?: unknown,
			_ctx?: unknown,
		) {
			const params = rawParams as {
				action: "list" | "add" | "update" | "delete";
				scope?: Scope;
				rule?: Record<string, unknown>;
				index?: number;
				verbose?: boolean;
				changes?: Record<string, unknown>;
			};
			const scope = params.scope;

			switch (params.action) {
				case "list": {
					// index 指定 → 显示单条完整 JSON
					if (params.index !== undefined) {
						return handleListByIndex(
							scope,
							params.index,
							rulesDir,
							effectiveCwd,
						);
					}
					// verbose=true → 显示所有规则的完整信息
					if (params.verbose === true) {
						return handleListVerbose(scope, rulesDir, effectiveCwd);
					}
					// 默认摘要模式
					return handleListSummary(scope, rulesDir, effectiveCwd);
				}
				case "add": {
					if (!params.rule) return textResult("❌ add 需要 rule 参数");
					const targetScope = scope || "global";
					const filePath = getRulesFilePath(
						targetScope,
						rulesDir,
						effectiveCwd,
					);
					if (targetScope === "project") ensureProjectDir(effectiveCwd);
					const result = addRule(filePath, params.rule);
					if (!result.success) {
						if (result.duplicate) {
							const d = result.duplicate;
							return textResult(
								`🚫 拒绝写入：已存在同签名规则 [${targetScope}:${d.index}]${d.comment ? `「${d.comment}」` : ""}\n已有规则完整内容：\n${JSON.stringify(d.rule, null, 2)}\n出路二选一：\n① 确认重复 → 放弃本次添加；\n② 确需并存 → 调整新规则 conditions 使签名不同后重新添加，或修订既有规则：shepherd_rules action=update index=${d.index} changes={...}（changes.conditions 须携带完整新数组整体替换，update 不能局部改单参数）`,
							);
						}
						return textResult(`❌ ${result.error}`);
					}
					const warning = checkCrossScopeDuplicate(
						targetScope,
						rulesDir,
						effectiveCwd,
						params.rule,
					);
					const warningMsg = warning ? `\n${warning}` : "";
					return textResult(
						`✅ ${scopeLabel(targetScope)}规则已添加 [${targetScope}:${result.index}]${warningMsg}`,
					);
				}
				case "update": {
					if (params.index === undefined)
						return textResult("❌ update 需要 index 参数");
					if (!params.changes) return textResult("❌ update 需要 changes 参数");
					const targetScope = scope || "global";
					const filePath = getRulesFilePath(
						targetScope,
						rulesDir,
						effectiveCwd,
					);
					const result = updateRule(filePath, params.index, params.changes);
					return result.success
						? textResult(
								`✅ ${scopeLabel(targetScope)}规则 [${targetScope}:${params.index}] 已更新`,
							)
						: textResult(`❌ ${result.error}`);
				}
				case "delete": {
					if (params.index === undefined)
						return textResult("❌ delete 需要 index 参数");
					const targetScope = scope || "global";
					const filePath = getRulesFilePath(
						targetScope,
						rulesDir,
						effectiveCwd,
					);
					const result = deleteRule(filePath, params.index);
					return result.success
						? textResult(
								`✅ ${scopeLabel(targetScope)}规则已删除: ${(result.deleted as any)?.comment || ""}`,
							)
						: textResult(`❌ ${result.error}`);
				}
				default:
					return textResult(`❌ 未知操作: ${(params as any).action}`);
			}
		},
	} as ToolDefinition<any, any, any>);
}
