import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { uploadAttachment } from "../../attachments/attachments.service";
import { newEntryClientActionId } from "../charges/useEntryComposition";
import type { ReleaseApiContext } from "../release/release.types";
import { attemptsKey, dropAttempt, keepAttempt, type CashAttempt } from "./cash-attempts";
import { registerCashOut, type CashOutBody } from "./cash-page.service";
import type { CashOutAnswer } from "./cash-page.types";

// B-CAIXA-SAIDAS F3 e B-CAIXA-ENTRADA-AVULSA — o envio de despesa, retirada e entrada avulsa. Regras que este arquivo garante:
//   • a chave nasce com a janela e é a MESMA em todo envio dela: dois cliques ou um reenvio dão um lançamento só;
//   • sem uma decisão do servidor, a tela não diz que pagou nem que falhou: o corpo fica preso e só se repete igual,
//     inclusive depois de recarregar a página ou de o caixa trocar (`cash-attempts`), sempre no caixa em que nasceu;
//   • nada é somado aqui.

const SEND_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 60_000;

export type CashOutNotice = { readonly tone: "info" | "warning" | "danger"; readonly title: string; readonly text: string };

function withDeadline<T>(work: Promise<T>, ms = SEND_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(new Error("sem resposta no prazo")), ms);
    work.then(resolve, reject).finally(() => globalThis.clearTimeout(timer));
  });
}

const reasonOf = (error: unknown): string | null => (error instanceof ApiError && error.status < 500 ? (error.reason ?? null) : null);

/** O ato que recebeu a recusa: uma saída, a entrada avulsa, o estorno dela ou a conferência da diferença. */
export type DrawerAct = "out" | "enter" | "undo-enter" | "review";

/** O que a entrada avulsa diz com palavras próprias, ao registrar ou ao estornar. O resto é igual ao das saídas. */
function cashInRefusal(error: unknown, act: DrawerAct): string | null {
  switch (reasonOf(error)) {
    case "cash_in_invalid":
    case "invalid_body_field":
      return "O servidor não aceitou os dados. Confira o valor, o motivo e o nome de quem entregou e envie de novo.";
    case "cash_session_closed":
      return act === "enter" ? "O caixa foi fechado. Nada entrou na gaveta." : null;
    case "cash_in_not_found":
      return "Esta entrada não está mais no seu alcance.";
    case "cash_in_reverse_forbidden":
      return "Só quem registrou esta entrada, ou o gestor, pode estornar.";
    case "already_reversed":
      return "Esta entrada já foi estornada.";
    case "cash_drawer_insufficient":
      return "A gaveta não tem esse valor para devolver. Nada saiu dela.";
    case "entry_reconciled":
      return "Esta entrada já foi conferida com o banco. Desfaça a conciliação no Financeiro antes de estornar.";
    case "cash_in_not_paid":
    case "cash_out_entry_mismatch":
      return "Esta entrada não pode ser estornada por aqui. Peça ao Financeiro.";
    default:
      return null;
  }
}

/** O que a conferência da diferença (F4) diz com palavras próprias: marcar não toca em dinheiro. */
function cashReviewRefusal(error: unknown): string | null {
  switch (reasonOf(error)) {
    case "cash_session_open":
      return "Este caixa ainda está aberto. Feche o caixa antes de conferir a diferença.";
    case "cash_session_without_difference":
      return "Este caixa fechou sem diferença. Não há o que conferir.";
    case "cash_session_already_reviewed":
      return "A diferença deste caixa já foi conferida. A página foi lida de novo.";
    case "cash_session_review_own_close":
      return "Outra pessoa deve conferir este fechamento.";
    case "cash_session_review_note_invalid":
      return "Escreva o que você apurou, com 3 a 500 letras.";
    case "invalid_body_field":
      return "O servidor não aceitou os dados. Confira o que você apurou e envie de novo.";
    default:
      return null;
  }
}

