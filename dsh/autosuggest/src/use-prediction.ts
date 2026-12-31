import { useLayoutEffect, useRef } from "react";
import * as v from "valibot";
import { createValueStore, useValue, type ValueStore } from "../../enhance/src/store.ts";
import type { InputActionsView, OverlayProps } from "../../shared/client/dsh.ts";
import { requestJson } from "../../shared/client/fetch.ts";
import { PREDICT_PATH, PredictionResultSchema } from "./wire.ts";

// DSH 给同一个输入框的浮层与上方栏传入同一份 inputActions。不同会话各自持有建议。
const offers = new WeakMap<InputActionsView, ValueStore<string | undefined>>();

export function predictionFor(actions: InputActionsView): ValueStore<string | undefined> {
  let offer = offers.get(actions);
  if (!offer) {
    offer = createValueStore<string | undefined>(undefined);
    offers.set(actions, offer);
  }
  return offer;
}

/** 只在当前会话从运行变成空闲时请求一次。打开旧会话、清空草稿都不会触发。 */
export function usePrediction(
  {
    sessionId,
    inputActions,
    useSession,
    useInput,
  }: Pick<OverlayProps<string>, "sessionId" | "inputActions" | "useSession" | "useInput">,
  lastPromptAt: number | null,
  ready: boolean,
): readonly [string | undefined, () => void] {
  // oxlint-disable-next-line react/hooks -- DSH 通过槽位传入稳定的选择器。
  const running = useSession((session) => session.running);
  // oxlint-disable-next-line react/hooks -- 同上。
  const blocked = useSession(
    (session) =>
      !!session.subagent ||
      !!session.removed ||
      !!session.pendingSubmissions?.length ||
      (session.openState !== undefined && session.openState !== "open"),
  );
  // oxlint-disable-next-line react/hooks -- 同上。
  const occupied = useInput((input) => !!input.queue?.length || !!input.attachmentIds?.length);
  const available = ready && !running && !blocked && !occupied;
  const previous = useRef({ sessionId, running });
  const offer = predictionFor(inputActions);
  const text = useValue(offer);

  useLayoutEffect(() => {
    const ended = previous.current.sessionId === sessionId && previous.current.running && !running;
    previous.current = { sessionId, running };
    if (!ended || !available || document.hidden) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    // 留出短暂间隔，让连续输入和队列里的下一条消息先接管输入框。
    const timer = window.setTimeout(() => {
      requestJson(PREDICT_PATH.slice(1), {
        method: "POST",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session: sessionId, lastPromptAt }),
      })
        .then((result) => {
          const { prompt } = v.parse(PredictionResultSchema, result);
          if (!signal.aborted && prompt) offer.set(prompt);
        })
        .catch((error: unknown) => {
          if (!signal.aborted) console.error("[dsh-autosuggest] prediction failed:", error);
        });
    }, 250);
    const cancel = (): void => {
      window.clearTimeout(timer);
      controller.abort();
      offer.set(undefined);
    };
    const hide = (): void => {
      if (document.hidden) cancel();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      cancel();
      document.removeEventListener("visibilitychange", hide);
    };
  }, [available, lastPromptAt, offer, running, sessionId]);
  return [available ? text : undefined, () => offer.set(undefined)];
}
