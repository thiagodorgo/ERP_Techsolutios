import { Send } from "lucide-react";
import { useState, type ReactNode } from "react";

import { FISCAL_SITUATION, RECIPIENT_LABEL, formatBrl } from "../fiscal-documents.labels";
import { FISCAL_RECIPIENT_ROLES, type FiscalRecipientRole } from "../fiscal-documents.types";
import type { NfseRow } from "../nfse-process-rows";
import type { PendingFiscalService } from "../useNfsePreviews";
import { FiscalServiceNotice, FiscalServiceShortcut } from "./FiscalServiceNotice";

// B-NFSE-TELA (F3) — o pedido de emissão das notas de serviço de um processo. Três formas, uma por aparência da ficha
// (referência `nfse-3opcoes.reference.html`): A = janela de UM serviço, como a do sistema anterior; B = janela em passos
// (para quem → serviços → conferir); C = o mesmo formulário dentro do painel. Quem recebe a nota é escolhido aqui
// (Proprietário, Procurador ou Condutor), independente de quem retirou o veículo; a tela não mostra CPF, CNPJ nem
// endereço: se o cadastro estiver incompleto, o servidor recusa e a frase diz o que fazer. O valor vem da guia e não se
// edita. O resultado de cada serviço é o que o SERVIDOR respondeu: nada aparece "emitido" sem a confirmação dele.

export type NfseIssueOutcome = {
  readonly chargeId: string;
  readonly ok: boolean;
  readonly text: string;
  /** O nome do serviço quando o pedido saiu: a linha pode sair da lista antes de a pessoa ler o resultado. */
  readonly service?: string;
  /** F19 — nada saiu: a cobrança está sem serviço fiscal. Traz o caminho para configurar. */
  readonly pendingService?: PendingFiscalService;
  /** F19 — nenhum pedido novo saiu nesta tentativa: enquanto a lista não mostrar a nota, a frase fica como está. */
  readonly unsent?: true;
  /** Resultado DESCONHECIDO: o que falta conferir, e com o que comparar (`before` = a nota que o serviço tinha). */
  readonly followUp?: { readonly kind: "confirm" | "retry"; readonly before: string | null; readonly role: FiscalRecipientRole };
};