/** Decisão do servidor em frase de quem está no caixa. `null` = ele não disse sim nem não. */
export function cashOutRefusal(error: unknown, act: DrawerAct = "out"): string | null {
  const own = act === "out" ? null : act === "review" ? cashReviewRefusal(error) : cashInRefusal(error, act);
  if (own !== null) return own;
  switch (reasonOf(error)) {
    case "cash_out_invalid":
    case "invalid_body_field":
      return "O servidor não aceitou os dados. Confira o valor e os nomes e envie de novo.";
    case "cash_out_receipt_required":
      return "Anexe a foto do comprovante para pagar";
    case "cash_out_receipt_not_found":
      return "A foto do comprovante não foi encontrada. Anexe de novo.";
    case "cash_out_image_required":
      return "O comprovante precisa ser uma foto. Escolha uma imagem.";
    case "cash_out_insufficient_drawer":
      return "Não há esse valor na gaveta. Confira quanto deve ter e envie outro valor.";
    case "cash_session_closed":
      return "O caixa foi fechado. Nada saiu da gaveta.";
    case "cash_session_not_found":
      return "Este caixa não está mais no seu alcance.";
    case "cash_out_day_changed":
      return "O dia virou durante o envio. Envie de novo.";
    case "cash_out_not_found":
      return "Este pedido não está mais no seu alcance.";
    case "cash_out_not_pending":
      return "Este pedido já foi decidido.";
    case "cash_out_self_approval_forbidden":
      return "Quem pediu não pode autorizar a própria saída. Peça a outro gestor.";
    case "cash_out_reason_invalid":
    case "cash_in_reason_invalid":
      return "Escreva o motivo com 3 a 500 letras.";
    case "cash_out_reverse_forbidden":
      return "Só quem registrou esta saída, ou o gestor, pode estornar.";
    case "already_reversed":
      return "Esta saída já foi estornada.";
    case "cash_out_not_paid":
    case "cash_out_entry_mismatch":
      return "Esta saída não pode ser estornada por aqui. Peça ao Financeiro.";
    case "cash_action_reused":
      return "Este envio já foi usado em outra operação do caixa. Feche esta janela e comece de novo.";
    case "period_closed":
      return "O mês já foi fechado no Financeiro. Peça ao Financeiro para reabrir.";
    case "account_inactive":
      return "A conta deste caixa está desativada. Peça ao Financeiro.";
    case "currency_mismatch":
      return "A conta deste caixa não é em reais. Peça ao Financeiro.";
    case "cash_out_limit_invalid":
      return "O limite vai de R$ 1,00 a R$ 10.000,00.";
    default:
      if (!(error instanceof ApiError)) return null;
      if (error.status === 401) return "A sua sessão terminou. Entre de novo no sistema.";
      return error.status === 403 ? "O seu acesso não inclui esta ação. Peça ao administrador." : null;
  }
}

/** Depois de um envio sem resposta, só um motivo do próprio pagamento prova que ele não entrou (o servidor procura a chave antes). */
const PROVES_NOT_PAID = new Set(["cash_out_invalid", "invalid_body_field", "cash_out_receipt_required", "cash_out_receipt_not_found", "cash_out_insufficient_drawer", "cash_session_closed", "cash_out_day_changed", "cash_in_invalid", "cash_action_reused", "period_closed", "account_inactive", "currency_mismatch"]);

export type CashOutDraft = Omit<CashOutBody, "client_action_id" | "receipt">;

export type CashOutPhase =
  | { readonly name: "form"; /** O último valor que a gaveta não cobriu, segundo o servidor. */ readonly short?: string }
  | { readonly name: "unknown"; readonly body: CashOutBody }
  | { readonly name: "done"; readonly body: CashOutBody; readonly answer: CashOutAnswer; /** Pode ter valido um envio anterior, com outros dados. */ readonly doubt: boolean };

