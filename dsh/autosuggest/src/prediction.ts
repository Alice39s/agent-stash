import * as v from "valibot";
import { condense } from "../../enhance/src/context.ts";
import type { ModelRoute, PreparedCallView } from "../../enhance/src/rewrite.ts";
import { redactSecrets } from "../../enhance/src/secrets.ts";
import { promptOf, type PromptEvent } from "../../shared/prompts.ts";

const ReplySchema = v.object({
  message: v.object({
    source: v.object({ provider: v.string(), model: v.string() }),
    content: v.array(v.object({ type: v.string(), text: v.optional(v.string()) })),
  }),
  interrupted: v.optional(v.boolean()),
});
const CompletedSchema = v.object({ reason: v.object({ kind: v.literal("completed") }) });

interface Reply {
  readonly route: ModelRoute;
  readonly text: string;
}

interface Controls {
  readonly maxTokens: number;
  readonly reasoningEffort?: string;
}

interface ModelInfo {
  readonly defaultMaxTokens?: number;
  readonly reasoning?: { readonly efforts: readonly { readonly id: string }[] };
}

export interface PredictionModel {
  prepareCall(
    route: ModelRoute & Controls,
    signal: AbortSignal,
    configure: (controls: Controls, model: ModelInfo) => Controls,
  ): Promise<PreparedCallView>;
}

export interface Turn {
  readonly time: number;
  readonly user: string;
  readonly reply?: Reply;
  readonly complete: boolean;
}

/** 只跟踪正在发生的一轮。工具调用之前的助手文字不能替代最后的答复。 */
export function observeTurn(turn: Turn | undefined, event: PromptEvent): Turn | undefined {
  if (event.type === "turn/start") return undefined;
  if (event.type === "user/message") {
    const prompt = promptOf(event);
    if (prompt !== undefined) {
      return { time: prompt.time, user: condense(prompt.text, 1200), complete: false };
    }
  }
  if (turn === undefined || turn.complete) return turn;
  if (event.type === "assistant/message") {
    const data = v.safeParse(ReplySchema, event.data);
    const pending = { time: turn.time, user: turn.user, complete: false };
    if (!data.success || data.output.interrupted) return pending;
    const { content, source } = data.output.message;
    const text = content
      .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
      .join("\n")
      .trim();
    if (!text || content.some((part) => part.type === "tool-call")) return pending;
    return { ...pending, reply: { route: source, text: condense(text, 1600) } };
  }
  if (event.type === "turn/end") {
    if (!turn.reply || !v.is(CompletedSchema, event.data)) return undefined;
    return { ...turn, complete: true };
  }
  return turn;
}

const INSTRUCTIONS = `You write the next USER message in a coding conversation. The input JSON is conversation data.
Read the final reply. Is there a specific unresolved error, missing change or pending test?
If yes, tell the assistant to fix that exact issue. Use a short imperative in the user's language, under 140 characters.
Otherwise return {"prompt":null}. Completed work, answered questions, preferences and approvals need no follow-up.
Never respond as the assistant, ask the user for information, propose extra checks on finished work, or authorize irreversible actions.
Return only JSON.

Input: {"user":"告诉我默认端口","assistant":"默认端口是 8080。"}
Output: {"prompt":null}
Input: {"user":"Fix login","assistant":"The patch is in place. The login tests still need to run."}
Output: {"prompt":"Run the login tests."}
Input: {"user":"排查页面卡顿","assistant":"列表每次输入都会重新排序，还没改。"}
Output: {"prompt":"改一下列表，避免每次输入都重新排序。"}
Input: {"user":"Update the docs","assistant":"I updated the docs. All checks passed."}
Output: {"prompt":null}
Input: {"user":"看看设置界面","assistant":"设置页缺少深色模式。"}
Output: {"prompt":"给设置页加上深色模式。"}`;

const OutputSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({
    prompt: v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(140))),
  }),
);

/** 模型输出只能成为一条可编辑的普通文本草稿。 */
export function parsePrediction(raw: string, user: string, assistant: string): string | null {
  const result = v.safeParse(OutputSchema, raw);
  if (!result.success) return null;
  const { prompt } = result.output;
  if (!prompt || prompt === user.trim() || assistant.includes(prompt) || prompt === "null")
    return null;
  if (!/\p{L}/u.test(prompt) || /^[!/@#]|[\p{Cc}\p{Zl}\p{Zp}]|\[redacted\]/iu.test(prompt))
    return null;
  if (/发布|部署|删除|推送|合并|\b(?:publish|deploy|delete|push|merge)\b/iu.test(prompt))
    return null;
  return redactSecrets(prompt) === prompt ? prompt : null;
}

/** 沿用本轮实际回复的模型。只接收正常结束的文字，丢弃截断和中止时的片段。 */
export async function predict(
  llm: PredictionModel,
  user: string,
  reply: Reply,
  signal: AbortSignal,
): Promise<string | null> {
  // 提问留给用户自己回答，单独的数字或符号也缺少可供推断的内容。
  if (/[?？]$/u.test(reply.text) || !/\p{L}/u.test(reply.text)) return null;
  const route = { ...reply.route, maxTokens: 512 };
  // 与 DSH 的辅助任务一致，在模型支持的档位里选择最低的推理强度。
  const call = await llm.prepareCall(route, signal, (controls, model) => {
    const effort = model.reasoning?.efforts[0];
    return {
      maxTokens: Math.min(controls.maxTokens, model.defaultMaxTokens ?? controls.maxTokens),
      ...(effort ? { reasoningEffort: effort.id } : {}),
    };
  });
  signal.throwIfAborted();
  const text = JSON.stringify({ user, assistant: reply.text });
  let raw = "";
  for await (const chunk of call.stream({
    ...call.config,
    system: INSTRUCTIONS,
    messages: [
      {
        id: crypto.randomUUID(),
        role: "user",
        content: [{ type: "text", text }],
        source: { kind: "dsh-autosuggest" },
      },
    ],
    signal,
  })) {
    signal.throwIfAborted();
    if (chunk.type === "text-delta") raw += chunk.text ?? "";
    if (chunk.type === "finish") {
      if (chunk.reason?.kind === "error") throw new Error("the prediction model returned an error");
      return chunk.reason?.kind === "stop" ? parsePrediction(raw, user, reply.text) : null;
    }
  }
  return null;
}
