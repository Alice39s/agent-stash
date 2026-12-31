import { promptOf, sessionPrompts, type PromptEvent } from "../prompts.ts";
import {
  createPromptHistory,
  type HistorySource,
  type PromptHistory,
  type SessionInfo,
} from "./history.ts";
import { guardRoute, sendJson, type DshConnection, type DshWebRoute } from "./http.ts";

/** 会话头里本插件读取的字段。 */
export interface DshSessionHeader {
  readonly id: string;
  readonly createdAt: number;
  readonly cwd?: string;
  readonly origin?: "subagent";
  readonly delegationDepth?: number;
}

interface ListMetadata {
  readonly lastPromptAt: number | null;
}

/** 投影快照里本插件读取的两个键。 */
export interface DshProjectionSnapshot {
  readonly values: {
    readonly sessionListMetadata?: ListMetadata;
    readonly title?: string | null;
  };
}

/** 活跃会话的日志位置。旧版 DSH 由会话控制器按需注册列表投影。 */
export interface DshLiveSession {
  readonly seq?: number;
}

type ProjectionKey = "sessionListMetadata" | "title";
type LiveProjection = (
  session: DshLiveSession,
  keys: readonly ProjectionKey[],
) => DshProjectionSnapshot;

/** 新版 DSH 由同一服务读取活跃会话和缓存，旧版的冷会话缓存是单独的服务。 */
type SessionProjections =
  | {
      getProjections: LiveProjection;
      getProjectionsFromCache(
        header: DshSessionHeader,
        keys: readonly ProjectionKey[],
        options?: { readonly acceptLowerFormatVersion: boolean },
      ): DshProjectionSnapshot | undefined;
    }
  | {
      cachedSnapshot(
        session: DshLiveSession,
        keys: readonly ProjectionKey[],
      ): DshProjectionSnapshot | undefined;
      snapshot: LiveProjection;
    };

/** DSH Host 上下文里本插件用到的服务。 */
export interface DshHostContext {
  readonly webServer: { register(route: DshWebRoute): () => void };
  readonly connection: DshConnection;
  readonly sessionQuery: {
    listSessions(): Promise<readonly { readonly header: DshSessionHeader }[]>;
    readSession(id: string): Promise<{ readonly events: readonly PromptEvent[] }>;
    getListMetadata?(session: DshLiveSession): ListMetadata;
  };
  readonly sessions: { get(id: string): DshLiveSession | undefined };
  readonly sessionProjections: SessionProjections;
  /** Cordis 在插件卸载时解除监听。 */
  on(
    name: "session/event",
    listener: (
      session: { readonly id: string; readonly header?: DshSessionHeader },
      event: PromptEvent,
    ) => void,
  ): void;
  effect(execute: () => () => void, label?: string): void;
  get(name: "sessionProjectionCache"):
    | {
        cachedSnapshot(
          header: DshSessionHeader,
          keys: readonly ProjectionKey[],
        ): DshProjectionSnapshot | undefined;
      }
    | undefined;
}

/** Host 插件声明的依赖服务。 */
export const HOST_INJECT = [
  "webServer",
  "connection",
  "sessionQuery",
  "sessions",
  "sessionProjections",
];

const KEYS: readonly ProjectionKey[] = ["sessionListMetadata", "title"];

/** 全局历史最多读取的会话数。 */
const MAX_SESSIONS = 50;
/** 全局历史最多返回的条目数。 */
const MAX_ENTRIES = 500;

function liveSnapshot(ctx: DshHostContext, live: DshLiveSession): DshProjectionSnapshot {
  const projections = ctx.sessionProjections;
  const snapshot =
    "getProjections" in projections
      ? projections.getProjections(live, KEYS)
      : (projections.cachedSnapshot(live, KEYS) ?? projections.snapshot(live, KEYS));
  if ("error" in snapshot) throw snapshot.error;
  return snapshot;
}

/** 冷会话只读持久化的投影缓存。 */
function storedSnapshot(
  ctx: DshHostContext,
  header: DshSessionHeader,
): DshProjectionSnapshot | undefined {
  const projections = ctx.sessionProjections;
  if ("getProjectionsFromCache" in projections) {
    // 与 DSH 会话列表相同，较早格式的缓存只取标题。
    return (
      projections.getProjectionsFromCache(header, KEYS) ??
      projections.getProjectionsFromCache(header, ["title"], { acceptLowerFormatVersion: true })
    );
  }
  return ctx.get("sessionProjectionCache")?.cachedSnapshot(header, KEYS);
}

/** 用会话查询服务与投影快照实现历史来源：只收录有工作目录的顶层会话。 */
export function dshHistorySource(ctx: DshHostContext): HistorySource {
  return {
    async sessions() {
      const records = await ctx.sessionQuery.listSessions();
      return records
        .map((record) => record.header)
        .filter(
          (header) =>
            header.cwd !== undefined &&
            header.origin !== "subagent" &&
            (header.delegationDepth ?? 0) === 0,
        )
        .map((header): SessionInfo => {
          const live = ctx.sessions.get(header.id);
          const snapshot =
            live === undefined ? storedSnapshot(ctx, header) : liveSnapshot(ctx, live);
          const { sessionListMetadata: metadata, title } = snapshot?.values ?? {};
          const info: SessionInfo = {
            id: header.id,
            stamp: metadata === undefined ? live?.seq : metadata.lastPromptAt,
            rank: metadata?.lastPromptAt ?? header.createdAt,
          };
          if (typeof title === "string") info.title = title;
          return info;
        });
    },
    stamp(id) {
      const live = ctx.sessions.get(id);
      // 冷会话重新活跃后，按输入时间或日志位置检查缓存。
      if (live === undefined) return undefined;
      if (ctx.sessionQuery.getListMetadata !== undefined) {
        return ctx.sessionQuery.getListMetadata(live).lastPromptAt;
      }
      const metadata = liveSnapshot(ctx, live).values.sessionListMetadata;
      return metadata === undefined ? live.seq : metadata.lastPromptAt;
    },
    async prompts(id) {
      return sessionPrompts((await ctx.sessionQuery.readSession(id)).events);
    },
    onPrompt(notify) {
      ctx.on("session/event", (session, event) => {
        if (promptOf(event) !== undefined) notify(session.id);
      });
    },
  };
}

/**
 * Prompt 历史路由：`GET ?session=<id>` 返回该会话的 Prompt（时间正序），
 * 不带参数返回全局历史（时间倒序、文本去重）。
 */
export function promptRouteHandler(
  history: PromptHistory,
  connection: DshConnection,
): DshWebRoute["handler"] {
  return guardRoute(connection, "GET", async (req, res) => {
    const sessionId = new URL(req.url ?? "/", "http://localhost").searchParams.get("session");
    try {
      const items =
        sessionId === null
          ? await history.global()
          : (await history.session(sessionId)).map(({ text, time }) => ({ text, time }));
      sendJson(res, 200, { items });
    } catch (error) {
      const scope = sessionId === null ? "global history" : `session "${sessionId}"`;
      sendJson(res, 500, { message: `reading prompts of ${scope} failed: ${String(error)}` });
    }
  });
}

/** 在 `path` 上注册 Prompt 历史路由，插件卸载时一并移除。 */
export function registerPromptRoute(ctx: DshHostContext, path: string, label: string): void {
  const history = createPromptHistory(dshHistorySource(ctx), {
    maxSessions: MAX_SESSIONS,
    maxEntries: MAX_ENTRIES,
  });
  const handler = promptRouteHandler(history, ctx.connection);
  ctx.effect(() => ctx.webServer.register({ kind: "exact", path, handler }), label);
}
