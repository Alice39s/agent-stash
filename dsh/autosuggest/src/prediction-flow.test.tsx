// @vitest-environment happy-dom
import { createServer, type Server } from "node:http";
import type { Window as TestWindow } from "happy-dom";
import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSettings } from "../../kit/src/harness.tsx";
import { mountOverlay, type ComposerHarness } from "../../shared/client/harness.tsx";
import { sendJson, type DshWebRoute } from "../../shared/host/http.ts";
import type { DshHostContext } from "../../shared/host/plugin.ts";
import { apply } from "./client.tsx";
import { registerPrediction } from "./host.ts";
import { PREDICT_PATH } from "./wire.ts";

declare const happyDOM: TestWindow["happyDOM"];
const suggestion = "Add a regression test for empty paths.";
const panel = (h: ComposerHarness) =>
  h.dock.querySelector<HTMLButtonElement>('[aria-keyshortcuts="Tab ArrowRight"]');
const dispose: (() => void)[] = [];
let server: Server;
afterEach(() => {
  for (const clean of dispose.splice(0).toReversed()) clean();
  server.close();
});

/** 让浏览器组件通过 HTTP 访问插件的真实路由。流数据覆盖正常结束、延迟及截断三种情况。 */
async function setup(
  options: { enabled?: boolean; writable?: boolean; finish?: string; hold?: Promise<void> } = {},
) {
  const settings = createSettings({ predict: options.enabled ?? true }, options.writable);
  const live = { id: "s1", seq: 4 };
  let listener: Parameters<DshHostContext["on"]>[1] | undefined;
  let route: DshWebRoute | undefined;
  const calls: {
    provider: string;
    model: string;
    input: string;
    signal: AbortSignal;
    effort: string | undefined;
    maxTokens: number;
  }[] = [];
  const requests: string[] = [];
  registerPrediction(
    {
      connection: {},
      webServer: {
        register(value) {
          route = value;
          return () => {
            route = undefined;
          };
        },
      },
      sessions: { get: (id) => (id === live.id ? live : undefined) },
      on(_name, notify) {
        listener = notify;
      },
      effect(execute) {
        dispose.push(execute());
      },
      get: () => ({
        prepareCall: async (modelRoute, _signal, configure) => {
          const controls = configure(
            { maxTokens: modelRoute.maxTokens },
            {
              defaultMaxTokens: 256,
              reasoning: { efforts: [{ id: "minimal" }, { id: "high" }] },
            },
          );
          return {
            config: { ...modelRoute, ...controls },
            async *stream({ provider, model, messages, signal, reasoningEffort }) {
              calls.push({
                provider,
                model,
                input: messages[0]?.content[0]?.text ?? "",
                signal,
                effort: reasoningEffort,
                maxTokens: controls.maxTokens,
              });
              await options.hold;
              yield { type: "text-delta", text: '{"prompt":' };
              yield { type: "text-delta", text: JSON.stringify(suggestion) + "}" };
              yield { type: "finish", reason: { kind: options.finish ?? "stop" } };
            },
          };
        },
      }),
    },
    () => {
      const { value } = settings.form.getSnapshot();
      return (
        typeof value === "object" && value !== null && "predict" in value && value.predict === true
      );
    },
  );
  let histories = 0;
  server = createServer((req, res) => {
    if (route && req.url === route.path) {
      requests.push(req.url);
      void route.handler(req, res);
    } else if (req.url === "/dsh-autosuggest/prompts") {
      res.once("finish", () => {
        histories += 1;
      });
      sendJson(res, 200, { items: [{ text: "Check the parser", time: 100, sessionId: "s1" }] });
    } else sendJson(res, 404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a TCP listener");
  const base = `http://127.0.0.1:${String(address.port)}`;
  happyDOM.setURL(base + "/");
  const h = await mountOverlay(apply, 100, undefined, settings);
  dispose.push(() => h.unmount());
  await settle(() => histories === 1);
  const emit = (reason = "completed", reply = "Empty paths are untested."): void => {
    if (!listener) throw new Error("missing session event listener");
    const content = [{ type: "text", text: "Check the parser" }];
    const source = { model: "chat", provider: "local" };
    listener(live, { type: "turn/start", seq: 0, time: 90, data: {} });
    listener(live, {
      type: "user/message",
      seq: 1,
      time: 100,
      data: { source: { kind: "user" }, content },
    });
    listener(live, {
      type: "assistant/message",
      seq: 2,
      time: 110,
      data: {
        message: { content: [{ type: "text", text: reply }], source },
      },
    });
    listener(live, { type: "turn/end", seq: 3, time: 120, data: { reason: { kind: reason } } });
  };
  const finish = async (): Promise<void> => {
    await h.session({ running: true });
    emit();
    await h.session({ running: false });
  };
  const request = (lastPromptAt = 100) =>
    fetch(base + PREDICT_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session: "s1", lastPromptAt }),
    });
  return { h, settings, finish, emit, request, calls, requests, historyCount: () => histories };
}

