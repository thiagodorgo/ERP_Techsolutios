import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import { Alert, Button, Checkbox, Input, Modal, Select } from "../../../../components/ui";
import {
  activatePayoutRule,
  confirmPayoutAccount,
  createPayoutRecipient,
  createPayoutRuleDraft,
  describePayoutError,
  formatPayoutDay,
  formatPayoutPercentage,
  getYardPayoutRule,
  parsePayoutPercentage,
  payoutDayToIso,
  payoutRefusalReason,
  payoutToday,
  wasPayoutRefused,
} from "../payout-rules.service";
import type { PayoutRecipient, PayoutRule, PayoutRulePart, PendingPayoutRule } from "../payout-rules.types";
import type { YardsApiContext } from "../yards.types";

// B-LEG-M05-10 (F3) — as janelas do repasse do pátio: novo recebedor, conferir a conta, definir ou trocar a regra e
// confirmar a regra trazida do sistema antigo.
// Mesmo molde: paisagem, foco no primeiro campo, Escape fecha, rodapé à vista, e o erro nunca apaga o que foi digitado.

type WindowProps = {
  readonly yardId: string;
  readonly timezone: string;
  readonly context: YardsApiContext;
  readonly onClose: () => void;
  readonly onSaved: (notice: string) => void;
};
type Errors = Readonly<Record<string, string | undefined>>;

const FIELD_OF_REFUSAL: Readonly<Record<string, string>> = {
  payout_recipient_name_exists: "nome",
  invalid_displayName: "nome",
  payment_account_required: "conta",
  invalid_payment_account: "conta",
  payout_recipient_vigency_required: "vigencia",
  payout_rule_vigency_required: "vigencia",
  payout_rule_vigency_not_started: "vigencia",
  recipient_not_eligible: "recebedor",
  payout_yard_percentage_required: "percentual-patio",
  payout_yard_percentage_changed: "percentual-patio",
  invalid_percentage: "percentual",
  invalid_reason: "motivo",
};

function fieldErrorFor(error: unknown): Errors {
  const field = FIELD_OF_REFUSAL[payoutRefusalReason(error) ?? ""];
  return field ? { [field]: describePayoutError(error) } : {};
}

function PayoutWindow({ title, saving, submitLabel, submitDisabled = false, problem, onSubmit, onClose, children }: {
  readonly title: string;
  readonly saving: boolean;
  readonly submitLabel: string;
  readonly submitDisabled?: boolean;
  readonly problem: { readonly title: string; readonly text: string } | null;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const body = useRef<HTMLFormElement>(null);
  const close = useRef(onClose);
  // Durante a gravação a janela não fecha: a pessoa precisa ver se valeu.
  close.current = saving ? () => undefined : onClose;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    body.current?.querySelector<HTMLElement>("[data-foco]")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, []);

  function keepFocusInside(event: ReactKeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Tab") return;
    const dialog = body.current?.closest("[role='dialog']");
    const stops = [...(dialog?.querySelectorAll<HTMLElement>("button, input, select") ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
    if (stops.length === 0) return;
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
    if (document.activeElement !== edge) return;
    event.preventDefault();
    (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
  }

  return (
    <Modal title={title} open size="lg" onClose={() => close.current()}>
      <form
        ref={body}
        className="rp-janela"
        noValidate
        onKeyDown={keepFocusInside}
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!submitDisabled) onSubmit();
        }}
      >
        {problem ? (
          <div role="alert">
            <Alert title={problem.title} tone="danger">
              {problem.text}
            </Alert>
          </div>
        ) : null}
        <div className="rp-janela__campos">{children}</div>
        <footer className="rp-janela__rodape">
          <Button type="button" variant="secondary" onClick={() => close.current()} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving || submitDisabled}>
            {saving ? "Salvando…" : submitLabel}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

function Field({ name, label, error, wide = false, ...props }: InputHTMLAttributes<HTMLInputElement> & { readonly name: string; readonly label: string; readonly error?: string; readonly wide?: boolean; readonly helper?: string }) {
  const errorId = `repasse-${name}-erro`;
  return (
    <div className={wide ? "rp-janela__largo" : undefined}>
      <Input {...props} label={label} data-campo={name} required aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} />
      {error ? <small id={errorId} className="form-error">{error}</small> : null}
    </div>
  );
}

/** Uma gravação por vez: o segundo clique não vira segundo pedido. */
function useSaving() {
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    try {
      await task();
    } finally {
      running.current = false;
      setSaving(false);
    }
  }
  return { saving, run };
}

