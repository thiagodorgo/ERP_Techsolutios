import { Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { DetailProp, StatePanel } from "../../../components/patterns";
import { Alert, Button, Checkbox, Modal, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { formatMoneyInput, parseMoneyInput } from "../../finance/entries/useFinanceActions";
import { localIsoDate } from "../../finance/pages/financeiro.state";
import { formatMoney } from "../charges/charges.adapter";
import { formatDateTime } from "../processes/processes.adapter";
import { getLegacyReview, legacyBillingErrorMessage, LegacyBillingError, registerLegacyCheck } from "./legacy-billing.service";
import type { LegacyBillingApiContext, LegacyCheckBody, LegacyCheckRecord, LegacyCheckResult, LegacyEffect, LegacyEvidence, LegacyEvidenceSignal, LegacyReview } from "./legacy-billing.types";
import { useLegacyReview } from "./useLegacyBilling";

// B-LEG-M03-CONFERENCIA-PERIODO (F3) — "Registrar conferência". Pop-up em paisagem (modelo:
// finance/entries/components/LancamentoAvulsoForm.tsx), com o botão e o que acontece com a saída do veículo sempre à
// vista. Três perguntas, na ordem do papel: o que o recibo antigo mostra; o que ficou sem receber; o motivo, quando
// precisa. Nada vem marcado, salvo com resumo do sistema antigo (F8): aí a janela abre com a sugestão do servidor e as
// cobranças já escritas, e quem grava é sempre o clique da pessoa. O valor que o ERP vai cobrar é sempre o do servidor.
// Gravação: envia o registro que a pessoa leu (duas pessoas ao mesmo tempo → aviso, sem reenvio) e, sem resposta, relê
// antes de dizer se gravou.

type Choice = "through" | "nothing" | "divergent";
type Answer = "none" | "posted";
type CatalogServices = readonly { readonly id: string; readonly name: string }[];
type NewItem = { readonly key: number; readonly kind: "REMOVAL" | "ADDITIONAL" | null; readonly description: string; readonly amountText: string; readonly confirmed?: CatalogServices };
type Phase = "editing" | "sending" | "checking" | "unknown" | "saved";
type ReviewOf = { readonly processId: string; readonly review: LegacyReview };
type Notice = { readonly tone: "info" | "warning" | "danger"; readonly forbidden?: boolean; readonly title: string; readonly text: string };

export const NOTE_MAX = 500;
const DESCRIPTION_MAX = 200;
const NO_ITEMS: readonly NewItem[] = [];

/** O que o resumo põe na janela. `choice` e `answer` só vêm preenchidos quando o servidor sugere. */
type Prefill = {
  readonly choice: Choice | null;
  readonly answer: Answer | null;
  /** Cobranças em aberto no antigo que ainda não estão no ERP. */
  readonly lines: readonly NewItem[];
  /** As que a janela escreve: nenhuma quando o perfil não lança cobrança nova. */
  readonly written: readonly NewItem[];
  /** Já lançadas no ERP: a pessoa marca na lista, a janela não escreve de novo. */
  readonly posted: readonly string[];
  readonly free: readonly string[];
};
const EMPTY_PREFILL: Prefill = { choice: null, answer: null, lines: NO_ITEMS, written: NO_ITEMS, posted: [], free: [] };

const SIGNAL_TEXT: Readonly<Record<LegacyEvidenceSignal, string>> = {
  paid_date: "data de pagamento",
  title_settled: "conta quitada",
  gateway_paid: "cobrança autorizada",
  invoice: "nota emitida",
};
const joinAnd = (parts: readonly string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} e ${parts[parts.length - 1]}`);

/** O que o resumo diz, em uma linha. */
export function describeEvidence(evidence: LegacyEvidence): string {
  if (evidence.settledAmount !== undefined) {
    return `Valor cobrado e recebido no sistema antigo: ${formatMoney(evidence.settledAmount)}. Confira no recibo até que dia foi pago.`;
  }
  if (evidence.signals.length > 0) return `Há sinal de recebimento no sistema antigo: ${joinAnd(evidence.signals.map((signal) => SIGNAL_TEXT[signal]))}. Confira no recibo até que dia foi pago.`;
  if (evidence.frozenUnpaid || evidence.openCharge) {
    const found = [evidence.frozenUnpaid ? "valor travado" : null, evidence.openCharge ? "conta ou cobrança a conferir" : null].filter((part): part is string => part !== null);
    return `O sistema antigo tem ${joinAnd(found)}. Confira no recibo antes de responder.`;
  }
  return "Sem data de pagamento, conta quitada, cobrança autorizada nem nota.";
}

/** O que mudou no resumo desde a conferência ou desde uma carga anterior. */
export function EvidenceReviewAlert({ review }: { readonly review: LegacyReview["evidenceReview"] }) {
  if (!review) return null;
  const { previousSettledAmount, largerProof } = review;
  return (
    <Alert tone="warning" title="Conferência precisa de revisão">
      {previousSettledAmount !== undefined ? <>Valor no resumo quando a conferência foi registrada: {formatMoney(previousSettledAmount)}. </> : null}
      {largerProof ? (
        <>
          Uma carga anterior mostrava pagamento até {formatDay(largerProof.billedThrough)}, no valor de {formatMoney(largerProof.settledAmount)}, e o
          resumo atual mostra menos. Os dias já pagos não voltam a ser cobrados enquanto ninguém registrar a diferença.
        </>
      ) : null}
    </Alert>
  );
}

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Do resumo para a janela. Com sinal, valor travado, cobrança a conferir ou registro anterior, nada é escrito. */
export function prefillFrom(review: LegacyReview, nextKey: () => number): Prefill {
  const { evidence } = review;
  if (!evidence || review.current !== null || evidence.signals.length > 0 || evidence.frozenUnpaid || evidence.openCharge) return EMPTY_PREFILL; // LEGACY_PREFILL_SIGNAL
  const standing = review.charges.filter((charge) => Number(charge.netAmount) > 0);
  const lines: NewItem[] = [];
  const posted: string[] = [];
  const free: string[] = [];
  for (const item of evidence.items) {
    if (item.kind === "DAILY") continue;
    if (item.amount !== null && Number(item.amount) <= 0) free.push(item.description);
    else if (standing.some((charge) => (item.kind === "REMOVAL" && charge.kind === "REMOVAL") || sameText(charge.description, item.description))) posted.push(item.description);
    else lines.push({ key: nextKey(), kind: item.kind, description: item.description.slice(0, DESCRIPTION_MAX), amountText: item.amount === null ? "" : formatMoneyInput(Number(item.amount)) });
  }
  const suggested = review.suggestion === "nothing_received";
  // Resumo sem cobrança não prova que o reboque foi recebido: essa resposta continua com a pessoa.
  return { choice: suggested ? "nothing" : null, answer: suggested && lines.length + posted.length > 0 ? "posted" : null, lines, written: review.canPostNewItems ? lines : NO_ITEMS, posted, free };
}


/** "2026-06-14" → "14/06/2026". Dia civil: nunca passa por fuso. */
export function formatDay(day: string | null): string {
  if (!day) return "—";
  const [year, month, date] = day.split("-");
  return `${date}/${month}/${year}`;
}

export function plural(value: number, one: string, many: string): string {
  return `${value} ${value === 1 ? one : many}`;
}

export function describeRecord(record: LegacyCheckRecord): string {
  if (record.status === "divergent") return "Divergente";
  return record.billedThrough ? `Conferido até ${formatDay(record.billedThrough)}` : "Conferido: o antigo não cobrou nada";
}

export function describeOther(record: LegacyCheckRecord): string | null {
  if (record.status === "divergent") return null;
  if (record.otherCharges === "none") return "nenhuma outra cobrança em aberto";
  if (record.otherCharges === "posted") return "com outras cobranças em aberto, lançadas no ERP";
  return "sem resposta sobre as outras cobranças";
}

export function recordSignature(record: LegacyCheckRecord): string {
  const who = record.checkedByName ? `por ${record.checkedByName}` : null;
  const when = record.checkedAt ? `em ${formatDateTime(record.checkedAt)}` : null;
  return [who, when].filter(Boolean).join(" ");
}

/** A data de pagamento do antigo, ou por que ela não serve. */
export function describePaidOn(review: Pick<LegacyReview, "paidOn" | "paidOnIssue">, absent: string): string {
  if (review.paidOnIssue === "invalid") return "A data de pagamento do sistema antigo é inválida";
  if (review.paidOnIssue === "future") return "A data de pagamento do sistema antigo está no futuro";
  return review.paidOn ? formatDay(review.paidOn) : absent;
}

/** Pagou tudo no antigo. Com cobrança nova em aberto no ERP, nunca diz que não há nada a cobrar. */
function PaidStopText({ stopDay, paidOn, openAmount }: { readonly stopDay: string; readonly paidOn: string | null; readonly openAmount: string | null }) {
  const paidDay = paidOn ?? stopDay;
  const billedLater = stopDay > paidDay;
  const paid = `Quitado no sistema antigo em ${formatDay(paidDay)}`;
  if (openAmount !== null && Number(openAmount) > 0) {
    return (
      <p className="conferencia-periodo__texto">
        <strong>{billedLater ? `${paid}, com diárias pagas até ${formatDay(stopDay)}.` : `${paid}.`}</strong> A diária parou. Há {formatMoney(openAmount)} em aberto neste processo.
      </p>
    );
  }
  return (
    <p className="conferencia-periodo__texto">
      {billedLater ? `${paid}, com diárias pagas até ${formatDay(stopDay)}. Não há nada a cobrar.` : `${paid}. A diária parou nesse dia: não há nada a cobrar.`}
    </p>
  );
}

/** O que o ERP vai cobrar, com os números do servidor. */
export function EffectSummary({ effect, paidOn, prepaid = false }: { readonly effect: LegacyEffect | null; readonly paidOn: string | null; readonly prepaid?: boolean }) {
  if (!effect) return <p className="conferencia-periodo__ajuda">O sistema não informou o que será cobrado.</p>;
  if (effect.settledDays.length > 0) {
    return (
      <p style={{ margin: 0, color: "var(--ps-perigo)" }}>
        <strong>Estes dias já foram pagos no ERP: {effect.settledDays.map(formatDay).join(", ")}.</strong> Faça a devolução pelo financeiro e registre. A conferência atual continua valendo.
      </p>
    );
  }
  const reversal =
    effect.reversedDailies > 0 ? (
      <p style={{ margin: "var(--space-4) 0 0" }}>{plural(effect.reversedDailies, "diária já lançada no ERP será estornada", "diárias já lançadas no ERP serão estornadas")}.</p>
    ) : null;
  if (effect.paidStopDay) {
    return (
      <>
        <PaidStopText stopDay={effect.paidStopDay} paidOn={paidOn} openAmount={effect.openAmount} />
        {reversal}
      </>
    );
  }
  const from = effect.firstErpDay ? ` a partir de ${formatDay(effect.firstErpDay)}` : "";
  return (
    <>
      {effect.blocked ? (
        <p style={{ margin: 0, color: "var(--ps-perigo)" }}>
          <strong>Falta tarifa vigente na data de entrada.</strong> Sem ela o ERP não lança as diárias e o veículo não sai. Avise quem cuida da tabela de preços.
        </p>
      ) : prepaid && effect.firstErpDay ? (
        <p className="conferencia-periodo__texto">
          <strong>Pagamento adiantado:</strong> o ERP volta a cobrar em {formatDay(effect.firstErpDay)}.
        </p>
      ) : effect.dailies > 0 ? (
        <p className="conferencia-periodo__texto">
          O ERP cobra{from}:{" "}
          <strong>
            {plural(effect.dailies, "diária", "diárias")}
            {effect.total ? `, ${formatMoney(effect.total)}` : ""}
          </strong>{" "}
          até hoje{effect.unitAmount ? ` (${formatMoney(effect.unitAmount)} cada)` : ""}.
        </p>
      ) : effect.stopBlockedByOpenCharges ? null : (
        <p className="conferencia-periodo__texto">
          <strong>Nenhuma diária do ERP a cobrar até hoje.</strong>
        </p>
      )}
      {effect.stopBlockedByOpenCharges ? (
        <p style={{ margin: "var(--space-4) 0 0" }}>Há {formatMoney(effect.openAmount ?? "0")} em aberto neste processo. A diária continua até a quitação.</p>
      ) : null}
      {reversal}
      {effect.capRemaining === 0 ? <p style={{ margin: "var(--space-4) 0 0" }}>O limite de diárias deste veículo já foi atingido.</p> : null}
    </>
  );
}

function Option({
  name,
  value,
  checked,
  disabled,
  onSelect,
  title,
  children,
}: {
  readonly name: string;
  readonly value: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <label
      style={{
        display: "flex",
        gap: "var(--space-10)",
        alignItems: "flex-start",
        minHeight: 44,
        padding: "var(--space-10) var(--space-12)",
        borderRadius: "var(--radius-8)",
        border: `1px solid ${checked ? "var(--color-status-info)" : "var(--border-subtle)"}`,
        background: checked ? "var(--surface-panel-muted)" : "var(--surface-panel)",
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <input type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={onSelect} style={{ marginTop: 3 }} />
      <span>
        <strong style={{ fontSize: "var(--text-sm)", color: "var(--text-strong)" }}>{title}</strong>
        {children ? <span className="conferencia-periodo__ajuda" style={{ display: "block" }}>{children}</span> : null}
      </span>
    </label>
  );
}

const sameServices = (a: CatalogServices, b: CatalogServices) => a.length === b.length && a.every((service) => b.some((other) => other.id === service.id && other.name === service.name));

const chargeKey = (kind: string, description: string, amount: string) => `${kind}|${description.trim()}|${Math.round(Number(amount) * 100)}`;

/**
 * O registro atual é PROVADAMENTE o do nosso envio? Só então a tela afirma que gravou. Exige o registro seguinte ao que
 * a pessoa leu, com a mesma situação, dia, resposta e motivo, no nome dela, e exatamente as cobranças digitadas entre as
 * que surgiram desde o envio. Cobrança só marcada na lista não volta na revisão: não há prova.
 */
export function isOwnRecord(sent: LegacyCheckBody, chargesBefore: ReadonlySet<string>, userName: string | null, latest: LegacyReview): boolean {
  const { current } = latest;
  if (!current || !userName || current.checkedByName !== userName) return false;
  if (current.id === sent.expected_check_id || (latest.history[1]?.id ?? null) !== sent.expected_check_id) return false;
  const other = sent.other_charges ?? null;
  if (current.status !== sent.status || current.billedThrough !== sent.legacy_billed_through || current.note !== sent.note) return false;
  if (current.otherCharges !== (other?.answer ?? null)) return false;
  if (!other || other.answer === "none") return true;
  if (other.existing_charge_ids.length > 0) return false;
  const added = latest.charges.filter((charge) => !chargesBefore.has(charge.id)).map((charge) => chargeKey(charge.kind, charge.description, charge.netAmount));
  const typed = other.new_items.map((item) => chargeKey(item.kind, item.description, item.amount));
  return added.sort().join("\n") === typed.sort().join("\n");
}

type ModalProps = {
  readonly processId: string;
  readonly vehicleLabel: string;
  readonly yardName?: string | null;
  readonly enteredAt: string | null;
  readonly context: LegacyBillingApiContext;
  /** Só fora do dossiê: o atalho para seguir com a saída depois de conferir. */
  readonly dossierPath?: string;
  readonly onSaved: () => void;
  readonly onClose: () => void;
};

export function ConferenciaPeriodoModal(props: ModalProps) {
  // Uma janela por veículo: trocar de veículo começa em branco, mesmo que quem a monta não a feche.
  return <JanelaDoVeiculo key={props.processId} {...props} />; // LEGACY_CHECK_MODAL_KEY
}

function JanelaDoVeiculo({
  processId,
  vehicleLabel,
  yardName,
  enteredAt,
  context,
  dossierPath,
  onSaved,
  onClose,
}: ModalProps) {
  const { session } = useAuth();
  const userName = session?.user?.name ?? null;
  const first = useLegacyReview(context, processId, null);
  // Depois de um conflito ou de uma resposta perdida, vale a releitura.
  const [reread, setReread] = useState<ReviewOf | null>(null);
  // O registro lido fica: atualizar o contexto da sessão no meio do preenchimento não apaga o formulário.
  const [loaded, setLoaded] = useState<ReviewOf | null>(null);
  const firstReview = first.state.status === "ready" ? first.state.review : null;
  // Só vale a revisão DESTE veículo: o que foi lido de outro nunca chega ao formulário nem ao envio.
  const own = [reread, loaded].find((read) => read?.processId === processId);
  const review = own?.review ?? firstReview;
  // O servidor diz quem pode lançar cobrança nova com valor digitado (charging:create + organização inteira).
  const canCreateCharge = review?.canPostNewItems ?? false; // LEGACY_CHECK_CAN_POST

  const [choice, setChoice] = useState<Choice | null>(null);
  const [day, setDay] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [items, setItems] = useState<readonly NewItem[]>([]);
  const [reviewedItems, setReviewedItems] = useState<readonly NewItem[] | null>(null);
  const [typedReviewOpen, setTypedReviewOpen] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<Phase>("editing");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [result, setResult] = useState<LegacyCheckResult | null>(null);
  const [saved, setSaved] = useState<LegacyCheckRecord | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [prefill, setPrefill] = useState<Prefill>(EMPTY_PREFILL);
  // Os serviços do catálogo sobre os quais o servidor perguntou. Vale para todas as cobranças digitadas, numa pergunta só.
  const [asked, setAsked] = useState<CatalogServices | null>(null);
  const [reviewInputs, setReviewInputs] = useState(false);
  const reviewInputsId = useId();
  const mixedQuestion = Boolean(asked && items.length > 0);
  const [readVersion, setReadVersion] = useState(0);
  const busy = useRef(false);
  const lastSent = useRef<LegacyCheckBody | null>(null);
  const chargesBefore = useRef<ReadonlySet<string>>(new Set());
  // Algum envio desta janela ficou sem resposta: um registro novo pode ser o nosso.
  const lostReply = useRef(false);
  const nextKey = useRef(1);
  const summaryKeys = useRef<ReadonlySet<number>>(new Set());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Escreve na janela o que o resumo traz. `fresh` = primeira leitura; depois de mudança, a pessoa responde de novo. */
  const applyEvidence = useCallback((source: LegacyReview, fresh: boolean) => {
    const next = prefillFrom(source, () => nextKey.current++);
    const old = summaryKeys.current;
    summaryKeys.current = new Set(next.written.map((line) => line.key));
    setPrefill(fresh ? next : { ...next, choice: null, answer: null });
    // O que a pessoa digitou por conta própria fica; o que veio do resumo anterior sai.
    setItems((current) => (fresh ? next.written : [...next.written, ...current.filter((item) => !old.has(item.key))]));
    setChoice(fresh ? next.choice : null);
    setAnswer(fresh ? next.answer : null);
  }, []);
  useEffect(() => {
    if (!firstReview || loaded?.processId === processId) return;
    setLoaded({ processId, review: firstReview });
    applyEvidence(firstReview, true);
  }, [applyEvidence, firstReview, loaded, processId]);

  const today = review?.today ?? localIsoDate();
  const validDay = /^\d{4}-\d{2}-\d{2}$/.test(day) && Number(day.slice(0, 4)) >= 1990;
  const beforeEntry = validDay && Boolean(review?.entryDay) && day < (review?.entryDay ?? "");
  const prepaid = choice === "through" && validDay && day > today;
  // O efeito do dia escolhido vem do servidor; sem escolha (ou divergente) não há o que calcular.
  const wantsEffect = choice === "nothing" || (choice === "through" && validDay && !beforeEntry);
  const effectRead = useLegacyReview(context, review && wantsEffect ? processId : null, choice === "through" ? day : null, readVersion, choice === "divergent" ? null : answer);
  const effect = effectRead.state.status === "ready" ? effectRead.state.review.effect : null;

  const correcting = review !== null && review.current !== null;
  const locked = phase !== "editing";
  const charges = (review?.charges ?? []).filter((charge) => Number(charge.netAmount) > 0);
  const removalPosted = charges.some((charge) => charge.kind === "REMOVAL");
  // Cobrança do resumo que ficou de fora: só com motivo (é dinheiro que o antigo não recebeu).
  const removed = answer === null || choice === "divergent" ? [] : prefill.lines.filter((line) => answer === "none" || !items.some((item) => item.key === line.key));
  // Reconhecer menos dias do que uma carga anterior comprovava exige motivo (o servidor recusa sem ele).
  const largerProof = review?.evidenceReview?.largerProof;
  const dropsProof = largerProof !== undefined && (choice === "nothing" || (choice === "through" && validDay && day < largerProof.billedThrough)); // LEGACY_LARGER_PROOF_NOTE
  const noteRequired = choice === "divergent" || correcting || prepaid || dropsProof || removed.length > 0; // LEGACY_PREFILL_REMOVED
  const dirty = choice !== prefill.choice || answer !== prefill.answer || note.trim() !== "" || (items !== prefill.written && items.length + prefill.written.length > 0);
  const suggested = prefill.choice !== null;
  const compareTypedItems = !asked && choice !== "divergent" && answer === "posted" && items.length > 1;
  const typedQuestion = typedReviewOpen && compareTypedItems;

  function missing(): string | null {
    if (!choice) return "escolher o que o recibo antigo mostra.";
    if (choice === "through" && !validDay) return "informar o último dia cobrado e recebido.";
    if (choice === "through" && beforeEntry) return "corrigir o dia: ele não pode ser antes da entrada do veículo.";
    if (choice !== "divergent") {
      if (effectRead.state.status === "loading") return "o cálculo do que o ERP vai cobrar.";
      if (effectRead.state.status === "error" || !effect) return "o cálculo do ERP para este dia.";
      if (effect.settledDays.length > 0) return "a devolução dos dias pagos duas vezes.";
      if (!answer) return "responder se ficou alguma cobrança sem receber.";
      if (answer === "posted") {
        if (items.length === 0 && picked.size === 0) return "lançar ou marcar ao menos uma cobrança em aberto.";
        if (items.some((item) => item.kind === null)) return "escolher o tipo de cada cobrança: reboque ou outra.";
        if (items.some((item) => !item.description.trim() || !(parseMoneyInput(item.amountText) > 0))) return "preencher a descrição e o valor da cobrança nova.";
        if (items.filter((item) => item.kind === "REMOVAL").length > 1) return "deixar um reboque só. Para o segundo, use Outra cobrança.";
        if (asked && items.some((item) => !item.confirmed)) return "responder, para cada cobrança digitada, se é de outro serviço.";
        if (typedQuestion && reviewedItems !== items) return "confirmar que as cobranças digitadas são de serviços diferentes.";
        if (new Set(items.map((item) => item.description.trim().toLowerCase())).size !== items.length) return "descrever cada cobrança nova de um jeito diferente.";
      }
    }
    if (noteRequired && !note.trim()) return removed.length > 0 ? `escrever por que ${joinAnd(removed.map((line) => line.description))} não será cobrado.` : "escrever o motivo.";
    return null;
  }
  const pendingStep = missing();

  const close = useCallback(() => {
    if (busy.current) return;
    if (phase === "editing" && dirty) setConfirmDiscard(true);
    else onClose();
  }, [dirty, onClose, phase]);

  useEffect(() => {
    const onKey = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  function buildBody(review: LegacyReview): LegacyCheckBody {
    const confirmed = choice !== "divergent";
    const posted = answer === "posted";
    return {
      status: confirmed ? "confirmed" : "divergent",
      legacy_billed_through: choice === "through" ? day : null,
      nothing_billed: choice === "nothing",
      prepaid,
      ...(confirmed
        ? {
            other_charges: {
              answer: posted ? "posted" : "none",
              new_items: posted ? items.map((item) => ({ kind: item.kind as NonNullable<NewItem["kind"]>, description: item.description.trim(), amount: parseMoneyInput(item.amountText).toFixed(2), ...(item.confirmed ? { distinct_from_catalog: true as const, confirmed_catalog_services: item.confirmed } : {}) })) : [],
              existing_charge_ids: posted ? [...picked] : [],
            },
          }
        : {}),
      note: note.trim() || null,
      // O registro que a pessoa leu: se mudou no servidor, ele recusa e nada é gravado por cima.
      expected_check_id: review.current?.id ?? null, // LEGACY_CHECK_STALE
      // O resumo que estava na tela: se a carga o trocou, o servidor recusa.
      evidence_hash: review.evidence?.hash, // LEGACY_CHECK_EVIDENCE_SENT
    };
  }

  /** Relê o registro. `lost` = a resposta do envio se perdeu, então o registro novo pode ser o nosso. */
  async function reconcile(lost: boolean): Promise<void> {
    const sent = lastSent.current;
    if (lost) lostReply.current = true;
    setPhase("checking");
    try {
      const latest = await getLegacyReview(context, processId, null);
      if (!alive.current) return;
      setReread({ processId, review: latest });
      setReadVersion((value) => value + 1);
      setPicked((current) => new Set([...current].filter((id) => latest.charges.some((charge) => charge.id === id))));
      if (lostReply.current && sent && isOwnRecord(sent, chargesBefore.current, userName, latest)) {
        setSaved(latest.current);
        // O que a resposta perdida diria: sem tarifa, a conferência está gravada e as diárias não.
        setResult({ reversedDailies: 0, postedDailies: 0, postingBlocked: sent.status === "confirmed" && latest.effect?.blocked === true && !effect?.paidStopDay });
        setNotice(null);
        setPhase("saved");
        onSaved();
        return;
      }
      setPhase("editing");
      // O que está na tela veio do resumo que a pessoa leu. Se ele mudou, nada fica respondido e nada é reenviado.
      const evidenceChanged = (latest.evidence?.hash ?? null) !== (review?.evidence?.hash ?? null);
      if (evidenceChanged) applyEvidence(latest, false); // LEGACY_PREFILL_CHANGED
      if (evidenceChanged && (latest.current?.id ?? null) === (sent?.expected_check_id ?? null)) {
        setNotice({ tone: "warning", title: "O resumo do sistema antigo mudou", text: "A conferência não consta no sistema. Confira os dados atuais, responda de novo e confirme." });
      } else if (sent && lostReply.current && (latest.current?.id ?? null) !== sent.expected_check_id) {
        setNotice({
          tone: "warning",
          title: "Não dá para confirmar se o seu envio entrou",
          text: `Há um registro novo neste veículo e ele pode não ser o seu. ${evidenceChanged ? "O resumo do sistema antigo também mudou: responda de novo." : "O que você preencheu continua aqui."} Compare com o registro atual e com as cobranças abaixo. Se faltar algo, escreva o motivo e use Corrigir conferência.`,
        });
        onSaved();
      } else if (sent && (latest.current?.id ?? null) !== sent.expected_check_id) {
        setNotice({
          tone: "warning",
          title: "Outra pessoa registrou esta conferência agora",
          text: "O que você preencheu não foi gravado. Veja abaixo o registro atual. Se estiver certo, cancele. Para mudar, escreva o motivo e use Corrigir conferência.",
        });
        onSaved();
      } else if (lost) {
        setNotice({
          tone: "warning",
          title: "O registro ainda não aparece",
          text: "A conexão falhou e a conferência não consta no sistema. O que você preencheu continua aqui. Pode registrar de novo: o sistema não grava duas vezes.",
        });
      }
    } catch {
      if (!alive.current) return;
      setPhase("unknown");
      setNotice({
        tone: "warning",
        title: lost ? "Ainda não sabemos se gravou" : "Os dados deste veículo mudaram",
        text: "A conexão falhou. O que você preencheu continua aqui. Quando a conexão voltar, use Verificar o registro.",
      });
    } finally {
      busy.current = false;
    }
  }

  async function submit(): Promise<void> {
    if (busy.current || phase !== "editing" || !review || pendingStep !== null) return;
    busy.current = true;
    if (compareTypedItems && !typedReviewOpen) {
      busy.current = false;
      setReviewInputs(false);
      setTypedReviewOpen(true);
      return;
    }
    const body = buildBody(review);
    lastSent.current = body;
    chargesBefore.current = new Set(review.charges.map((charge) => charge.id));
    setPhase("sending");
    setNotice(null);
    setConfirmDiscard(false);
    try {
      const outcome = await registerLegacyCheck(context, processId, body);
      busy.current = false;
      onSaved();
      if (!alive.current) return;
      setResult(outcome);
      setSaved({
        id: "",
        status: body.status,
        billedThrough: body.legacy_billed_through,
        otherCharges: body.other_charges?.answer ?? null,
        note: body.note,
        checkedAt: null,
        checkedByName: null,
      });
      setPhase("saved");
    } catch (error) {
      if (!alive.current) {
        busy.current = false;
        return;
      }
      const failure = error instanceof LegacyBillingError ? error : new LegacyBillingError(0, null, true);
      if (failure.outcomeUnknown) {
        await reconcile(true);
        return;
      }
      const mixed = failure.mixedCharge;
      if (mixed && items.length > 0) {
        // Lista diferente da que a pessoa leu: nenhuma resposta antiga continua marcada.
        if (!asked || !sameServices(asked, mixed.catalogServices)) setItems((current) => current.map((item) => ({ ...item, confirmed: undefined })));
        setAsked(mixed.catalogServices);
        setReviewInputs(false);
        setNotice({ tone: "warning", title: "Falta confirmar as cobranças digitadas", text: "Compare as cobranças abaixo antes de confirmar." });
        busy.current = false;
        setPhase("editing");
        return;
      }
      setNotice({ tone: "danger", forbidden: failure.status === 403, title: "A conferência não foi registrada", text: failure.message });
      if (failure.status === 409) {
        await reconcile(false);
        return;
      }
      busy.current = false;
      setPhase("editing");
    }
  }

  function verify() {
    if (busy.current) return;
    busy.current = true;
    void reconcile(true);
  }

  // Mudar a descrição ou o tipo muda o serviço: a confirmação anterior daquele item deixa de valer.
  const patchItem = (key: number, patch: Partial<NewItem>) => {
    const renamed = patch.description !== undefined || patch.kind !== undefined;
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...(renamed ? { confirmed: undefined } : {}), ...patch } : item)));
  };

  function addItem() {
    const removalTaken = removalPosted || items.some((item) => item.kind === "REMOVAL");
    const item: NewItem = { key: nextKey.current, kind: removalTaken ? "ADDITIONAL" : "REMOVAL", description: removalTaken ? "" : "Reboque", amountText: "" };
    nextKey.current += 1;
    setItems((current) => [...current, item]);
  }

  const removeItem = (key: number) => setItems((current) => current.filter((other) => other.key !== key));

  function chooseAnswer(next: Answer) {
    setAnswer(next);
    if (next === "posted" && items.length === 0 && charges.length === 0 && canCreateCharge) addItem();
  }

  const blockedSubmit = locked || pendingStep !== null;
  /** O que acontece com a saída do veículo, sempre à vista ao lado do botão. */
  function exitText(): string {
    if (phase === "unknown") return "Só dá para seguir com a saída depois de verificar o registro.";
    if (review?.evidenceReview && review.current?.status === "confirmed") {
      if (choice === "divergent") return "Se você registrar uma divergência, a saída ficará bloqueada até a correção.";
      if (!choice || !answer) return "A conferência atual continua valendo enquanto você revisa o novo valor.";
    }
    if (choice === "divergent") return "A saída do veículo continua bloqueada até alguém corrigir a conferência.";
    if (effect && effect.settledDays.length > 0) return "Com este dia, a conferência só pode ser registrada depois da devolução.";
    if (!choice || !answer) return "A saída do veículo fica bloqueada até a conferência ser registrada.";
    if (effect?.blocked) return "A saída só abre depois que a tarifa for cadastrada e os débitos forem quitados.";
    if (answer === "posted") return "A saída só abre depois de quitar as cobranças em aberto e as diárias do ERP, se houver.";
    return "Depois de registrar, a conferência não bloqueia mais a saída. Seguem a quitação e a autorização de sempre.";
  }

  const title = correcting ? "Corrigir conferência" : "Registrar conferência";
  const primaryLabel = phase === "sending" ? "Registrando…" : phase === "checking" ? "Verificando…" : suggested ? "Confirmar conferência" : title;
  const nothingTitle = suggested || prefill.lines.length > 0 ? "O antigo não recebeu nada" : "O antigo não cobrou nada";

  return (
    <Modal title={phase === "saved" ? "Conferência registrada" : title} open onClose={close} size="lg">
      <div className="conferencia-periodo__resumo">
        <strong style={{ color: "var(--text-strong)" }}>{vehicleLabel}</strong>
        {yardName ? <DetailProp label="Pátio">{yardName}</DetailProp> : null}
        <DetailProp label="Entrada">{review?.entryDay ? formatDay(review.entryDay) : enteredAt ? new Date(enteredAt).toLocaleDateString("pt-BR") : "sem data"}</DetailProp>
        {review ? <DetailProp label="Pagamento no sistema antigo">{describePaidOn(review, "não consta")}</DetailProp> : null}
      </div>

      {phase === "saved" ? (
        <SavedPanel record={saved} result={result} dossierPath={dossierPath} onClose={onClose} />
      ) : !review && first.state.status === "error" ? (
        <Alert title="Não foi possível carregar a conferência" tone="warning">
          {first.state.message}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={first.retry}>
            Tentar novamente
          </Button>
        </Alert>
      ) : !review ? (
        <Skeleton lines={7} />
      ) : review.blockedReason && phase === "editing" ? (
        <div style={{ display: "grid", gap: "var(--space-12)" }}>
          <Alert title="Não dá para registrar agora" tone="warning">
            {legacyBillingErrorMessage(review.blockedReason, 409)}
          </Alert>
          <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="pat-btn pat-btn--primary" onClick={onClose}>
              Fechar
            </button>
          </div>
        </div>
      ) : (
        <form
          aria-label={title}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {notice?.forbidden ? (
            <StatePanel embedded tone="forbidden" title="Acesso não permitido" detail={notice.text} />
          ) : notice ? (
            <div role="alert" style={{ marginBottom: "var(--space-12)" }}>
              <Alert title={notice.title} tone={notice.tone}>
                {notice.text}
              </Alert>
            </div>
          ) : null}
          {review.current ? (
            <p className="conferencia-periodo__quadro" style={{ margin: "0 0 var(--space-12)" }} data-registro-atual="">
              Registro atual: <strong>{describeRecord(review.current)}</strong>
              {describeOther(review.current) ? `, ${describeOther(review.current)}` : ""}
              {recordSignature(review.current) ? `, ${recordSignature(review.current)}` : ""}.{review.current.note ? ` Motivo: ${review.current.note}` : ""}
              {charges.length > 0 ? ` Cobranças no ERP: ${charges.map((charge) => `${charge.description} ${formatMoney(charge.netAmount)}`).join(", ")}.` : ""}
            </p>
          ) : null}

          {review.evidenceReview ? (
            <div style={{ marginBottom: "var(--space-12)" }}>
              <EvidenceReviewAlert review={review.evidenceReview} />
            </div>
          ) : null}

          {review.evidence ? (
            <p className="conferencia-periodo__quadro" style={{ margin: "0 0 var(--space-12)" }} data-resumo-antigo="">
              {suggested ? <strong>Sugestão: nada recebido no antigo. </strong> : null}
              {describeEvidence(review.evidence)}
            </p>
          ) : null}

          {mixedQuestion || typedQuestion ? (
            <button type="button" className="pat-btn" aria-expanded={reviewInputs} aria-controls={reviewInputsId}
              onClick={() => setReviewInputs((current) => !current)}>
              {reviewInputs ? "Ocultar dados da conferência" : "Revisar dados da conferência"}
            </button>
          ) : null}
          <div id={reviewInputsId} className="conferencia-periodo__colunas" data-conferencia-campos="" style={(mixedQuestion || typedQuestion) && !reviewInputs ? { display: "none" } : undefined}>
            <div className="conferencia-periodo__coluna">
              <fieldset className="conferencia-periodo__pergunta" disabled={locked}>
                <legend className="conferencia-periodo__pergunta-titulo">1. O que o recibo antigo mostra?</legend>
                <Option name="situacao" value="through" title="Conferido até um dia" checked={choice === "through"} disabled={locked} onSelect={() => setChoice("through")}>
                  O antigo cobrou diárias e recebeu.
                </Option>
                {choice === "through" ? (
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", gap: "var(--space-6) var(--space-12)", paddingLeft: "var(--space-12)" }}>
                    <label className="ui-field">
                      <span>Último dia cobrado e recebido</span>
                      <input
                        className="ui-input"
                        type="date"
                        name="ultimo-dia"
                        value={day}
                        disabled={locked}
                        onChange={(event) => setDay(event.target.value)}
                        aria-describedby="ajuda-ultimo-dia"
                        style={{ width: 190 }}
                      />
                    </label>
                    <p id="ajuda-ultimo-dia" className="conferencia-periodo__ajuda" style={{ flex: "1 1 190px" }}>
                      Não é a data do pagamento. Quem pagou em 15/06, em geral, foi cobrado até 14/06.
                    </p>
                  </div>
                ) : null}
                <Option name="situacao" value="nothing" title={nothingTitle} checked={choice === "nothing"} disabled={locked} onSelect={() => setChoice("nothing")}>
                  Nenhuma diária recebida. O ERP cobra desde a entrada.
                </Option>
                <Option name="situacao" value="divergent" title="Divergente" checked={choice === "divergent"} disabled={locked} onSelect={() => setChoice("divergent")}>
                  O recibo não bate, está ilegível ou o pagamento foi parcial.
                </Option>
              </fieldset>

              {wantsEffect ? (
                <div className="conferencia-periodo__quadro" role="status" data-efeito="">
                  {effectRead.state.status === "loading" ? (
                    "Calculando o que o ERP vai cobrar…"
                  ) : effectRead.state.status === "error" ? (
                    <>
                      {effectRead.state.message}{" "}
                      <Button type="button" size="sm" variant="secondary" onClick={effectRead.retry}>
                        Calcular de novo
                      </Button>
                    </>
                  ) : (
                    <EffectSummary effect={effect} paidOn={effectRead.state.review.paidOn} prepaid={prepaid} />
                  )}
                </div>
              ) : null}
            </div>

            <div className="conferencia-periodo__coluna">
              {choice === "divergent" ? (
                <div className="conferencia-periodo__quadro">
                  Os dados do sistema antigo não batem. Confira o recibo antigo com o financeiro. Quando souber, use Corrigir conferência. Se o pagamento não fecha em dias inteiros, informe o último dia
                  inteiro recebido e lance a diferença como ajuste.
                </div>
              ) : (
                <fieldset className="conferencia-periodo__pergunta" disabled={locked}>
                  <legend className="conferencia-periodo__pergunta-titulo">2. Ficou alguma cobrança do sistema antigo sem receber, como reboque ou taxa?</legend>
                  <p className="conferencia-periodo__ajuda">
                    {prefill.lines.length > 0
                      ? answer === "posted"
                        ? "Cobranças trazidas do sistema antigo. Confira o tipo e o valor. Para tirar uma, escreva o motivo."
                        : `O sistema antigo tem ${plural(prefill.lines.length, "cobrança", "cobranças")} sem receber: ${joinAnd(prefill.lines.map((line) => line.description))}.`
                      : "O reboque é cobrado em todo veículo. Confira o recibo."}
                    {prefill.posted.length > 0 ? ` Já no ERP, marque na lista: ${joinAnd(prefill.posted)}.` : ""}
                    {prefill.free.length > 0 ? ` Sem valor a cobrar no antigo: ${joinAnd(prefill.free)}.` : ""}
                  </p>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "var(--space-8)" }}>
                    <Option name="outras" value="none" title="Nenhuma em aberto" checked={answer === "none"} disabled={locked} onSelect={() => chooseAnswer("none")} />
                    <Option name="outras" value="posted" title="Sim, há cobranças em aberto" checked={answer === "posted"} disabled={locked} onSelect={() => chooseAnswer("posted")} />
                  </div>
                  {answer === "posted" ? (
                    <>
                      {charges.length > 0 ? (
                        <div style={{ display: "grid", gap: "var(--space-6)" }}>
                          <span className="conferencia-periodo__ajuda">Já lançadas no ERP. Marque as que ficaram em aberto no antigo:</span>
                          {charges.map((charge) => (
                            <Checkbox
                              key={charge.id}
                              label={`${charge.description}: ${formatMoney(charge.netAmount)}${charge.settled ? " (já quitada)" : ""}`}
                              checked={picked.has(charge.id)}
                              onChange={(event) => {
                                const next = new Set(picked);
                                if (event.target.checked) next.add(charge.id);
                                else next.delete(charge.id);
                                setPicked(next);
                              }}
                            />
                          ))}
                        </div>
                      ) : null}
                      {items.map((item) => (
                        <div key={item.key} className="conferencia-periodo__cobranca" data-cobranca-nova="">
                          <label className="ui-field">
                            <span>Tipo</span>
                            <select
                              className="ui-input"
                              value={item.kind ?? ""}
                              onChange={(event) => {
                                const kind = event.target.value === "REMOVAL" ? "REMOVAL" : "ADDITIONAL";
                                patchItem(item.key, { kind, description: kind === "REMOVAL" ? item.description || "Reboque" : item.kind === "REMOVAL" && item.description === "Reboque" ? "" : item.description });
                              }}
                            >
                              {item.kind === null ? (
                                <option value="" disabled>
                                  Escolha
                                </option>
                              ) : null}
                              <option value="REMOVAL" disabled={removalPosted}>
                                Reboque
                              </option>
                              <option value="ADDITIONAL">Outra cobrança</option>
                            </select>
                          </label>
                          <label className="ui-field">
                            <span>Descrição</span>
                            <input className="ui-input" value={item.description} maxLength={200} onChange={(event) => patchItem(item.key, { description: event.target.value })} />
                          </label>
                          <label className="ui-field">
                            <span>Valor (R$)</span>
                            <input
                              className="ui-input"
                              inputMode="decimal"
                              placeholder="0,00"
                              value={item.amountText}
                              onChange={(event) => patchItem(item.key, { amountText: event.target.value })}
                              onBlur={() => {
                                const value = parseMoneyInput(item.amountText);
                                if (value > 0) patchItem(item.key, { amountText: formatMoneyInput(value) });
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            className="pat-btn"
                            style={{ minHeight: 38, justifyContent: "center" }}
                            aria-label={`Tirar a cobrança ${item.description || "nova"}`}
                            onClick={() => removeItem(item.key)}
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                      {removed.length > 0 ? (
                        <div className="conferencia-periodo__quadro" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-8)" }} data-cobranca-tirada="">
                          <span style={{ flex: "1 1 200px" }}>Fora da conferência: {removed.map((line) => `${line.description}${line.amountText ? ` (R$ ${line.amountText})` : ""}`).join(", ")}. Escreva o motivo.</span>
                          {canCreateCharge ? (
                            <button type="button" className="pat-btn" onClick={() => setItems((current) => [...current, ...removed])}>
                              Pôr de volta
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                      {canCreateCharge ? (
                        <>
                          <button type="button" className="pat-btn" style={{ justifySelf: "start" }} onClick={addItem}>
                            <Plus size={14} aria-hidden="true" /> Lançar outra cobrança
                          </button>
                          {prefill.written.length === 0 ? (
                            <p className="conferencia-periodo__ajuda">O reboque lançado aqui fica no valor do recibo antigo. Para seguir a tarifa do catálogo, lance antes na guia de débitos e marque na lista.</p>
                          ) : null}
                        </>
                      ) : (
                        <p className="conferencia-periodo__ajuda">Seu perfil não lança cobrança nova. Marque uma já lançada ou chame o gestor.</p>
                      )}
                    </>
                  ) : null}
                </fieldset>
              )}
            </div>
            <div className="conferencia-periodo__coluna">
              <label className="ui-field">
                <span>
                  {choice === "divergent" ? "2" : "3"}. Motivo {noteRequired ? "(obrigatório)" : "(opcional)"}
                </span>
                <textarea
                  className="ui-input"
                  name="motivo"
                  rows={2}
                  maxLength={NOTE_MAX}
                  value={note}
                  disabled={locked}
                  required={noteRequired}
                  onChange={(event) => setNote(event.target.value)}
                  style={{ padding: "var(--space-8) var(--space-10)", resize: "vertical", font: "inherit" }}
                />
              </label>
            </div>
          </div>

          {typedQuestion ? (
            <div className="conferencia-periodo__quadro" style={{ borderColor: "var(--color-status-warning)", display: "grid", gap: "var(--space-8)" }} role="group" aria-label="Comparar cobranças digitadas" data-confirmar-digitados="">
              <p className="conferencia-periodo__texto">Confira as cobranças juntas e retire qualquer serviço repetido.</p>
              {items.map((item) => (
                <div key={item.key} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "var(--space-8)" }}>
                  <span>{item.description.trim() || "Cobrança sem descrição"}{item.amountText ? ` (R$ ${item.amountText})` : ""}</span>
                  <button type="button" className="pat-btn" aria-label={`É o mesmo serviço: tirar ${item.description.trim()}`} onClick={() => removeItem(item.key)} disabled={locked}>
                    É o mesmo: tirar
                  </button>
                </div>
              ))}
              <Checkbox
                label="Confirmei que são serviços diferentes"
                checked={reviewedItems === items}
                disabled={locked}
                onChange={(event) => setReviewedItems(event.target.checked ? items : null)}
              />
            </div>
          ) : null}

          {asked && items.length > 0 ? (
            <div className="conferencia-periodo__quadro" style={{ borderColor: "var(--color-status-warning)", display: "grid", gap: "var(--space-8)" }} role="group" aria-label="Confirmar os serviços" data-confirmar-servico="">
              <p className="conferencia-periodo__texto">
                Já há serviço do catálogo nesta conferência: <strong>{asked.map((service) => service.name).join(", ")}</strong>. Compare as cobranças digitadas com o catálogo e entre si. Marque as de serviços diferentes e retire as repetidas.
              </p>
              {items.map((item) => (
                <div key={item.key} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "var(--space-8)" }} data-item-a-confirmar="">
                  <Checkbox
                    label={`${item.description.trim() || "Cobrança sem descrição"}${item.amountText ? ` (R$ ${item.amountText})` : ""}: é outro serviço`}
                    checked={item.confirmed !== undefined}
                    onChange={(event) => patchItem(item.key, { confirmed: event.target.checked ? asked : undefined })}
                  />
                  <button type="button" className="pat-btn" aria-label={`É o mesmo serviço: tirar ${item.description.trim()}`} onClick={() => removeItem(item.key)}>
                    É o mesmo: tirar
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="conferencia-periodo__rodape">
            <div className="conferencia-periodo__rodape-texto" aria-live="polite">
              <strong style={{ color: "var(--text-strong)" }}>{exitText()}</strong>
              {phase === "editing" && pendingStep ? <span style={{ display: "block" }}>Falta {pendingStep}</span> : null}
            </div>
            <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
              {confirmDiscard && phase === "editing" ? (
                <>
                  <span role="alert">Descartar o que você preencheu?</span>
                  <button type="button" className="pat-btn" onClick={() => setConfirmDiscard(false)}>
                    Continuar preenchendo
                  </button>
                  <button type="button" className="pat-btn" style={{ color: "var(--ps-perigo)" }} onClick={onClose}>
                    Descartar
                  </button>
                </>
              ) : phase === "unknown" ? (
                <>
                  <button type="button" className="pat-btn" onClick={onClose}>
                    Fechar
                  </button>
                  <button type="button" className="pat-btn pat-btn--primary" onClick={verify}>
                    Verificar o registro
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="pat-btn" onClick={close} disabled={locked}>
                    Cancelar
                  </button>
                  <button type="submit" className="pat-btn pat-btn--primary" disabled={blockedSubmit} style={blockedSubmit ? { opacity: 0.5, cursor: "not-allowed" } : undefined}>
                    {compareTypedItems && !typedQuestion && phase === "editing" ? "Comparar cobranças" : primaryLabel}
                  </button>
                </>
              )}
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}

function SavedPanel({
  record,
  result,
  dossierPath,
  onClose,
}: {
  readonly record: LegacyCheckRecord | null;
  readonly result: LegacyCheckResult | null;
  readonly dossierPath?: string;
  readonly onClose: () => void;
}) {
  const divergent = record?.status === "divergent";
  const toDossier = dossierPath && !divergent ? dossierPath : null;
  return (
    <div style={{ display: "grid", gap: "var(--space-12)" }} role="status" data-gravado="">
      {record ? (
        <p style={{ margin: 0, fontSize: "var(--text-lg)", fontWeight: 800, color: "var(--text-strong)" }}>
          {describeRecord(record)}
          {describeOther(record) ? `, ${describeOther(record)}` : ""}.
        </p>
      ) : null}
      {result && result.reversedDailies > 0 ? <p className="conferencia-periodo__texto">{plural(result.reversedDailies, "diária do ERP estornada", "diárias do ERP estornadas")}: o antigo já tinha recebido.</p> : null}
      {result && result.postedDailies > 0 ? <p className="conferencia-periodo__texto">{plural(result.postedDailies, "diária lançada", "diárias lançadas")} no ERP.</p> : null}
      {result?.postingBlocked ? (
        <Alert title="As diárias ainda não foram lançadas" tone="warning">
          A conferência está gravada e o sistema tenta lançar as diárias de novo sozinho. Se continuar assim, peça a quem cuida da tabela de preços para conferir a tarifa da data de entrada.
        </Alert>
      ) : null}
      <div className="conferencia-periodo__quadro">
        <strong>E a saída do veículo? </strong>
        {divergent
          ? "Continua bloqueada. Confira o recibo com o financeiro e use Corrigir conferência."
          : result?.postingBlocked
            ? "Só abre depois que as diárias forem lançadas e quitadas."
            : record?.otherCharges === "posted"
              ? "Só abre depois de quitar as cobranças em aberto e as diárias do ERP, se houver. Siga no dossiê."
              : "A conferência não bloqueia mais. Siga no dossiê com a quitação, se houver débito, e a autorização."}
      </div>
      <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
        <button type="button" className={toDossier ? "pat-btn" : "pat-btn pat-btn--primary"} onClick={onClose}>
          Fechar
        </button>
        {toDossier ? (
          <Link className="pat-btn pat-btn--primary" style={{ textDecoration: "none" }} to={toDossier}>
            Abrir o dossiê do veículo
          </Link>
        ) : null}
      </div>
    </div>
  );
}

export default ConferenciaPeriodoModal;
