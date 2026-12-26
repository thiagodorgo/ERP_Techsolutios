import type { CSSProperties, FormEvent, ReactNode } from "react";
import { useState } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../../components/ui";
import type { AuctionClassification, EdictInput } from "../auction.types";

// Registro do edital da rodada (impound:transition). O edital nasce completo: rodada, classificação, referência,
// data de publicação e prazo de pelo menos 15 dias úteis (venda exige >= 15, Lei 14.133). §2.8: auctioneer_ref é
// minimizado (rótulo/máscara, nunca PII completa). O backend valida e é a autoridade; a recusa volta ao campo.
const MIN_BUSINESS_DAYS = 15;
const MAX_BUSINESS_DAYS = 3650;

const gridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "var(--space-8) var(--space-16)", alignItems: "start" };
const errorStyle: CSSProperties = { display: "block", marginTop: 4, fontSize: 12, color: "var(--color-status-danger)" };
const footerStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };

type EdictField = "round" | "classification" | "reference" | "publishedAt" | "businessDays";
type FieldErrors = Partial<Record<EdictField, string>>;

// Em que campo cada recusa do servidor aparece.
const REFUSAL_FIELD: Readonly<Record<string, EdictField>> = {
  round_number_required: "round",
  round_number_invalid: "round",
  resale_round_not_new: "round",
  classification_invalid: "classification",
  edict_reference_required: "reference",
  edict_reference_too_long: "reference",
  published_at_invalid: "publishedAt",
  edict_period_too_short: "businessDays",
  business_days_invalid: "businessDays",
};