export function PayoutRecipientModal({ yardId, timezone, context, onClose, onSaved }: WindowProps) {
  const [name, setName] = useState("");
  const [account, setAccount] = useState("");
  const [day, setDay] = useState(() => payoutToday(timezone));
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const { saving, run } = useSaving();

  function submit() {
    const displayName = name.trim();
    const paymentAccountRef = account.trim();
    const effectiveFrom = payoutDayToIso(day, timezone);
    setProblem(null);
    setErrors({
      nome: displayName ? undefined : "Informe o nome do recebedor.",
      conta: paymentAccountRef ? undefined : "Informe a conta de repasse.",
      vigencia: effectiveFrom ? undefined : "Informe o início da vigência.",
    });
    if (!displayName || !paymentAccountRef || !effectiveFrom) return;
    void run(async () => {
      try {
        await createPayoutRecipient(context, yardId, { displayName, paymentAccountRef, effectiveFrom });
      } catch (error) {
        setErrors(fieldErrorFor(error));
        setProblem(describePayoutError(error));
        return;
      }
      onSaved(`${displayName} foi cadastrado. Falta conferir a conta.`);
    });
  }

  return (
    <PayoutWindow title="Novo recebedor" saving={saving} submitLabel="Cadastrar recebedor" problem={problem ? { title: "Não foi possível cadastrar", text: problem } : null} onSubmit={submit} onClose={onClose}>
      <Field name="nome" label="Nome do recebedor" data-foco="" value={name} onChange={(event) => setName(event.target.value)} maxLength={160} autoComplete="off" error={errors.nome} />
      <Field name="conta" label="Conta de repasse" value={account} onChange={(event) => setAccount(event.target.value)} maxLength={255} autoComplete="off" error={errors.conta} helper="Depois de salva, ela não aparece mais na tela." />
      <Field name="vigencia" label="Início da vigência" type="date" value={day} onChange={(event) => setDay(event.target.value)} error={errors.vigencia} />
    </PayoutWindow>
  );
}

export function PayoutAccountModal({ recipient, yardId, timezone, context, onClose, onSaved }: WindowProps & { readonly recipient: PayoutRecipient }) {
  const needsDay = recipient.effectiveFrom === null;
  // O servidor não diz se há conta guardada; o campo só aparece quando ele responde que falta.
  const [needsAccount, setNeedsAccount] = useState(false);
  const [account, setAccount] = useState("");
  const [day, setDay] = useState(() => payoutToday(timezone));
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const { saving, run } = useSaving();

  function submit() {
    const paymentAccountRef = account.trim();
    const effectiveFrom = payoutDayToIso(day, timezone);
    setProblem(null);
    setErrors({
      conta: needsAccount && !paymentAccountRef ? "Informe a conta de repasse." : undefined,
      vigencia: needsDay && !effectiveFrom ? "Informe o início da vigência." : undefined,
    });
    if ((needsAccount && !paymentAccountRef) || (needsDay && !effectiveFrom)) return;
    void run(async () => {
      try {
        await confirmPayoutAccount(context, yardId, recipient.id, {
          ...(needsAccount ? { paymentAccountRef } : {}),
          ...(needsDay && effectiveFrom ? { effectiveFrom } : {}),
        });
      } catch (error) {
        if (payoutRefusalReason(error) === "payment_account_required") setNeedsAccount(true);
        setErrors(fieldErrorFor(error));
        setProblem(describePayoutError(error));
        return;
      }
      onSaved(`A conta de ${recipient.displayName} foi conferida.`);
    });
  }

  return (
    <PayoutWindow title="Conferir a conta" saving={saving} submitLabel="Confirmar a conta" problem={problem ? { title: "Não foi possível conferir a conta", text: problem } : null} onSubmit={submit} onClose={onClose}>
      <p className="rp-janela__largo rp-nota">
        Confirme que a conta cadastrada é mesmo de <strong>{recipient.displayName}</strong>. Depois disso, ele pode receber o repasse deste pátio.
      </p>
      {needsAccount ? <Field name="conta" label="Conta de repasse" value={account} onChange={(event) => setAccount(event.target.value)} maxLength={255} autoComplete="off" error={errors.conta} helper="Depois de salva, ela não aparece mais na tela." /> : null}
      {needsDay ? <Field name="vigencia" label="Início da vigência" data-foco="" type="date" value={day} onChange={(event) => setDay(event.target.value)} error={errors.vigencia} /> : null}
    </PayoutWindow>
  );
}

