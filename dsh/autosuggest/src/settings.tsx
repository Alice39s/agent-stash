import { SettingsForm, Switch } from "@deepseek-ai/dsh-client-ui-primitives";
import { useState, type ReactNode } from "react";
import * as v from "valibot";
import { createValueStore, type ValueStore } from "../../enhance/src/store.ts";
import type { RowConfigProps } from "../../kit/src/dsh.ts";
import type { DshClientContext } from "../../shared/client/dsh.ts";
import type { SuggestKey } from "./locales.ts";

const EnabledSchema = v.object({ predict: v.literal(true) });

/** 设置只在保存后生效。写入被拒时保留选择，供用户重试。 */
export function Settings({ view, form, t }: RowConfigProps<SuggestKey>): ReactNode {
  const [draft, setDraft] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (view === "summary") return t("predict");
  const current = v.is(EnabledSchema, form?.state.value);
  const available = form !== undefined && form.state.status !== "unavailable";
  const writable = form?.state.status === "ready" && form.state.writable;
  const dirty = draft !== undefined && draft !== current;
  const stage = (value: boolean | undefined): void => {
    setDraft(value);
    setFailed(false);
  };
  const save = async (): Promise<void> => {
    if (!form || !writable || !dirty || saving) return;
    setSaving(true);
    try {
      const accepted = await form.mutate(
        [{ op: "set", path: ["predict"], value: draft }],
        form.state.revision,
      );
      if (accepted) stage(undefined);
      else setFailed(true);
    } catch (error) {
      console.error("[dsh-autosuggest] saving prediction settings failed:", error);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsForm
      labels={{
        unavailable: t("unavailable"),
        readOnly: t("readOnly"),
        save: t("save"),
        saving: t("saving"),
        saveFailed: t("saveFailed"),
      }}
      state={{ available, writable, dirty, saving, failed, invalid: false }}
      onSave={() => void save()}
      onDiscard={() => stage(undefined)}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 16px", alignItems: "center" }}>
        <div style={{ flex: "1 1 16rem", fontSize: 13, lineHeight: "20px" }}>
          <div style={{ fontWeight: 500 }}>{t("predict")}</div>
          <div
            style={{ color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: "18px" }}
          >
            {t("predictHint")}
          </div>
        </div>
        <Switch
          checked={draft ?? current}
          disabled={!writable || saving}
          label={t("predict")}
          onChange={stage}
        />
      </div>
    </SettingsForm>
  );
}

/** 设置服务离开时一并停止预测，历史补全仍可使用。 */
export function predictionSettings(ctx: DshClientContext, plugin: string): ValueStore<boolean> {
  const enabled = createValueStore(false);
  ctx.inject(["configForms"], (inner) => {
    const form = inner.configForms.get(plugin);
    inner.effect(() => {
      const update = (): void => {
        const state = form.getSnapshot();
        enabled.set(state.status === "ready" && v.is(EnabledSchema, state.value));
      };
      update();
      const unsubscribe = form.subscribe(update);
      return () => {
        unsubscribe();
        enabled.set(false);
      };
    }, `${plugin}: prediction settings`);
    inner.slots.inject("plugins.row.config", () =>
      inner.slots.register(
        { name: "plugins.row.config", key: `@agent-stash/${plugin}#${plugin}`, locale: plugin },
        Settings,
      ),
    );
  });
  return enabled;
}