function Field({ error, children }: { readonly error?: string; readonly children: ReactNode }) {
  return (
    <div style={{ minWidth: 0 }}>
      {children}
      {error ? (
        <span role="alert" style={errorStyle}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function EditalModal({
  defaultRound,
  usedRounds = [],
  busy,
  error,
  errorReason = null,
  onClose,
  onSubmit,
}: {
  readonly defaultRound: number;
  /** Rodadas que já têm edital: o servidor não regrava, então a tela pede outra. */
  readonly usedRounds?: readonly number[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly errorReason?: string | null;
  readonly onClose: () => void;
  readonly onSubmit: (input: EdictInput) => void;
}) {
  const [round, setRound] = useState(() => {
    const suggested = defaultRound > 0 ? defaultRound : 1;
    return String(usedRounds.includes(suggested) ? Math.max(...usedRounds) + 1 : suggested);
  });
  const [classification, setClassification] = useState("");
  const [edictReference, setEdictReference] = useState("");
  const [edictPlatform, setEdictPlatform] = useState("");
  const [publishedAt, setPublishedAt] = useState("");
  const [businessDays, setBusinessDays] = useState(String(MIN_BUSINESS_DAYS));
  const [pncpUrl, setPncpUrl] = useState("");
  const [auctioneerRef, setAuctioneerRef] = useState("");
  const [notes, setNotes] = useState("");
  const [localErrors, setLocalErrors] = useState<FieldErrors>({});

  const refusedField = errorReason ? REFUSAL_FIELD[errorReason] : undefined;
  const fieldError = (field: EdictField) => localErrors[field] ?? (refusedField === field ? (error ?? undefined) : undefined);

  function validate(): FieldErrors {
    const found: FieldErrors = {};
    const roundNumber = Number(round);
    if (!Number.isInteger(roundNumber) || roundNumber < 1) {
      found.round = "Informe uma rodada válida (número inteiro a partir de 1).";
    } else if (usedRounds.includes(roundNumber)) {
      found.round = `A ${roundNumber}ª rodada já tem edital registrado. Informe outra rodada.`;
    }
    if (!classification) found.classification = "Informe a classificação do veículo.";
    if (!edictReference.trim()) found.reference = "Informe a referência do edital.";
    if (!publishedAt.trim()) found.publishedAt = "Informe a data de publicação do edital.";
    const days = Number(businessDays);
    if (!businessDays.trim() || !Number.isInteger(days)) {
      found.businessDays = "Informe o prazo em número inteiro de dias úteis.";
    } else if (days < MIN_BUSINESS_DAYS) {
      found.businessDays = `O prazo do edital deve ser de pelo menos ${MIN_BUSINESS_DAYS} dias úteis.`;
    } else if (days > MAX_BUSINESS_DAYS) {
      found.businessDays = `O prazo do edital vai até ${MAX_BUSINESS_DAYS} dias úteis.`;
    }
    return found;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const found = validate();
    setLocalErrors(found);
    if (Object.keys(found).length > 0) return;

    onSubmit({
      roundNumber: Number(round),
      classification: classification as AuctionClassification,
      edictReference: edictReference.trim(),
      edictPlatform: edictPlatform.trim() || undefined,
      publishedAt: publishedAt.trim(),
      businessDays: Number(businessDays),
      pncpUrl: pncpUrl.trim() || undefined,
      auctioneerRef: auctioneerRef.trim() || undefined,
      notes: notes.trim() || undefined,
    });
  }

  return (
    <Modal title="Registrar edital da rodada" open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate>
        {error && !refusedField ? (
          <Alert title="Não foi possível registrar o edital" tone="danger">
            {error}
          </Alert>
        ) : null}

        <div style={gridStyle}>
          <Field error={fieldError("round")}>
            <Input label="Rodada *" value={round} onChange={(event) => setRound(event.target.value)} inputMode="numeric" required autoFocus aria-invalid={Boolean(fieldError("round"))} />
          </Field>
          <Field error={fieldError("classification")}>
            <Select label="Classificação *" value={classification} onChange={(event) => setClassification(event.target.value)} required aria-invalid={Boolean(fieldError("classification"))}>
              <option value="">Selecione</option>
              <option value="CONSERVED">Conservado</option>
              <option value="SCRAP">Sucata</option>
              <option value="UNRECOVERABLE">Inservível</option>
            </Select>
          </Field>
          <Field error={fieldError("reference")}>
            <Input
              label="Referência do edital *"
              value={edictReference}
              onChange={(event) => setEdictReference(event.target.value)}
              maxLength={200}
              placeholder="Ex.: Edital 12/2026"
              required
              aria-invalid={Boolean(fieldError("reference"))}
            />
          </Field>
          <Field error={fieldError("publishedAt")}>
            <Input label="Data de publicação *" type="date" value={publishedAt} onChange={(event) => setPublishedAt(event.target.value)} required aria-invalid={Boolean(fieldError("publishedAt"))} />
          </Field>
          <Field error={fieldError("businessDays")}>
            <Input
              label="Prazo do edital (dias úteis) *"
              value={businessDays}
              onChange={(event) => setBusinessDays(event.target.value)}
              onBlur={() => setBusinessDays((value) => (value.trim() ? value : String(MIN_BUSINESS_DAYS)))}
              type="number"
              min={15}
              inputMode="numeric"
              required
              helper="No mínimo 15 dias úteis (Lei 14.133)."
              aria-invalid={Boolean(fieldError("businessDays"))}
            />
          </Field>
          <Input label="Plataforma ou portal" value={edictPlatform} onChange={(event) => setEdictPlatform(event.target.value)} maxLength={200} />
          <Input label="Endereço no PNCP" value={pncpUrl} onChange={(event) => setPncpUrl(event.target.value)} maxLength={500} />
          <Input
            label="Referência do leiloeiro"
            value={auctioneerRef}
            onChange={(event) => setAuctioneerRef(event.target.value)}
            maxLength={200}
            helper="Use um rótulo, não dados pessoais completos."
          />
          <label className="ui-field">
            <span>Observações</span>
            <textarea className="ui-input" value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} maxLength={1000} />
          </label>
        </div>

        <footer style={footerStyle}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Registrando…" : "Registrar edital"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

export default EditalModal;