export function useCashOut({ context, userId, origin, stored, onChanged }: {
  readonly context: ReleaseApiContext;
  readonly userId: string | undefined;
  /** O caixa e o tipo desta janela; o envio fica guardado com eles até o servidor decidir. */
  readonly origin: Omit<CashAttempt, "body">;
  /** O envio sem resposta que esta janela veio resolver. */
  readonly stored: CashOutBody | null;
  /** Algo mudou no servidor: `answer` é a decisão, ou `null` quando só vale reler. */
  readonly onChanged: (answer: CashOutAnswer | null) => void;
}) {
  const { cashSessionId, kind } = origin;
  const act: DrawerAct = kind === "supply" ? "enter" : "out";
  const storageKey = attemptsKey(context.tenantId, userId);
  const [actionId] = useState(() => stored?.client_action_id ?? newEntryClientActionId()); // ONE_KEY_PER_WINDOW
  const [phase, setPhase] = useState<CashOutPhase>(stored ? { name: "unknown", body: stored } : { name: "form" });
  const [notice, setNotice] = useState<CashOutNotice | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const lost = useRef<CashOutBody | null>(stored);
  const uploaded = useRef<{ readonly file: File | null; readonly key: string; readonly id: string | null } | null>(stored?.receipt ? { file: null, key: "", id: stored.receipt } : null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function exclusive(work: () => Promise<void>): Promise<void> {
    if (inFlight.current) return; // SINGLE_FLIGHT
    inFlight.current = true;
    setSending(true);
    try {
      await work();
    } finally {
      inFlight.current = false;
      if (alive.current) setSending(false);
    }
  }

  async function deliver(body: CashOutBody): Promise<void> {
    keepAttempt(storageKey, { ...origin, body });
    try {
      const answer = await withDeadline(registerCashOut(context, cashSessionId, body));
      dropAttempt(storageKey, body.client_action_id);
      onChanged(answer);
      if (!alive.current) return;
      setNotice(null);
      setPhase({ name: "done", body, answer, doubt: lost.current !== null && JSON.stringify(lost.current) !== JSON.stringify(body) });
    } catch (error) {
      const text = cashOutRefusal(error, act);
      const decided = text !== null && (lost.current === null || PROVES_NOT_PAID.has(reasonOf(error) ?? ""));
      if (!decided) lost.current = body;
      else dropAttempt(storageKey, body.client_action_id);
      onChanged(null);
      if (!alive.current) return;
      if (!decided) {
        setNotice({ tone: "warning", title: "Ainda sem confirmação", text: `${text ?? "O servidor não respondeu."} Não dá para dizer se o dinheiro ${act === "enter" ? "entrou" : "saiu"}. Envie de novo: a mesma ${act === "enter" ? "entrada" : "saída"} não é registrada duas vezes.` });
        return setPhase({ name: "unknown", body });
      }
      if (reasonOf(error) === "cash_out_receipt_not_found") uploaded.current = null;
      setNotice({ tone: "danger", title: reasonOf(error) === "cash_out_insufficient_drawer" ? "A gaveta não tem esse valor" : "Nada foi registrado", text });
      setPhase({ name: "form", ...(reasonOf(error) === "cash_out_insufficient_drawer" ? { short: body.amount } : {}) });
    }
  }

  /** Guarda a foto antes do pagamento. Repetir a mesma foto usa a mesma chave. Devolve `null` se ela não foi guardada. */
  async function saveReceipt(file: File): Promise<string | null> {
    if (uploaded.current?.file !== file) uploaded.current = { file, key: newEntryClientActionId() ?? "", id: null };
    if (uploaded.current.id) return uploaded.current.id;
    let text = "A foto não foi guardada e nada foi pago. Envie de novo.";
    try {
      const saved = await withDeadline(uploadAttachment(context, "financial_cash_session", cashSessionId, file, uploaded.current.key), UPLOAD_TIMEOUT_MS);
      if (saved?.status === "stored") {
        uploaded.current = { ...uploaded.current, id: saved.id };
        return saved.id;
      }
      if (saved) {
        uploaded.current = null;
        text = "A foto não foi aceita. Escolha outra imagem.";
      }
    } catch (error) {
      text = cashOutRefusal(error) ?? (error instanceof ApiError && (error.status === 413 || error.status === 415) ? "A foto não foi aceita. Escolha uma imagem menor, em JPG ou PNG." : text);
      if (reasonOf(error) === "cash_session_closed") onChanged(null);
    }
    if (alive.current) setNotice({ tone: "danger", title: "Nada foi registrado", text });
    return null;
  }

  const send = (draft: CashOutDraft, file: File | null) =>
    exclusive(async () => {
      if (!actionId) return setNotice({ tone: "danger", title: "Nada foi registrado", text: "Este navegador não conseguiu preparar o envio. Atualize a página e tente de novo." });
      setNotice(null);
      const receipt = file ? await saveReceipt(file) : (uploaded.current?.file === null ? uploaded.current.id : null);
      if (file && receipt === null) return;
      await deliver({ ...draft, ...(receipt ? { receipt } : {}), client_action_id: actionId });
    });
  const resend = () => exclusive(async () => { if (phase.name === "unknown") await deliver(phase.body); });

  return { phase, notice, sending, send, resend, hasStoredReceipt: uploaded.current?.file === null };
}

/** Um ato de gestão (autorizar, recusar, estornar, mudar o limite): um por vez; sem resposta, relê antes de repetir. */
export function useCashAct(onChanged: () => void, act: DrawerAct = "out") {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<CashOutNotice | null>(null);
  const inFlight = useRef(false);
  const run = useCallback(async <T,>(work: () => Promise<T>): Promise<{ readonly data: T } | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      return { data: await withDeadline(work()) };
    } catch (error) {
      const text = cashOutRefusal(error, act);
      setNotice(text !== null
        ? { tone: "danger", title: "Nada mudou", text }
        : { tone: "warning", title: "Ainda sem confirmação", text: "O servidor não respondeu. A página foi lida de novo: confira nela o que ficou registrado antes de repetir." });
      onChanged();
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [onChanged, act]);
  return { busy, notice, run };
}
