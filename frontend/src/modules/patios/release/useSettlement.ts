import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { formatMoney } from "../charges/charges.adapter";
import { newEntryClientActionId } from "../charges/useEntryComposition";
import { settlementRefusalMessage } from "./release.adapter";
import { getSettlementPreview, ReleaseActionError, settleCharges } from "./release.service";
import type { RegisteredSettlement, ReleaseApiContext, SettlementForm, SettlementPreview, SettleResult } from "./release.types";

// B-FECHA-BALCAO-QUITACAO-TELA (fatia B) — a quitação do balcão. Regras que este arquivo garante:
//   • o valor, a conta e as datas vêm da prévia do servidor; nada é somado aqui;
//   • a chave nasce com o formulário e fica presa ao corpo enviado: todo reenvio repete os dois, inclusive depois de
//     recarregar a página (o envio sem resposta fica guardado nesta aba, por organização, pessoa e processo);
//   • sem uma decisão do servidor, a tela não diz que registrou nem que falhou: relê a prévia e mostra o que consta;
//   • a pessoa pode deixar de lado um envio sem resposta cujo débito segue em aberto. O envio seguinte leva a MESMA chave
//     com o corpo novo: o servidor só aceita uma das duas, mesmo que o pedido antigo chegue atrasado. O corpo deixado de
//     lado fica guardado nesta aba, e é com ele que a tela pergunta se o antigo entrou;
//   • o valor lido tem prazo: passados 5 minutos, a tela diz que ele está desatualizado e só registra depois de reler.

/** Sem resposta neste prazo, a tela para de esperar e confere no servidor. */
const SEND_TIMEOUT_MS = 30_000;

/** Depois deste prazo o valor lido pode não ser mais o devido: relê antes de registrar. */
const PREVIEW_MAX_AGE_MS = 5 * 60_000;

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
  | { readonly name: "done"; readonly result: RegisteredSettlement; readonly body: SettlementBody; /** Entrou o envio que a pessoa tinha deixado de lado. */ readonly late: boolean };

/** O corpo enviado e quantas cobranças ele paga, contadas na prévia de que ele saiu. */
export type SentSettlement = { readonly body: SettlementBody; readonly chargeCount: number };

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
  return `patio.quitacao-sem-resposta.${tenantId ?? ""}.${userId ?? ""}.${processId}`;
}

function parseSent(value: unknown): SentSettlement | null {
  const sent = value as Partial<SentSettlement> | null;
  return typeof sent?.body?.client_action_id === "string" && typeof sent.body.amount === "string" && typeof sent.chargeCount === "number" ? (sent as SentSettlement) : null;
}

function readTab(key: string): unknown {
  try {
    return JSON.parse(window.sessionStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function writeTab(key: string, value: unknown): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Navegador sem armazenamento: a chave continua valendo enquanto a janela estiver aberta.
  }
}

export const readPendingSettlement = (key: string): SentSettlement | null => parseSent(readTab(key));

/** Envios sem resposta que a pessoa deixou de lado: ainda podem chegar ao servidor. */
const asideKey = (key: string) => `${key}.deixados`;
function readAside(key: string): readonly SentSettlement[] {
  const list = readTab(asideKey(key));
  return Array.isArray(list) ? list.map(parseSent).filter((sent): sent is SentSettlement => sent !== null) : [];
}

export function withDeadline<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(new Error("sem resposta no prazo")), SEND_TIMEOUT_MS);
    work.then(resolve, reject).finally(() => globalThis.clearTimeout(timer));
  });
}

function refusalOf(error: unknown): string | null {
  if (!(error instanceof ReleaseActionError) || error.status >= 500) return null;
  if (error.reason === "charge_discount_exceeds_net") return error.message;
  return settlementRefusalMessage(error.reason, error.status);
}

