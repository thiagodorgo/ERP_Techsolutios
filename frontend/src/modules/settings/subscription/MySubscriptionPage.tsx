import { useCallback, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { SingleDesignNotice } from "../../appearance";
import { copyFeedbackText, type CopyFeedback, type CopyTarget, type MySubscriptionLoadState, type MySubscriptionViewModel } from "./components/my-subscription.shared";
import { MySubscriptionViewB } from "./components/MySubscriptionViewB";
import { buildMySubscriptionScreen } from "./my-subscription.state";
import type { MySubscriptionBlock } from "./my-subscription.types";
import { useAdditionalServices } from "./useAdditionalServices";
import { useMySubscription } from "./useMySubscription";

// A assinatura da organização usa o desenho analítico aprovado.
export function MySubscriptionPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, hasAny } = usePermissions();
  const canRead = can("billing:read");
  const subscription = useMySubscription({ enabled: canRead });
  const additional = useAdditionalServices({ enabled: canRead });
  const refreshAll = useCallback(
    async (background?: boolean) => {
      await Promise.all([subscription.refresh(background), additional.refresh()]);
    },
    [subscription.refresh, additional.refresh],
  );
  useAutoRefresh(refreshAll, { enabled: canRead && Boolean(activeContext) });

  const organizationName = session?.tenant?.name ?? null;
  const loaded = subscription.data;
  const screen = loaded?.kind === "ready" ? buildMySubscriptionScreen(loaded.subscription, subscription.todayKey, organizationName) : null;

  const [open, setOpen] = useState<MySubscriptionBlock | null>(null);
  const [copy, setCopy] = useState<CopyFeedback | null>(null);
  const choose = (next: MySubscriptionBlock | null) => {
    setCopy(null);
    setOpen(next);
  };

  const invoice = screen?.invoice ?? null;
  const onCopy = useCallback(
    async (target: CopyTarget) => {
      if (!invoice) return;
      const text = target === "invoice" ? invoice.copyText : target === "pix" ? invoice.pixCopyPaste : invoice.boletoLine;
      if (!text) return;
      try {
        const clipboard = globalThis.navigator?.clipboard;
        if (!clipboard || typeof clipboard.writeText !== "function") throw new Error("área de transferência indisponível");
        await clipboard.writeText(text);
        setCopy({ target, ok: true, text: copyFeedbackText(target, true, text) });
      } catch {
        setCopy({ target, ok: false, text: copyFeedbackText(target, false, text) });
      }
    },
    [invoice],
  );

  let state: MySubscriptionLoadState;
  if (!canRead || subscription.forbidden) state = "forbidden";
  else if (loaded === null) state = subscription.failed && !subscription.loading ? "error" : "loading";
  else state = loaded.kind === "none" ? "none" : "ready";

  const model: MySubscriptionViewModel = {
    state,
    screen,
    organizationName,
    stale: subscription.stale,
    lastUpdatedAt: subscription.lastUpdatedAt,
    refreshing: subscription.refreshing,
    open,
    onToggle: (block) => choose(open === block ? null : block),
    onOpen: (block) => choose(block),
    onClose: () => choose(null),
    onRetry: () => void subscription.refresh(false),
    canSeeUsers: hasAny(["users.read", "users:read"]),
    copy,
    onCopy: (target) => void onCopy(target),
    services: additional.model,
  };

  return (
    <>
      {state !== "forbidden" ? <SingleDesignNotice screenKey="minha-assinatura" /> : null}
      <MySubscriptionViewB {...model} />
    </>
  );
}

export default MySubscriptionPage;
