import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../../components/ui";
import {
  activatePayoutRule,
  confirmPayoutAccount,
  createPayoutRecipient,
  createPayoutRuleDraft,
  describePayoutError,
  formatPayoutPercentage,
  getYardPayoutRule,
  parsePayoutPercentage,
  payoutDayToIso,
  payoutRefusalReason,
  payoutToday,
} from "../payout-rules.service";
import type { PayoutRecipient } from "../payout-rules.types";
import type { YardsApiContext } from "../yards.types";

// B-LEG-M05-10 (F3, parte 1) — as três janelas do repasse do pátio: novo recebedor, conferir a conta e definir a regra.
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

export function PayoutRuleModal({ recipients, yardId, timezone, context, onClose, onSaved, onStale }: WindowProps & {
  /** Só quem já pode receber: ativo e com a conta conferida. */
  readonly recipients: readonly PayoutRecipient[];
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
  const [draftId, setDraftId] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const { saving, run } = useSaving();
  const percentage = parsePayoutPercentage(typed);
  // Com o rascunho criado, os campos travam: o que será ativado é o que já foi gravado, não o que se digitar depois.
  const locked = draftId !== null || blocked;

  function submit() {
    const effectiveFrom = payoutDayToIso(day, timezone);
    const sentReason = reason.trim();
    const found: Errors = {
      recebedor: recipientId ? undefined : "Escolha o recebedor.",
      percentual: percentage === null ? "Digite um percentual de 0 a 100, com até 6 casas." : undefined,
      motivo: sentReason ? undefined : "Informe o motivo.",
      vigencia: !effectiveFrom ? "Informe o início da vigência." : day > payoutToday(timezone) ? "Use hoje ou uma data anterior." : undefined,
    };
    setProblem(null);
    setErrors(found);
    if (Object.values(found).some(Boolean) || percentage === null || !effectiveFrom) return;

    void run(async () => {
      let id = draftId;
      let creating = false;
      try {
        // Relê antes de gravar: ativar por cima arquivaria a regra que outra pessoa acabou de definir.
        const current = await getYardPayoutRule(context, yardId);
        if (current && current.id !== id) {
          setBlocked(true);
          setProblem({ title: "Este pátio já tem uma regra em vigor", text: "Ela foi definida enquanto esta janela estava aberta. A sua não entrou em vigor. Feche para ver a regra atual." });
          onStale();
          return;
        }
        if (!current) {
          if (id === null) {
            creating = true;
            id = await createPayoutRuleDraft(context, yardId, { scope: "YARD", recipientId, percentage, reason: sentReason, effectiveFrom });
            setDraftId(id);
          }
          await activatePayoutRule(context, yardId, id, sentReason);
        }
      } catch (error) {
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
    <PayoutWindow title="Definir a regra do pátio" saving={saving} submitLabel={draftId ? "Colocar em vigor" : "Definir a regra"} submitDisabled={blocked} problem={problem} onSubmit={submit} onClose={onClose}>
      <div>
        <Select label="Recebedor" data-campo="recebedor" data-foco="" value={recipientId} onChange={(event) => setRecipientId(event.target.value)} disabled={locked} required aria-invalid={errors.recebedor ? true : undefined} aria-describedby={errors.recebedor ? "repasse-recebedor-erro" : undefined}>
          <option value="">Escolha</option>
          {recipients.map((recipient) => (
            <option key={recipient.id} value={recipient.id}>
              {recipient.displayName}
            </option>
          ))}
        </Select>
        {errors.recebedor ? <small id="repasse-recebedor-erro" className="form-error">{errors.recebedor}</small> : null}
      </div>
      <Field name="percentual" label="Percentual do repasse" value={typed} onChange={(event) => setTyped(event.target.value)} disabled={locked} inputMode="decimal" autoComplete="off" placeholder="Ex.: 12,5" error={errors.percentual} helper={percentage === null ? "De 0 a 100." : `O recebedor fica com ${formatPayoutPercentage(percentage)}.`} />
      <Field name="vigencia" label="Início da vigência" type="date" value={day} max={today} onChange={(event) => setDay(event.target.value)} disabled={locked} error={errors.vigencia} />
      <Field name="motivo" label="Motivo" wide value={reason} onChange={(event) => setReason(event.target.value)} disabled={locked} maxLength={500} autoComplete="off" error={errors.motivo} />
    </PayoutWindow>
  );
}