async function settle(done: () => boolean): Promise<void> {
  await vi.waitUntil(
    async () => {
      await act(async () => new Promise<void>((resolve) => window.setTimeout(resolve, 20)));
      return done();
    },
    { timeout: 2000, interval: 5 },
  );
}

describe("next prompt in the composer", () => {
  test("offers one draft after a live turn and leaves Enter and modified keys alone", async () => {
    const { h, calls, requests, finish } = await setup();
    expect(requests).toEqual([]);
    await finish();
    await settle(() => panel(h) !== null);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      provider: "local",
      model: "chat",
      effort: "minimal",
      maxTokens: 256,
      input: JSON.stringify({ user: "Check the parser", assistant: "Empty paths are untested." }),
    });
    expect(panel(h)?.title).toBe(suggestion);
    expect(h.overlay().querySelector('[data-state="open"]')).toBeNull();
    expect(h.written).toEqual([]);
    expect(await h.press("Enter")).toBe(false);
    expect(await h.press("Tab", { shiftKey: true })).toBe(false);
    expect(await h.press("Tab", { isComposing: true })).toBe(false);
    expect(await h.press("Tab")).toBe(true);
    expect(h.written).toEqual([suggestion]);
    expect(panel(h)).toBeNull();
  });

  test("deduplicates concurrent windows and ignores old prompts and failed turns", async () => {
    const { calls, emit, request } = await setup();
    emit("failed");
    expect(await (await request()).json()).toEqual({ prompt: null });
    emit();
    expect(await (await request(90)).json()).toEqual({ prompt: null });
    const results = await Promise.all(
      [request(), request()].map(async (response) => (await response).json()),
    );
    expect(results).toEqual(expect.arrayContaining([{ prompt: suggestion }, { prompt: null }]));
    expect(calls).toHaveLength(1);
  });

  test.each(["Which format do you prefer?", "是否需要现在发布？", "48."])(
    "skips questions and bare numbers like %s without spending a model call",
    async (reply) => {
      const { calls, emit, request } = await setup();
      emit("completed", reply);
      expect(await (await request()).json()).toEqual({ prompt: null });
      expect(calls).toHaveLength(0);
    },
  );

  test("only offers complete output", async () => {
    const { calls, emit, request } = await setup({ finish: "max-tokens" });
    emit();
    expect(await (await request()).json()).toEqual({ prompt: null });
    expect(calls).toHaveLength(1);
  });

  test("a new turn stops the previous model stream and keeps its own result", async () => {
    const hold = Promise.withResolvers<void>();
    const { calls, emit, request } = await setup({ hold: hold.promise });
    emit();
    const first = request();
    try {
      await settle(() => calls.length === 1);
      emit();
      expect(calls[0]?.signal.aborted).toBe(true);
    } finally {
      hold.resolve();
    }
    expect(await (await first).json()).toEqual({ prompt: null });
    expect(await (await request()).json()).toEqual({ prompt: suggestion });
    expect(calls).toHaveLength(2);
  });

  test("typing during the short delay skips the request even after clearing the draft", async () => {
    const { h, requests, finish } = await setup();
    await finish();
    await h.type("my own prompt");
    await h.write("");
    await act(async () => new Promise<void>((resolve) => window.setTimeout(resolve, 350)));
    expect(requests).toEqual([]);
    expect(await h.press("Tab")).toBe(false);
  });

  test("the close button and IME clear the offer before ArrowRight can accept it", async () => {
    const { h, finish } = await setup();
    await finish();
    await settle(() => !!panel(h));
    await act(async () =>
      h.dock.querySelector<HTMLButtonElement>('[aria-keyshortcuts="Escape"]')?.click(),
    );
    expect(panel(h)).toBeNull();
    expect(await h.press("ArrowRight")).toBe(false);
    await finish();
    await settle(() => !!panel(h));
    await act(async () => {
      h.editable.dispatchEvent(new Event("compositionstart"));
    });
    expect(panel(h)).toBeNull();
    await act(async () => {
      h.editable.dispatchEvent(new Event("compositionend"));
    });
    expect(await h.press("ArrowRight")).toBe(false);
    await finish();
    await settle(() => !!panel(h));
    expect(await h.press("ArrowRight")).toBe(true);
    expect(h.written).toEqual([suggestion]);
  });

  test("Escape dismisses one turn and clicking a later suggestion only fills the draft", async () => {
    const { h, finish } = await setup();
    await finish();
    await settle(() => !!panel(h));
    expect(await h.press("Escape")).toBe(true);
    expect(await h.press("Tab")).toBe(false);
    expect(h.written).toEqual([]);
    await finish();
    await settle(() => !!panel(h));
    await act(async () => {
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      panel(h)?.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      panel(h)?.click();
    });
    expect(h.written).toEqual([suggestion]);
  });

  test("switches straight to prefix completion and never restores an old prediction", async () => {
    const { h, finish, historyCount } = await setup();
    await finish();
    await settle(() => !!panel(h));
    await h.type("Check");
    expect(panel(h)).toBeNull();
    expect(h.overlay().querySelector('[data-state="open"]')?.textContent).toContain(
      "Check the parser",
    );
    await h.write("");
    expect(panel(h)).toBeNull();
    await finish();
    await settle(() => !!panel(h));
    await h.session({ running: false }, "s2");
    await settle(() => historyCount() === 2);
    expect(panel(h)).toBeNull();
    expect(await h.press("Tab")).toBe(false);
  });

  test("cancels an in-flight prediction when typing starts", async () => {
    const hold = Promise.withResolvers<void>();
    const { h, calls, finish } = await setup({ hold: hold.promise });
    try {
      await finish();
      await settle(() => calls.length === 1);
      await h.type("my draft");
      await settle(() => calls[0]?.signal.aborted === true);
    } finally {
      hold.resolve();
    }
    expect(h.draft()).toBe("my draft");
    expect(panel(h)).toBeNull();
    expect(await h.press("Tab")).toBe(false);
  });

  test.each([
    { queue: [{ text: "queued" }] },
    { attachmentIds: ["report.pdf"] },
    { occurrences: [{}] },
    { phase: "sending" as const },
  ])("skips a busy composer and does not retry when it clears %#", async (input) => {
    const { h, requests, emit } = await setup();
    await h.session({ running: true });
    emit();
    await h.session({ running: false }, "s1", input);
    await act(async () => new Promise<void>((resolve) => window.setTimeout(resolve, 350)));
    await h.session({ running: false });
    await act(async () => new Promise<void>((resolve) => window.setTimeout(resolve, 350)));
    expect(requests).toEqual([]);
  });

  test("skips subagents, a closed session and a draft present when the turn ends", async () => {
    const { h, requests, finish, emit } = await setup();
    await h.session({ running: true });
    emit();
    await h.session({ running: false, openState: "error" });
    await h.session({ running: false });
    await h.session({ running: true, subagent: {} });
    await h.session({ running: false, subagent: {} });
    await h.write("in progress");
    await finish();
    await h.write("");
    await act(async () => new Promise<void>((resolve) => window.setTimeout(resolve, 350)));
    expect(requests).toEqual([]);
    expect(h.written).toEqual([]);
  });

  test("stages the opt-in and keeps it on a failed save", async () => {
    const { h, settings, calls, finish, request } = await setup({ enabled: false });
    const page = await h.openSettings();
    const toggle = page.querySelector<HTMLButtonElement>('[role="switch"]');
    const save = page.querySelector<HTMLButtonElement>("button:not([role])");
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle?.click());
    expect(settings.writes).toEqual([]);
    await finish();
    expect(await (await request()).json()).toEqual({ prompt: null });
    expect(calls).toEqual([]);
    settings.accept = false;
    await act(async () => save?.click());
    expect(page.textContent).toContain("Could not save");
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    settings.accept = true;
    await act(async () => save?.click());
    expect(settings.writes.at(-1)).toEqual([{ op: "set", path: ["predict"], value: true }]);
    await finish();
    await settle(() => !!panel(h));
    await settings.publish({ predict: false });
    expect(panel(h)).toBeNull();
  });

  test("respects read-only settings", async () => {
    const { h } = await setup({ writable: false });
    const page = await h.openSettings();
    expect(page.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
    expect(page.textContent).toContain("read-only");
  });
});
