import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { formatMoney } from "../charges/charges.adapter";
import { newEntryClientActionId } from "../charges/useEntryComposition";
import { settlementRefusalMessage } from "./release.adapter";
import { getSettlementPreview, ReleaseActionError, settleCharges } from "./release.service";
import type { ReleaseApiContext, SettlementForm, SettlementPreview, SettleResult } from "./release.types";

// B-FECHA-BALCAO-QUITACAO-TELA (fatia B) — a quitação do balcão. Regras que este arquivo garante:
//   • o valor, a conta e as datas vêm da prévia do servidor; nada é somado aqui;
//   • a chave nasce com o formulário e fica presa ao corpo enviado: todo reenvio repete os dois, inclusive depois de
//     recarregar a página (o envio sem resposta fica guardado nesta aba, por organização, pessoa e processo);
//   • sem uma decisão do servidor, a tela não diz que registrou nem que falhou: relê a prévia e mostra o que consta.

/** Sem resposta neste prazo, a tela para de esperar e confere no servidor. */
const SEND_TIMEOUT_MS = 30_000;

export type SettlementBody = Record<string, unknown> & { readonly client_action_id: string; readonly amount: string };

export type SettlementNotice = { readonly tone: "info" | "warning" | "danger"; readonly title: string; readonly text: string };

export type SettlementPhase =
  | { readonly name: "loading" }
  | { readonly name: "load_error"; readonly title: string; readonly text: string; readonly retryable: boolean; readonly denied: boolean }
  | { readonly name: "form" }
  | { readonly name: "sending" }
  | { readonly name: "checking" }
  | { readonly name: "unknown"; readonly action: "resend" | "check"; readonly notice: SettlementNotice }
  | { readonly name: "closed"; readonly notice: SettlementNotice }
  | { readonly name: "done"; readonly result: SettleResult; readonly body: SettlementBody };

export function buildSettlementBody(form: SettlementForm, preview: SettlementPreview): SettlementBody {
  const note = form.note.trim();
  return {
    client_action_id: form.clientActionId,
    amount: preview.amount, // SERVER_AMOUNT
    ...(preview.kind === "payment"
      ? { account_id: preview.account?.id, payment_method: form.paymentMethod, occurred_at: form.occurredAt }
      : {}),
    ...(note ? { note } : {}),
  };
}

// ── Envio sem resposta, guardado nesta aba ──────────────────────────────────────────────────────────────────────────

export function pendingSettlementKey(tenantId: string | undefined, userId: string | undefined, processId: string): string {
  return `erp-techsolutions.quitacao-sem-resposta.${tenantId ?? ""}.${userId ?? ""}.${processId}`;
}

export function readPendingSettlement(key: string): SettlementBody | null {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
    if (!parsed || typeof parsed !== "object") return null;
    const body = parsed as Partial<SettlementBody>;
    return typeof body.client_action_id === "string" && typeof body.amount === "string" ? (body as SettlementBody) : null;
  } catch {
    return null;
  }
}

function writePendingSettlement(key: string, body: SettlementBody | null): void {
  try {
    if (body) window.sessionStorage.setItem(key, JSON.stringify(body));
    else window.sessionStorage.removeItem(key);
  } catch {
    // Navegador sem armazenamento: a chave continua valendo enquanto a janela estiver aberta.
  }
}

function withDeadline<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(new Error("sem resposta no prazo")), SEND_TIMEOUT_MS);
    work.then(resolve, reject).finally(() => globalThis.clearTimeout(timer));
  });
}

const refusalOf = (error: unknown): string | null =>
  error instanceof ReleaseActionError && error.status < 500 ? settlementRefusalMessage(error.reason, error.status) : null;

