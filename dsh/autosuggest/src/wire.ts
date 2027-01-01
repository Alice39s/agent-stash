import * as v from "valibot";

/** 浏览器只标明当前会话和刚结束的那次输入。模型与对话内容由 Host 从会话事件取得。 */
export const PREDICT_PATH = "/dsh-autosuggest/predict";
export const PredictionRequestSchema = v.object({
  session: v.pipe(v.string(), v.minLength(1)),
  lastPromptAt: v.nullable(v.number()),
});
export const PredictionResultSchema = v.object({ prompt: v.nullable(v.string()) });
