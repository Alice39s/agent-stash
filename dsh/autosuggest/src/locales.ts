/** 补全浮层的界面文案。 */
export const en = {
  title: "History suggestions",
  next: "Suggested next prompt",
  predict: "Suggest the next prompt after each turn",
  predictHint:
    "Sends your last message and the final reply to the same model for one extra request. Usage charges may apply.",
  readOnly: "This profile is read-only.",
  unavailable: "Settings are unavailable for this profile.",
  save: "Save",
  saving: "Saving…",
  saveFailed: "Could not save. Review the current settings and try again.",
  today: "Today",
  yesterday: "Yesterday",
  untitled: "Untitled session",
  switch: "Switch",
  fill: "Fill",
  dismiss: "Close",
} as const;

export type SuggestKey = keyof typeof en;

export const zh: Readonly<Record<SuggestKey, string>> = {
  title: "全局历史补全",
  next: "下一条提示词",
  predict: "回合结束后预测下一条提示词",
  predictHint: "将本轮的用户消息和最终回复发给同一个模型，额外调用一次，可能产生费用。",
  readOnly: "当前配置只读。",
  unavailable: "当前配置不提供此设置。",
  save: "保存",
  saving: "保存中…",
  saveFailed: "保存失败，请检查当前设置后重试。",
  today: "今天",
  yesterday: "昨天",
  untitled: "未命名会话",
  switch: "切换建议",
  fill: "填充",
  dismiss: "关闭",
};