export function useSettlement({
  context,
  processId,
  onChanged,
}: {
  readonly context: ReleaseApiContext;
  readonly processId: string;
  /** O débito mudou no servidor: quem abriu relê a liberação e a guia. `null` = foi quitado em outro registro. */
  readonly onChanged: (result: SettleResult | null) => void;
}) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const storageKey = pendingSettlementKey(activeContext?.tenantId, session?.user.id, processId);

  const [preview, setPreview] = useState<SettlementPreview | null>(null);
  const [phase, setPhase] = useState<SettlementPhase>({ name: "loading" });
  const [notice, setNotice] = useState<SettlementNotice | null>(null);
  const [remaining, setRemaining] = useState<SettlementPreview | null>(null);
  const [form, setForm] = useState<SettlementForm>(() => ({ clientActionId: newEntryClientActionId() ?? "", paymentMethod: null, occurredAt: "", note: "" }));

  const inFlight = useRef(false);
  /** O corpo já enviado e ainda sem decisão do servidor. Enquanto existir, é ele que se repete. */
  const frozen = useRef<SettlementBody | null>(null);
  /** Algum envio deste corpo ficou sem resposta: uma recusa posterior não prova que o primeiro não entrou. */
  const lost = useRef(false);
  const alive = useRef(false);
  const started = useRef(false);

  const patchForm = useCallback((patch: Partial<Omit<SettlementForm, "clientActionId">>) => {
    setForm((current) => ({ ...current, ...patch }));
  }, []);

  function release(): void {
    frozen.current = null;
    lost.current = false;
    writePendingSettlement(storageKey, null);
    setForm((current) => ({ ...current, clientActionId: newEntryClientActionId() ?? "" }));
  }

  function applyPreview(next: SettlementPreview): void {
    setPreview(next);
    setForm((current) => ({
      ...current,
      occurredAt: current.occurredAt >= next.earliestPaidOn && current.occurredAt <= next.today ? current.occurredAt : next.today,
    }));
  }

  function showLoadError(error: unknown): void {
    const denied = error instanceof ReleaseActionError && error.status === 403;
    const refusal = refusalOf(error);
    setPhase({
      name: "load_error",
      denied,
      retryable: refusal === null,
      title: denied ? "Acesso não permitido" : refusal ? "Não dá para receber por aqui agora" : "Não foi possível carregar o valor a receber",
      text: refusal ?? "O servidor não respondeu como esperado. Tente de novo.",
    });
  }

  function showClosed(title: string, text: string, tone: SettlementNotice["tone"] = "warning"): void {
    release();
    setPhase({ name: "closed", notice: { tone, title, text } });
    onChanged(null);
  }

  /** Relê a prévia e devolve o formulário com `next`. Usado quando o servidor DECIDIU que este envio não entrou. */
  async function backToForm(next: SettlementNotice): Promise<void> {
    release();
    try {
      const fresh = await getSettlementPreview(context, processId);
      if (!alive.current) return;
      applyPreview(fresh);
      if (fresh.kind === "nothing_due") return showClosed("Nada em aberto", settlementRefusalMessage("no_pending_charges") ?? "");
      setNotice(next);
      setPhase({ name: "form" });
    } catch (error) {
      if (alive.current) showLoadError(error);
    }
  }

  async function refreshAmount(previousAmount: string): Promise<void> {
    release();
    try {
      const fresh = await getSettlementPreview(context, processId);
      if (!alive.current) return;
      applyPreview(fresh);
      if (fresh.kind === "nothing_due") return showClosed("Nada em aberto", settlementRefusalMessage("no_pending_charges") ?? "");
      setNotice({
        tone: "warning",
        title: "O valor mudou e nada foi registrado",
        text:
          fresh.amount === previousAmount
            ? "Confira o valor com quem está pagando e confirme de novo."
            : `O valor mudou de ${formatMoney(previousAmount, fresh.currency)} para ${formatMoney(fresh.amount, fresh.currency)}. Confira com quem está pagando e confirme de novo.`,
      });
      setPhase({ name: "form" });
      onChanged(null);
    } catch (error) {
      if (alive.current) showLoadError(error);
    }
  }

  function unconfirmed(text: string, action: "resend" | "check" = "check"): void {
    setPhase({ name: "unknown", action, notice: { tone: "warning", title: "Ainda sem confirmação", text } });
  }

  function finish(result: SettleResult, body: SettlementBody): void {
    writePendingSettlement(storageKey, null);
    frozen.current = null;
    lost.current = false;
    onChanged(result);
    if (!alive.current) return;
    setNotice(null);
    setPhase({ name: "done", result, body });
    // O que ficou em aberto é o que o servidor diz agora. Sem resposta, a tela só não mostra essa linha.
    getSettlementPreview(context, processId).then(
      (fresh) => alive.current && setRemaining(fresh),
      () => undefined,
    );
  }

  async function deliver(body: SettlementBody, afterCheck = false): Promise<void> {
    frozen.current = body;
    writePendingSettlement(storageKey, body);
    try {
      finish(await withDeadline(settleCharges(context, processId, body)), body);
    } catch (error) {
      await refused(error, body, afterCheck);
    }
  }

  async function refused(error: unknown, body: SettlementBody, afterCheck: boolean): Promise<void> {
    const reason = error instanceof ReleaseActionError ? error.reason : null;
    const message = refusalOf(error);
    if (message === null) lost.current = true;
    if (!alive.current) {
      if (!lost.current) writePendingSettlement(storageKey, null);
      return;
    }
    const previousAmount = body.amount;
    // Nestes dois o servidor já procurou esta chave e não achou registro: a decisão vale também no reenvio.
    if (reason === "amount_mismatch") return refreshAmount(previousAmount); // AMOUNT_CHANGED
    // Este envio perdeu a vez para outro ao mesmo tempo: repete-se o mesmo pedido, com a mesma chave.
    if (reason === "ledger_conflict_retry") {
      return setPhase({ name: "unknown", action: "resend", notice: { tone: "warning", title: "Este envio não foi registrado", text: message ?? "" } });
    }
    if (reason === "no_pending_charges" && body.payment_method) {
      return showClosed("Nada em aberto", message ?? "");
    }
    if (message === null || reason === "no_pending_charges" || reason === "duplicate_action" || lost.current) {
      if (afterCheck) {
        return unconfirmed("O débito mudou e não foi possível confirmar se foi por este envio. Confira os recebimentos antes de receber de novo.");
      }
      return confirm(body, reason === "duplicate_action", message);
    }
    return backToForm({ tone: "danger", title: "A quitação não foi registrada", text: message });
  }

  /** Relê a prévia para saber o que aconteceu com um envio sem resposta. */
  async function confirm(body: SettlementBody, otherBody = false, refusal: string | null = null): Promise<void> {
    setPhase({ name: "checking" });
    let fresh: SettlementPreview;
    try {
      fresh = await getSettlementPreview(context, processId);
    } catch (error) {
      if (!alive.current) return;
      return unconfirmed(`${refusalOf(error) ?? "A conexão falhou."} Não foi possível confirmar se a quitação entrou. Confira de novo antes de receber outra vez.`);
    }
    if (!alive.current) return;
    applyPreview(fresh);
    const sameDebt = fresh.kind !== "nothing_due" && fresh.amount === body.amount;

    if (otherBody) {
      if (fresh.kind === "nothing_due") return showClosed("Nada em aberto", settlementRefusalMessage("no_pending_charges") ?? "");
      release();
      setNotice({ tone: "warning", title: "Confira antes de registrar", text: refusal ?? "" });
      return setPhase({ name: "form" });
    }
    if (sameDebt && refusal) {
      release();
      setNotice({ tone: "danger", title: "A quitação não foi registrada", text: refusal });
      return setPhase({ name: "form" });
    }
    if (sameDebt) {
      return unconfirmed("A resposta não chegou, e o débito continua em aberto. Envie de novo: é o mesmo pedido, e ele não entra duas vezes.", "resend");
    }
    if (body.payment_method === undefined && fresh.kind === "nothing_due") {
      return showClosed("Nada em aberto", "Não há mais nada a acertar neste veículo.", "info");
    }
    // O débito mudou: só o servidor sabe se foi por este envio. O mesmo pedido, com a mesma chave, devolve o registro
    // que já existe, ou é recusado.
    return deliver(body, true);
  }

  async function load(): Promise<void> {
    setPhase({ name: "loading" });
    try {
      const fresh = await getSettlementPreview(context, processId);
      if (!alive.current) return;
      applyPreview(fresh);
      setPhase({ name: "form" });
    } catch (error) {
      if (alive.current) showLoadError(error);
    }
  }

  async function submit(): Promise<void> {
    if (!preview) return;
    if (inFlight.current) return; // SINGLE_FLIGHT
    const body = frozen.current ?? buildSettlementBody(form, preview); // SAME_BODY_ON_RETRY
    if (!body.client_action_id) {
      setNotice({ tone: "danger", title: "Nada foi enviado", text: "Este navegador não conseguiu identificar o envio com segurança. Atualize o navegador e tente de novo." });
      return;
    }
    inFlight.current = true;
    setNotice(null);
    setPhase({ name: "sending" });
    try {
      await deliver(body);
    } finally {
      inFlight.current = false;
    }
  }

  async function check(): Promise<void> {
    const body = frozen.current;
    if (!body || inFlight.current) return;
    inFlight.current = true;
    try {
      await confirm(body);
    } finally {
      inFlight.current = false;
    }
  }

  useEffect(() => {
    alive.current = true;
    if (!started.current) {
      started.current = true;
      const pending = readPendingSettlement(storageKey);
      if (pending) {
        frozen.current = pending;
        lost.current = true;
        void check();
      } else {
        void load();
      }
    }
    return () => {
      alive.current = false;
    };
    // Um pop-up por processo: ele nasce, lê e morre com a janela. Trocar processo ou organização remonta o painel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { preview, phase, notice, remaining, form, patchForm, submit, check, reload: load };
}