export function useSettlement({
  context,
  processId,
  onChanged,
}: {
  readonly context: ReleaseApiContext;
  readonly processId: string;
  /** O débito mudou no servidor: quem abriu relê a liberação e a guia. `null` = foi quitado em outro registro. */
  readonly onChanged: (result: RegisteredSettlement | null) => void;
}) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const storageKey = pendingSettlementKey(activeContext?.tenantId, session?.user.id, processId);

  const [preview, setPreview] = useState<SettlementPreview | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [stale, setStale] = useState(false);
  const [phase, setPhase] = useState<SettlementPhase>({ name: "loading" });
  const [notice, setNotice] = useState<SettlementNotice | null>(null);
  const [remaining, setRemaining] = useState<SettlementPreview | null>(null);
  const aside = useRef<readonly SentSettlement[]>(readAside(storageKey));
  const nextKey = () => aside.current[0]?.body.client_action_id ?? newEntryClientActionId() ?? ""; // SAME_KEY_AFTER_ASIDE
  const [form, setForm] = useState<SettlementForm>(() => ({ clientActionId: nextKey(), paymentMethod: null, occurredAt: "", note: "" }));

  const inFlight = useRef(false);
  /** O corpo já enviado e ainda sem decisão do servidor. Enquanto existir, é ele que se repete. */
  const frozen = useRef<SentSettlement | null>(null);
  /** Algum envio deste corpo ficou sem resposta: uma recusa posterior não prova que o primeiro não entrou. */
  const lost = useRef(false);
  const alive = useRef(false);
  const started = useRef(false);
  const reading = useRef(false);

  useEffect(() => {
    if (readAt === null) return undefined;
    const timer = globalThis.setTimeout(() => setStale(true), PREVIEW_MAX_AGE_MS); // PREVIEW_EXPIRES
    return () => globalThis.clearTimeout(timer);
  }, [readAt]);

  const patchForm = useCallback((patch: Partial<Omit<SettlementForm, "clientActionId">>) => {
    setForm((current) => ({ ...current, ...patch }));
  }, []);

  function release(): void {
    frozen.current = null;
    lost.current = false;
    writeTab(storageKey, null);
    setForm((current) => ({ ...current, clientActionId: nextKey() }));
  }

  function keepAside(list: readonly SentSettlement[]): void {
    aside.current = list;
    writeTab(asideKey(storageKey), list.length > 0 ? list : null);
  }

  function applyPreview(next: SettlementPreview): void {
    setPreview(next);
    setReadAt(Date.now());
    setStale(false);
    setForm((current) => ({
      ...current,
      // Dinheiro entra no caixa de agora: se o dia virou com a janela aberta, a data acompanha.
      occurredAt: current.paymentMethod !== "cash" && current.occurredAt >= next.earliestPaidOn && current.occurredAt <= next.today ? current.occurredAt : next.today,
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

  /** Relê a prévia e devolve o formulário com `next`. Usado quando o servidor DECIDIU que este envio não vale. */
  async function backToForm(next: SettlementNotice, nothingDue = settlementRefusalMessage("no_pending_charges") ?? ""): Promise<void> {
    release();
    try {
      const fresh = await getSettlementPreview(context, processId);
      if (!alive.current) return;
      applyPreview(fresh);
      if (fresh.kind === "nothing_due") return showClosed("Nada em aberto", nothingDue);
      setNotice(next);
      setPhase({ name: "form" });
    } catch (error) {
      if (alive.current) showLoadError(error);
    }
  }

  /** O registro existiu e foi estornado: a chave dele não serve mais. Começa outra quitação, do zero. */
  async function startOver(): Promise<void> {
    keepAside([]);
    patchForm({ paymentMethod: null, occurredAt: "", note: "" });
    const text = settlementRefusalMessage("settlement_reversed") ?? "";
    await backToForm({ tone: "warning", title: "Esta quitação foi desfeita", text }, "A quitação enviada tinha sido registrada e depois foi estornada. Agora não há valor em aberto neste veículo.");
    onChanged(null);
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

  function finish(answer: SettleResult, sent: SentSettlement, late = false): void {
    const result: RegisteredSettlement = { ...answer, chargeCount: sent.chargeCount };
    writeTab(storageKey, null);
    keepAside([]);
    frozen.current = null;
    lost.current = false;
    onChanged(result);
    if (!alive.current) return;
    setNotice(null);
    setPhase({ name: "done", result, body: sent.body, late });
    // O que ficou em aberto é o que o servidor diz agora. Sem resposta, a tela só não mostra essa linha.
    getSettlementPreview(context, processId).then(
      (fresh) => alive.current && setRemaining(fresh),
      () => undefined,
    );
  }

  /**
   * Pergunta ao servidor pelos envios deixados de lado, repetindo cada um igual. "shown" = a tela já mostra o desfecho;
   * "no" = nenhum deles é o que está registrado; "unknown" = não deu para saber.
   * `open` é o que está em aberto: o envio desse mesmo valor não é repetido, porque ele poderia entrar agora.
   */
  async function askAside(open: SettlementPreview | null): Promise<"shown" | "no" | "unknown"> {
    let answer: "no" | "unknown" = "no";
    for (const sent of aside.current) {
      if (open && open.kind !== "nothing_due" && open.amount === sent.body.amount) continue; // NEVER_RESEND_OPEN_AMOUNT
      try {
        finish(await withDeadline(settleCharges(context, processId, sent.body)), sent, true);
        return "shown";
      } catch (error) {
        if (!alive.current) return "shown";
        const reason = error instanceof ReleaseActionError ? error.reason : null;
        if (reason === "settlement_reversed") {
          await startOver();
          return "shown";
        }
        if (reason !== "duplicate_action" && reason !== "no_pending_charges" && reason !== "amount_mismatch") answer = "unknown";
      }
    }
    return answer;
  }

  async function deliver(sent: SentSettlement, afterCheck = false): Promise<void> {
    frozen.current = sent;
    writeTab(storageKey, sent);
    try {
      finish(await withDeadline(settleCharges(context, processId, sent.body)), sent);
    } catch (error) {
      await refused(error, sent, afterCheck);
    }
  }

  async function refused(error: unknown, sent: SentSettlement, afterCheck: boolean): Promise<void> {
    const { body } = sent;
    const reason = error instanceof ReleaseActionError ? error.reason : null;
    const message = refusalOf(error);
    if (message === null) lost.current = true;
    if (!alive.current) {
      if (!lost.current) writeTab(storageKey, null);
      return;
    }
    if (reason === "settlement_reversed") return startOver(); // REVERSED
    // A chave já tem registro com outro corpo: é o de um envio deixado de lado, que chegou depois.
    if (reason === "duplicate_action" && aside.current.length > 0) {
      const answer = await askAside(null); // LATE_ARRIVAL
      if (answer === "shown") return;
      if (answer === "unknown") {
        return unconfirmed("Um envio anterior desta quitação chegou ao servidor, e este não foi registrado. Não foi possível ler o que entrou. Confira de novo antes de receber outra vez.");
      }
      keepAside([]);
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
      return confirm(sent, { otherBody: reason === "duplicate_action", refusal: message });
    }
    return backToForm({ tone: "danger", title: "A quitação não foi registrada", text: message });
  }

  /** Relê a prévia para saber o que aconteceu com um envio sem resposta. */
  async function confirm(
    sent: SentSettlement,
    { otherBody = false, refusal = null, giveUp = null }: { readonly otherBody?: boolean; readonly refusal?: string | null; readonly giveUp?: "change" | "stop" | null } = {},
  ): Promise<void> {
    const { body } = sent;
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
    if (sameDebt && giveUp) return setAside(sent, fresh, giveUp);
    if (sameDebt) {
      return unconfirmed("A resposta não chegou, e o débito continua em aberto. Envie de novo: é o mesmo pedido, e ele não entra duas vezes.", "resend");
    }
    if (body.payment_method === undefined && fresh.kind === "nothing_due") {
      return showClosed("Nada em aberto", "Não há mais nada a acertar neste veículo.", "info");
    }
    // O débito mudou: só o servidor sabe se foi por este envio. O mesmo pedido, com a mesma chave, devolve o registro
    // que já existe, ou é recusado.
    return deliver(sent, true);
  }

  /** O débito inteiro segue em aberto: o envio sem resposta sai da frente, mas a chave dele fica. */
  function setAside(sent: SentSettlement, open: SettlementPreview, next: "change" | "stop"): void {
    // O acerto de valor zero não deixa recibo: não há o que perguntar depois.
    if (sent.body.payment_method !== undefined) keepAside([...aside.current, sent]); // KEEP_KEY
    release();
    patchForm({ paymentMethod: null });
    if (next === "change") {
      setNotice({ tone: "info", title: "Escolha de novo como o pagamento entrou", text: "O envio anterior ficou de lado. Se ele ainda chegar ao servidor, só um dos dois fica registrado." });
      return setPhase({ name: "form" });
    }
    const money = open.kind === "payment" ? `O débito de ${formatMoney(open.amount, open.currency)} continua em aberto.` : "O acerto continua por fazer.";
    setPhase({
      name: "closed",
      notice: { tone: "info", title: "Você desistiu deste envio", text: `${money} Se o pedido antigo ainda chegar ao servidor, a quitação aparece neste veículo. Confira antes de receber de novo.` },
    });
    onChanged(null);
  }

  /** Relê o valor. Se ele mudou desde a última leitura, a tela diz de quanto para quanto. */
  async function load(refreshing = false): Promise<void> {
    if (reading.current) return;
    reading.current = true;
    const before = preview;
    setPhase({ name: "loading" });
    setNotice(null);
    try {
      const fresh = await getSettlementPreview(context, processId);
      if (!alive.current) return;
      applyPreview(fresh);
      const moved = before !== null && before.amount !== fresh.amount;
      if (moved) onChanged(null); // quem abriu relê a guia
      const changed =
        moved && fresh.kind === "payment"
          ? `O valor mudou de ${formatMoney(before.amount, before.currency)} para ${formatMoney(fresh.amount, fresh.currency)}. Confira com quem está pagando.`
          : null;
      if (changed) setNotice({ tone: "warning", title: "O valor mudou", text: changed });
      else if (refreshing && fresh.kind === "payment") setNotice({ tone: "info", title: "Valor atualizado", text: `O total continua em ${formatMoney(fresh.amount, fresh.currency)}. Já pode registrar.` });
      if (aside.current.length > 0) {
        const answer = await askAside(fresh);
        if (answer === "shown" || !alive.current) return;
        const text =
          answer === "unknown"
            ? "Não foi possível conferir agora se ele entrou. Confira os recebimentos antes de receber de novo."
            : "O débito segue em aberto. Se ele ainda chegar ao servidor, só um dos dois fica registrado.";
        setNotice({ tone: answer === "unknown" ? "warning" : "info", title: "Há um envio anterior que você deixou de lado", text: changed ? `${changed} ${text}` : text });
      }
      setPhase({ name: "form" });
    } catch (error) {
      if (alive.current) showLoadError(error);
    } finally {
      reading.current = false;
    }
  }

  async function submit(): Promise<void> {
    if (!preview) return;
    if (inFlight.current) return; // SINGLE_FLIGHT
    // O pedido já enviado se repete igual; um pedido novo só sai de um valor recém-lido, ainda que o computador tenha dormido.
    if (!frozen.current && (stale || readAt === null || Date.now() - readAt >= PREVIEW_MAX_AGE_MS)) return setStale(true); // STALE_NEVER_SENDS
    const sent = frozen.current ?? { body: buildSettlementBody(form, preview), chargeCount: preview.chargeCount }; // SAME_BODY_ON_RETRY
    if (!sent.body.client_action_id) {
      setNotice({ tone: "danger", title: "Nada foi enviado", text: "Este navegador não conseguiu identificar o envio com segurança. Atualize o navegador e tente de novo." });
      return;
    }
    inFlight.current = true;
    setNotice(null);
    setPhase({ name: "sending" });
    try {
      await deliver(sent);
    } finally {
      inFlight.current = false;
    }
  }

  /** Confere no servidor um envio sem resposta. Com `giveUp`, deixa-o de lado se o débito inteiro seguir em aberto. */
  async function check(giveUp: "change" | "stop" | null = null): Promise<void> {
    const sent = frozen.current;
    if (!sent || inFlight.current) return;
    inFlight.current = true;
    try {
      await confirm(sent, { giveUp });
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

  return { preview, stale, phase, notice, remaining, form, patchForm, submit, check, reload: () => load(), refresh: () => load(true) };
}
