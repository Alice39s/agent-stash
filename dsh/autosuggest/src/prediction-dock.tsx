import { Button, IconCloseOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives";
import type { ReactNode } from "react";
import { useValue } from "../../enhance/src/store.ts";
import type { StashKit } from "../../kit/src/service.ts";
import type { OverlayProps } from "../../shared/client/dsh.ts";
import type { SuggestKey } from "./locales.ts";
import { predictionFor } from "./use-prediction.ts";

/** 让 DSH 给建议留出一行，回复的最后一段仍然可见。 */
export function createPredictionDock(kit: StashKit) {
  return function PredictionDock({ inputActions, t }: OverlayProps<SuggestKey>): ReactNode {
    const offer = predictionFor(inputActions);
    const text = useValue(offer);
    const { hints } = useValue(kit.appearance);
    if (!text) return null;
    return (
      <div
        data-dsh-autosuggest-next=""
        aria-live="polite"
        style={{
          display: "flex",
          alignItems: "center",
          boxSizing: "border-box",
          gap: 4,
          width: "calc(100% - 2 * var(--dsh-composer-side-clearance))",
          maxWidth: "var(--dsh-composer-card-max-width)",
          marginInline: "auto",
          paddingInline: 4,
        }}
      >
        <Button
          size="sm"
          variant="ghost"
          aria-label={`${t("next")} · ${text}`}
          aria-keyshortcuts="Tab ArrowRight"
          title={text}
          style={{ minWidth: 0, flex: 1, gap: 8, whiteSpace: "nowrap" }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (offer.get() === text) inputActions.setDraft(text);
          }}
        >
          <span
            style={{
              color: "var(--dsw-alias-label-secondary)",
              fontWeight: 500,
              maxWidth: "35%",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {t("next")}
          </span>
          <span
            style={{
              flex: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
              textAlign: "start",
              fontSize: 13,
            }}
          >
            {text}
          </span>
          {hints && (
            <span style={{ color: "var(--dsw-alias-label-tertiary)", fontSize: 11 }}>
              Tab {t("fill")}
            </span>
          )}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          style={{ padding: 0, width: 28, color: "var(--dsw-alias-label-secondary)" }}
          aria-label={t("dismiss")}
          aria-keyshortcuts="Escape"
          title={`${t("dismiss")} (Esc)`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => offer.set(undefined)}
        >
          <IconCloseOutlineRegular size={14} />
        </Button>
      </div>
    );
  };
}