export function PayoutRuleModal({ current = null, recipients, everyone, yardId, timezone, context, onClose, onSaved, onStale }: WindowProps & {
  /** A regra em vigor que a pessoa pediu para trocar; sem ela, a janela define a primeira. */
  readonly current?: PayoutRule | null;
  /** Só quem já pode receber: ativo e com a conta conferida. */
  readonly recipients: readonly PayoutRecipient[];
  /** Todos os recebedores do pátio, para dizer de quem é a regra em vigor. */
  readonly everyone: readonly PayoutRecipient[];
  /** A lista de fora ficou velha: nasceu uma regra enquanto a janela estava aberta. */
  readonly onStale: () => void;
}) {
  const today = payoutToday(timezone);
  const [recipientId, setRecipientId] = useState("");
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const [day, setDay] = useState(today);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<{ readonly title: string; readonly text: string } | null>(null);
  // O rascunho já criado, junto do que foi enviado para criá-lo: o reenvio sai daqui, nunca do formulário.
  const [draft, setDraft] = useState<{ readonly id: string; readonly input: Parameters<typeof createPayoutRuleDraft>[2] } | null>(null);
  const [blocked, setBlocked] = useState(false);
  // A regra que será trocada: a que a pessoa abriu ou a que nasceu com a janela aberta. Só se troca depois de vista e confirmada, e o servidor confere que é ela.
  const [replacing, setReplacing] = useState<PayoutRule | null>(current);
  const [agreed, setAgreed] = useState(false);
  const { saving, run } = useSaving();
  const percentage = parsePayoutPercentage(typed);
  // Os campos travam desde o envio e seguem travados com o rascunho criado: o que será ativado é o que já foi gravado.
  const locked = saving || draft !== null || blocked;
  const opened = replacing !== null && replacing.id === current?.id;

  function askToReplace(found: PayoutRule | null) {
    setReplacing(found);
    setAgreed(false);
    if (found === null) setProblem({ title: "A regra em vigor mudou", text: "O pátio está sem regra agora. Confira os dados e envie de novo." });
    onStale();
  }

  function readForm(): Parameters<typeof createPayoutRuleDraft>[2] | null {
    // Na troca o servidor vale a partir da confirmação: a janela não pede uma data que não seria usada.
    const chosenDay = current ? payoutToday(timezone) : day;
    const effectiveFrom = payoutDayToIso(chosenDay, timezone);
    const sentReason = reason.trim();
    const found: Errors = {
      recebedor: recipientId ? undefined : "Escolha o recebedor.",
      percentual: percentage === null ? "Digite um percentual de 0 a 100, com até 6 casas." : undefined,
      motivo: sentReason ? undefined : "Informe o motivo.",
      vigencia: !effectiveFrom ? "Informe o início da vigência." : chosenDay > payoutToday(timezone) ? "Use hoje ou uma data anterior." : undefined,
    };
    setErrors(found);
    if (Object.values(found).some(Boolean) || percentage === null || !effectiveFrom) return null;
    return { scope: "YARD", recipientId, percentage, reason: sentReason, effectiveFrom };
  }

  function submit() {
    setProblem(null);
    if (draft) setErrors({});
    const input = draft?.input ?? readForm();
    if (!input) return;

    void run(async () => {
      let id = draft?.id ?? null;
      let creating = false;
      try {
        if (id === null) {
          // Relê antes de gravar, para não criar rascunho à toa. Quem garante a troca é o servidor, na ativação.
          const latest = await getYardPayoutRule(context, yardId);
          if ((latest?.id ?? null) !== (replacing?.id ?? null)) {
            askToReplace(latest);
            return;
          }
          creating = true;
          id = await createPayoutRuleDraft(context, yardId, input);
          setDraft({ id, input });
        }
        await activatePayoutRule(context, yardId, id, input.reason, replacing?.id ?? null);
      } catch (error) {
        const refusal = payoutRefusalReason(error);
        if (refusal === "payout_active_rule_changed") {
          try {
            askToReplace(await getYardPayoutRule(context, yardId));
          } catch {
            setProblem({ title: "A sua regra não entrou em vigor", text: "A regra em vigor mudou e não foi possível mostrar a atual. Tente de novo." });
          }
          return;
        }
        if (refusal === "payout_rule_superseded") {
          setBlocked(true);
          setProblem({ title: "Este pátio já tem outra regra em vigor", text: describePayoutError(error) });
          onStale();
          return;
        }
        if (id !== null && !wasPayoutRefused(error)) {
          setProblem({ title: "Não deu para confirmar se a regra entrou em vigor", text: "A resposta do servidor não chegou. Tente de novo: se ela já estiver valendo, nada muda." });
          onStale();
          return;
        }
        setErrors(fieldErrorFor(error));
        setProblem(
          id === null
            ? { title: creating ? "A regra não entrou em vigor" : "Nada foi gravado", text: describePayoutError(error) }
            : { title: "A regra foi salva, mas ainda não está em vigor", text: `${describePayoutError(error)} Tente de novo para colocar esta mesma regra em vigor.` },
        );
        return;
      }
      onSaved("A regra de repasse está em vigor.");
    });
  }

  return (
    <PayoutWindow title={current ? "Trocar a regra do pátio" : "Definir a regra do pátio"} saving={saving} submitLabel={replacing ? "Trocar a regra em vigor" : draft ? "Colocar em vigor" : "Definir a regra"} submitDisabled={blocked || (replacing !== null && !agreed)} problem={problem} onSubmit={submit} onClose={onClose}>
      {replacing && !blocked ? (
        <div className="rp-janela__largo rp-janela__troca" role="alert">
          <Alert title={opened ? "A regra que sai de vigor" : "Este pátio já tem uma regra em vigor"} tone="warning">
            {describeRule(replacing, everyone, timezone)}{" "}
            {opened ? "A troca vale assim que for confirmada, só para as cobranças novas." : "Ela foi definida enquanto esta janela estava aberta. A sua ainda não vale."}
          </Alert>
          <Checkbox label={`Confirmo a troca${percentage === null ? "" : ` para ${formatPayoutPercentage(percentage)}`}.`} data-campo="confirmo" checked={agreed} disabled={saving} onChange={(event) => setAgreed(event.target.checked)} />
        </div>
      ) : null}
      <div>
        <Select label="Recebedor" data-campo="recebedor" data-foco="" value={recipientId} onChange={(event) => { setRecipientId(event.target.value); setAgreed(false); }} disabled={locked} required aria-invalid={errors.recebedor ? true : undefined} aria-describedby={errors.recebedor ? "repasse-recebedor-erro" : undefined}>
          <option value="">Escolha</option>
          {recipients.map((recipient) => (
            <option key={recipient.id} value={recipient.id}>
              {recipient.displayName}
            </option>
          ))}
        </Select>
        {errors.recebedor ? <small id="repasse-recebedor-erro" className="form-error">{errors.recebedor}</small> : null}
      </div>
      <Field name="percentual" label="Percentual do repasse" value={typed} onChange={(event) => { setTyped(event.target.value); setAgreed(false); }} disabled={locked} inputMode="decimal" autoComplete="off" placeholder="Ex.: 12,5" error={errors.percentual} helper={percentage === null ? "De 0 a 100." : `O recebedor fica com ${formatPayoutPercentage(percentage)}.`} />
      {current ? null : <Field name="vigencia" label="Início da vigência" type="date" value={day} max={today} onChange={(event) => setDay(event.target.value)} disabled={locked} error={errors.vigencia} />}
      <Field name="motivo" label="Motivo" wide value={reason} onChange={(event) => setReason(event.target.value)} disabled={locked} maxLength={500} autoComplete="off" error={errors.motivo} />
    </PayoutWindow>
  );
}

