import { default as Schema } from "@deepseek-ai/schemastery";
import { guardRoute, readJsonBody, sendJson } from "../../shared/host/http.ts";
import type { DshKitHost } from "../../shared/host/kit.ts";
import type { DshHostContext } from "../../shared/host/plugin.ts";
import { apply as applyHistory } from "./index.ts";
import { observeTurn, predict, type PredictionModel, type Turn } from "./prediction.ts";
import { PREDICT_PATH, PredictionRequestSchema } from "./wire.ts";

export { inject, name } from "./index.ts";

export const Config = Schema.object({
  predict: Schema.boolean()
    .default(false)
    .description("Use the session model for one extra call to suggest a follow-up prompt.")
    .volatile(),
});

type PredictionHost = Pick<
  DshHostContext,
  "connection" | "webServer" | "sessions" | "on" | "effect"
> & {
  get(name: "llm"): PredictionModel | undefined;
};

/** 只接收实时事件。会话对象释放后，对应的候选也随之释放。 */
export function registerPrediction(ctx: PredictionHost, enabled: () => boolean): void {
  const turns = new WeakMap<object, Turn>();
  const active = new WeakMap<object, AbortController>();
  const lifetime = new AbortController();
  ctx.on("session/event", (session, event) => {
    if (event.type === "turn/start" || !enabled()) {
      active.get(session)?.abort();
      turns.delete(session);
      return;
    }
    if (session.header?.origin === "subagent" || (session.header?.delegationDepth ?? 0) > 0) return;
    const turn = observeTurn(turns.get(session), event);
    if (turn) turns.set(session, turn);
    else turns.delete(session);
  });

  const handler = guardRoute(ctx.connection, "POST", async (req, res) => {
    const body = await readJsonBody(req, PredictionRequestSchema);
    if (!body.ok) return sendJson(res, body.status, { message: body.message });
    const { session: id, lastPromptAt } = body.value;
    const session = ctx.sessions.get(id);
    const turn = session && turns.get(session);
    if (
      !enabled() ||
      !session ||
      !turn?.complete ||
      !turn.reply ||
      (lastPromptAt !== null && turn.time !== lastPromptAt)
    ) {
      return sendJson(res, 200, { prompt: null });
    }
    // 多个窗口可能同时看到同一轮结束。先取走这轮，再等待模型，避免重复计费。
    turns.delete(session);
    const llm = ctx.get("llm");
    if (!llm) return sendJson(res, 503, { message: "DSH model service unavailable" });
    const controller = new AbortController();
    active.set(session, controller);
    res.once("close", () => {
      if (!res.writableFinished) controller.abort();
    });
    const timeout = AbortSignal.timeout(12_000);
    const signal = AbortSignal.any([controller.signal, lifetime.signal, timeout]);
    try {
      const prompt = await predict(llm, turn.user, turn.reply, signal);
      if (!res.destroyed)
        sendJson(res, 200, { prompt: !signal.aborted && enabled() ? prompt : null });
    } catch (error) {
      if (res.destroyed) return;
      if (timeout.aborted) return sendJson(res, 504, { message: "prediction timed out" });
      if (signal.aborted) return sendJson(res, 200, { prompt: null });
      const reason = error instanceof Error ? error.name : "unknown error";
      sendJson(res, 502, { message: `prediction failed (${reason})` });
    } finally {
      if (active.get(session) === controller) active.delete(session);
    }
  });
  ctx.effect(() => {
    const unregister = ctx.webServer.register({ kind: "exact", path: PREDICT_PATH, handler });
    return () => {
      lifetime.abort();
      unregister();
    };
  }, `dsh-autosuggest: POST ${PREDICT_PATH}`);
}

/** 历史补全可独立运行，只有启用预测时才读取当前会话的模型。 */
export function apply(
  ctx: DshHostContext & DshKitHost & PredictionHost,
  config: ReturnType<typeof Config>,
): void {
  applyHistory(ctx);
  registerPrediction(ctx, () => config.predict.get());
}
