import { describe, expect, test } from "vitest";
import type { PromptEvent } from "../../shared/prompts.ts";
import { Config } from "./host.ts";
import { observeTurn, parsePrediction, type Turn } from "./prediction.ts";

const user: PromptEvent = {
  type: "user/message",
  time: 100,
  seq: 1,
  data: { source: { kind: "user" }, content: [{ type: "text", text: "Check the build" }] },
};
const assistant = {
  type: "assistant/message",
  time: 110,
  seq: 2,
  data: {
    message: {
      source: { provider: "local", model: "chat", replayState: "private state" },
      content: [
        { type: "reasoning", text: "scratch notes" },
        { type: "text", text: "The build fails in parser.ts" },
      ],
    },
  },
};
const end = (kind: string): PromptEvent => ({
  type: "turn/end",
  time: 120,
  seq: 3,
  data: { reason: { kind } },
});
const collect = (...events: PromptEvent[]) =>
  events.reduce<Turn | undefined>(observeTurn, undefined);

describe("follow-up context", () => {
  test("requires an explicit opt-in", () => {
    expect(Config({}).predict.get()).toBe(false);
    expect(Config({ predict: true }).predict.get()).toBe(true);
  });

  test("only keeps the last human request, final text and actual route", () => {
    const key = "sk-" + "1234".repeat(8);
    const result = collect(
      user,
      assistant,
      {
        ...user,
        time: 105,
        data: { source: { kind: "user" }, content: [{ type: "text", text: "Check " + key }] },
      },
      { ...user, type: "tool/result" },
      { ...user, type: "developer/message" },
      assistant,
      end("completed"),
    );
    expect(result).toEqual({
      user: "Check [redacted]",
      time: 105,
      complete: true,
      reply: { route: { provider: "local", model: "chat" }, text: "The build fails in parser.ts" },
    });
  });

  test.each(["aborted", "failed", "blocked", "max-tokens", "interrupted"])(
    "drops a turn that ended with %s",
    (reason) => {
      expect(collect(user, assistant, end(reason))).toBeUndefined();
    },
  );

  test("rejects background work, partial replies, tools and inherited turns", () => {
    const complete = end("completed");
    const generated = {
      ...user,
      data: { source: { kind: "task" }, content: [{ type: "text", text: "run" }] },
    };
    const partial = { ...assistant, data: { ...assistant.data, interrupted: true } };
    const call = {
      ...assistant,
      data: {
        message: {
          ...assistant.data.message,
          content: [...assistant.data.message.content, { type: "tool-call" }],
        },
      },
    };
    expect(collect(generated, assistant, complete)).toBeUndefined();
    expect(collect(user, assistant, partial, complete)).toBeUndefined();
    expect(collect(user, assistant, call, complete)).toBeUndefined();
    expect(collect(user, assistant, complete, { ...user, type: "turn/start" })).toBeUndefined();
    expect(collect(user, assistant)?.complete).toBe(false);
  });
});

describe("model predictions", () => {
  test("keeps a single draft in the user's language", () => {
    expect(parsePrediction('{"prompt":"  给解析器补一个回归测试  "}', "看下构建", "构建失败")).toBe(
      "给解析器补一个回归测试",
    );
  });

  test.each([
    null,
    "null",
    "",
    "  ",
    "...",
    "……",
    "Check the build",
    "Failed",
    "/init",
    "!cmd",
    "@file",
    "Use [redacted]",
    "a".repeat(141),
    "first\nsecond",
    "a\u2028b",
    "sk-" + "1234".repeat(8),
    "是否发布版本2.1.0？",
    "Deploy now",
    "Please push to main",
  ])("discards unusable model output %#", (prompt) => {
    expect(parsePrediction(JSON.stringify({ prompt }), "Check the build", "Failed")).toBeNull();
  });

  test("ignores malformed JSON and conversational text", () => {
    expect(parsePrediction('{"prompt":"incomplete', "request", "answer")).toBeNull();
    expect(parsePrediction("I can help.", "request", "answer")).toBeNull();
  });

  test("drops a question copied from the assistant's reply", () => {
    expect(
      parsePrediction('{"prompt":"Which one?"}', "Compare the two", "Both work. Which one?"),
    ).toBeNull();
  });
});