/** O resultado de cada serviço do pedido, com "Conferir de novo" e "Tentar de novo" enquanto algum não se confirmou. */
export function NfseIssueResults({
  rows,
  outcomes,
  busy,
  yardId = null,
  onRecheck,
  onRetry,
}: {
  readonly rows: readonly NfseRow[];
  readonly outcomes: readonly NfseIssueOutcome[];
  readonly yardId?: string | null;
  readonly busy: boolean;
  readonly onRecheck?: () => void;
  readonly onRetry?: () => void;
}) {
  const pending = outcomes.some((outcome) => outcome.followUp);
  const retry = outcomes.some((outcome) => outcome.followUp?.kind === "retry");
  return (
    <div data-emissao-resultado="">
      <ul aria-live="polite" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        {outcomes.map((outcome) => (
          <li
            key={outcome.chargeId}
            role={outcome.ok ? "status" : "alert"}
            className={outcome.ok ? "pat-banner pat-banner--info" : outcome.followUp || outcome.pendingService ? "pat-banner pat-banner--warning" : "pat-banner pat-banner--error"}
            style={{ margin: 0 }}
          >
            <span>
              <b>{outcome.service ?? rows.find((item) => item.chargeId === outcome.chargeId)?.service ?? "Serviço"}:</b> {outcome.text}
            </span>
            {outcome.pendingService ? <FiscalServiceShortcut pending={outcome.pendingService} yardId={yardId} /> : null}
          </li>
        ))}
      </ul>
      {pending ? (
        <div className="pat-ab-detail-actions" style={{ marginTop: 8 }}>
          {onRecheck ? (
            <button type="button" className="pat-btn" disabled={busy} onClick={onRecheck}>
              {busy ? "Conferindo…" : "Conferir de novo"}
            </button>
          ) : null}
          {retry && onRetry ? (
            <button type="button" className="pat-btn" disabled={busy} onClick={onRetry}>
              Tentar de novo
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function NfseIssueForm({
  rows,
  initialSelected,
  suggestedRecipient,
  mode,
  busy,
  outcomes,
  yardId = null,
  pendingOf = () => null,
  checking = false,
  onVerify = () => undefined,
  onSubmit,
  onClose,
  onRecheck,
  onRetry,
}: {
  readonly rows: readonly NfseRow[];
  readonly initialSelected: readonly string[];
  readonly suggestedRecipient?: "OWNER" | "DRIVER";
  readonly mode: "single" | "steps" | "inline";
  readonly busy: boolean;
  readonly outcomes: readonly NfseIssueOutcome[] | null;
  readonly yardId?: string | null;
  /** F19 — a cobrança sem serviço fiscal, pelo que o servidor respondeu na prévia. */
  readonly pendingOf?: (chargeId: string) => PendingFiscalService | null;
  readonly checking?: boolean;
  readonly onVerify?: () => void;
  readonly onSubmit: (role: FiscalRecipientRole, chargeIds: readonly string[]) => void;
  readonly onClose?: () => void;
  readonly onRecheck?: () => void;
  readonly onRetry?: () => void;
}) {
  const [role, setRole] = useState<FiscalRecipientRole | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initialSelected));
  const [step, setStep] = useState(1);
  const chosen = rows.filter((row) => selected.has(row.chargeId));
  // Cobrança sem serviço fiscal não conta como nota a emitir; o envio confere cada uma de novo no servidor.
  const ready = chosen.filter((row) => pendingOf(row.chargeId) === null);
  const left = chosen.length - ready.length;
  const canSend = role !== null && ready.length > 0 && !busy;

  const recipientHelpStyle = { fontSize: 11.5, color: "var(--color-status-draft)", margin: "6px 0 0" };

  const roleField = (
    <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>Emitir a nota para</legend>
      <div role="radiogroup" aria-label="Emitir a nota para" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {FISCAL_RECIPIENT_ROLES.map((value) => (
          <label key={value} className="financeiro-bc__block" style={{ cursor: "pointer", minHeight: 44 }}>
            <input type="radio" name="nfse-recipient" value={value} checked={role === value} onChange={() => setRole(value)} style={{ marginRight: 6 }} />
            {RECIPIENT_LABEL[value]}
          </label>
        ))}
      </div>
      {suggestedRecipient ? (
        <p data-tomador-sugerido="" style={recipientHelpStyle}>Sugestão do recibo: {RECIPIENT_LABEL[suggestedRecipient]}.</p>
      ) : null}
      <p style={recipientHelpStyle}>Não precisa ser quem retirou o veículo. O sistema confere se o cadastro tem o que a prefeitura exige.</p>
    </fieldset>
  );

  const servicesField = (
    <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 6 }}>Serviços</legend>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        {rows.map((row) => (
          <li key={row.chargeId}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 36, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={selected.has(row.chargeId)}
                disabled={mode === "single"}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setSelected((current) => {
                    const next = new Set(current);
                    if (checked) next.add(row.chargeId);
                    else next.delete(row.chargeId);
                    return next;
                  });
                }}
              />
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.service}>
                {row.service}
              </span>
              <b style={{ fontVariantNumeric: "tabular-nums" }}>{formatBrl(row.amount)}</b>
            </label>
            {!outcomes && pendingOf(row.chargeId) ? <FiscalServiceNotice pending={pendingOf(row.chargeId)!} yardId={yardId} checking={checking} onRecheck={onVerify} /> : null}
          </li>
        ))}
      </ul>
      <p style={{ fontSize: 11.5, color: "var(--color-status-draft)", margin: "6px 0 0" }}>Uma nota por serviço. O valor é o da guia quitada e não muda aqui.</p>
    </fieldset>
  );

  const review = (
    <div style={{ fontSize: 13, display: "flex", flexDirection: "column", gap: 4 }}>
      <span>
        Emitir para: <b>{role ? RECIPIENT_LABEL[role] : "—"}</b>
      </span>
      <span>
        {ready.length === 1 ? "1 nota" : `${ready.length} notas`}{ready.length > 0 ? `: ${ready.map((row) => row.service).join(", ")}` : ""}
      </span>
      {left > 0 && !outcomes ? (
        <span role="note" className="pat-banner pat-banner--warning nfse-aviso">
          {left === 1 ? "1 cobrança fica de fora" : `${left} cobranças ficam de fora`}: falta escolher o serviço fiscal ({chosen.filter((row) => pendingOf(row.chargeId)).map((row) => row.service).join(", ")}).
        </span>
      ) : null}
    </div>
  );

  const results = outcomes ? <NfseIssueResults rows={rows} outcomes={outcomes} busy={busy} yardId={yardId} onRecheck={onRecheck} onRetry={onRetry} /> : null;

  const sendButton = (
    <button type="button" className="pat-btn pat-btn--primary" disabled={!canSend} onClick={() => role && onSubmit(role, chosen.map((row) => row.chargeId))}>
      <Send size={14} aria-hidden="true" />
      {busy ? "Enviando…" : ready.length > 1 ? `Emitir ${ready.length} notas` : "Emitir nota"}
    </button>
  );

  const footer = (extra?: ReactNode) => (
    <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14, flexWrap: "wrap" }}>
      {onClose ? (
        <button type="button" className="pat-btn" onClick={onClose}>
          {outcomes ? "Fechar" : "Cancelar"}
        </button>
      ) : null}
      {extra}
    </div>
  );

  if (mode === "steps") {
    return (
      <div data-emissao="passos" style={{ padding: "4px 2px", display: "flex", flexDirection: "column", gap: 14 }}>
        <ol aria-label="Passos da emissão" style={{ display: "flex", gap: 12, listStyle: "none", margin: 0, padding: 0, fontSize: 12 }}>
          {["Para quem", "Serviços", "Conferir"].map((label, index) => (
            <li key={label} aria-current={step === index + 1 ? "step" : undefined} style={{ fontWeight: step === index + 1 ? 800 : 500, color: step === index + 1 ? "var(--color-status-info)" : "var(--color-status-draft)" }}>
              {`${index + 1}. ${label}`}
            </li>
          ))}
        </ol>
        {step === 1 ? roleField : step === 2 ? servicesField : review}
        {results}
        {footer(
          <>
            {step > 1 && !outcomes ? (
              <button type="button" className="pat-btn" onClick={() => setStep((current) => current - 1)}>
                Voltar
              </button>
            ) : null}
            {step < 3 ? (
              <button type="button" className="pat-btn pat-btn--primary" disabled={(step === 1 && role === null) || (step === 2 && chosen.length === 0)} onClick={() => setStep((current) => current + 1)}>
                Continuar
              </button>
            ) : outcomes ? null : (
              sendButton
            )}
          </>,
        )}
      </div>
    );
  }

  return (
    <div data-emissao={mode === "inline" ? "na-ficha" : "janela"} style={{
      padding: "var(--space-4) var(--space-2)",
      display: "grid",
      gridTemplateColumns: mode === "single" ? "minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1fr)" : "minmax(0, 1fr)",
      gap: "var(--space-12)",
    }}>
      {roleField}
      {servicesField}
      {mode === "single" && !outcomes ? review : null}
      <div style={{ gridColumn: "1 / -1" }}>
        {results}
        {footer(outcomes && mode === "single" ? null : sendButton)}
      </div>
    </div>
  );
}

/** Frase do resultado de um pedido aceito: a situação que o SERVIDOR gravou (nunca "emitida" por conta própria). */
export function acceptedText(status: keyof typeof FISCAL_SITUATION): string {
  if (status === "CONFIRMED") return "a prefeitura já confirmou: nota emitida.";
  // Repetição de um pedido antigo: o servidor devolve a nota daquele pedido, que já se encerrou.
  if (status === "CANCELLED" || status === "REJECTED") return `a nota deste pedido já está registrada e encerrada — ${FISCAL_SITUATION[status].label.toLocaleLowerCase("pt-BR")}.`;
  return `pedido aceito — ${FISCAL_SITUATION[status].label.toLocaleLowerCase("pt-BR")}. A prefeitura confirma depois.`;
}