/** Confirma uma regra trazida do sistema antigo. Só vale onde ainda não há regra em vigor; quem confere é o servidor. */
export function PayoutPendingRuleModal({ pendingRule, parts, yardId, timezone, context, onClose, onSaved, onStale }: WindowProps & {
  readonly pendingRule: PendingPayoutRule;
  readonly parts: readonly PayoutRulePart[];
  readonly onStale: () => void;
}) {
  const divided = pendingRule.share.kind === "shared";
  const [typedYardPercentage, setTypedYardPercentage] = useState(() => pendingRule.yardPercentage?.replace(".", ",") ?? "");
  const reach = pendingRule.forItem ? `do item ${pendingRule.itemName}` : "deste pátio";
  // Divisão entre recebedores só entra em vigor com a pessoa dizendo que conferiu a parte de cada um.
  const [agreed, setAgreed] = useState(false);
  const today = payoutToday(timezone);
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState<{ readonly title: string; readonly text: string } | null>(null);
  // Pedido cuja resposta não chegou: o reenvio é o mesmo, para o servidor reconhecer a própria confirmação.
  const [unanswered, setUnanswered] = useState<{ readonly reason: string; readonly effectiveFrom: string; readonly yardPercentage?: string } | null>(null);
  const [blocked, setBlocked] = useState(false);
  const { saving, run } = useSaving();
  const locked = saving || unanswered !== null || blocked;

  function readForm() {
    const effectiveFrom = payoutDayToIso(day, timezone);
    const sentReason = reason.trim();
    const yardPercentage = divided ? parsePayoutPercentage(typedYardPercentage) : undefined;
    const found: Errors = {
      "percentual-patio": divided && yardPercentage == null ? "Informe o percentual do pátio de 0 a 100, com até 6 casas." : undefined,
      vigencia: !effectiveFrom ? "Informe o início da vigência." : day > payoutToday(timezone) ? "Use hoje ou uma data anterior." : undefined,
      motivo: sentReason ? undefined : "Informe o motivo.",
    };
    setErrors(found);
    return Object.values(found).some(Boolean) || !effectiveFrom ? null : { reason: sentReason, effectiveFrom, ...(yardPercentage != null ? { yardPercentage } : {}) };
  }

  function submit() {
    setProblem(null);
    if (saving || blocked || (divided && !agreed)) return;
    const input = unanswered ?? readForm();
    if (!input) return;
    void run(async () => {
      try {
        // Sempre "nenhuma em vigor": se já houver uma, o servidor recusa e a regra antiga não passa por cima dela.
        await activatePayoutRule(context, yardId, pendingRule.id, input.reason, null, input.effectiveFrom, input.yardPercentage);
      } catch (error) {
        const refusal = payoutRefusalReason(error);
        if (refusal === "payout_active_rule_changed" || refusal === "payout_rule_superseded") {
          setBlocked(true);
          setProblem({ title: "Esta regra ficou obsoleta", text: "Já há outra regra em vigor no lugar dela. Feche a janela para ver a atual." });
          onStale();
          return;
        }
        if (!wasPayoutRefused(error)) {
          setUnanswered(input);
          setProblem({ title: "Não deu para confirmar se a regra entrou em vigor", text: "A resposta do servidor não chegou. Tente de novo: se ela já estiver valendo, nada muda." });
          onStale();
          return;
        }
        setUnanswered(null);
        setErrors(fieldErrorFor(error));
        setProblem({ title: "A regra não entrou em vigor", text: describePayoutError(error) });
        return;
      }
      onSaved("A regra trazida do sistema antigo está em vigor.");
    });
  }

  return (
    <PayoutWindow title="Confirmar a regra do sistema antigo" saving={saving} submitLabel="Confirmar a regra" submitDisabled={blocked || (divided && !agreed)} problem={problem} onSubmit={submit} onClose={onClose}>
      {divided ? (
        <div className="rp-janela__largo rp-janela__troca">
          <p className="rp-nota">{`O repasse ${reach} passa a ser dividido assim, só nas cobranças novas:`}</p>
          <ul className="rp-partes">
            {parts.map((part) => <li key={part.recipientId}><strong>{part.recipientName}</strong> recebe <strong>{formatPayoutPercentage(part.percentage)}</strong></li>)}
          </ul>
          <Checkbox label="Conferi a parte de cada recebedor e confirmo a divisão." data-campo="confirmo" checked={agreed} disabled={locked} onChange={(event) => setAgreed(event.target.checked)} />
        </div>
      ) : (
        <p className="rp-janela__largo rp-nota">
          <strong>{parts[0]?.recipientName}</strong> passa a receber <strong>{formatPayoutPercentage(parts[0]?.percentage ?? "")}</strong>
          {` do repasse ${reach}, só nas cobranças novas.`}
        </p>
      )}
      {divided ? <Field name="percentual-patio" label="Percentual do pátio" data-foco="" value={typedYardPercentage} onChange={(event) => setTypedYardPercentage(event.target.value)} disabled={locked} inputMode="decimal" autoComplete="off" error={errors["percentual-patio"] ?? errors.percentual} helper="Percentual sobre a base do repasse. A divisão entre os recebedores permanece como está." /> : null}
      <Field name="vigencia" label="Início da vigência" data-foco="" type="date" value={day} max={today} onChange={(event) => setDay(event.target.value)} disabled={locked} error={errors.vigencia} />
      <Field name="motivo" label="Motivo" wide={divided} value={reason} onChange={(event) => setReason(event.target.value)} disabled={locked} maxLength={500} autoComplete="off" error={errors.motivo} />
    </PayoutWindow>
  );
}

function describeRule({ share, effectiveFrom }: PayoutRule, everyone: readonly PayoutRecipient[], timezone: string): string {
  const since = `desde ${formatPayoutDay(effectiveFrom, timezone)}`;
  if (share.kind === "shared") return `Hoje o repasse é dividido entre os recebedores do pátio, ${since}.`;
  const name = everyone.find((recipient) => recipient.id === share.recipientId)?.displayName ?? "um recebedor fora da lista";
  return `Hoje ${formatPayoutPercentage(share.percentage)} vai para ${name}, ${since}.`;
}
