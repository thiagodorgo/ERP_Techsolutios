import type { FormEvent } from "react";
import { useEffect, useState } from "react";

import { DetailProp } from "../../../../components/patterns";
import { Alert, Button, Card, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { correctEvaluationSheet, getInspection, listInspectionVersions } from "../processes.service";
import type { InspectionView, ProcessesApiContext } from "../processes.types";
import { CORRECTION_REASON_MIN, CorrectionReasonField } from "./CorrectionReasonField";
import { EVALUATION_PERMISSION, FUEL_OPTIONS, PLATE_OPTIONS, evaluationChanges, evaluationError, evaluationRows, evaluationValues, type EvaluationField, type EvaluationValues } from "../evaluation.logic";

export { EVALUATION_PERMISSION, FUEL_OPTIONS, PLATE_OPTIONS, evaluationRows } from "../evaluation.logic";

// B-LEG-M02-13b — Ficha de Avaliação do veículo no dossiê (6 campos). Sem a permissão a seção NÃO existe (oculta, não
// desabilitada); preencher exige `impound:inspect`. O servidor é quem autoriza e valida.
function failureMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) return "Você não tem acesso para preencher a ficha.";
  return "Não foi possível salvar a ficha. Confira a conexão e tente de novo.";
}

type EvaluationSheetProps = {
  readonly processId: string;
  readonly view: InspectionView;
  readonly context: ProcessesApiContext;
  readonly onChanged: () => void;
};

export function EvaluationSheet(props: EvaluationSheetProps) {
  return <ScopedEvaluationSheet key={JSON.stringify([props.context.tenantId, props.processId])} {...props} />;
}

function ScopedEvaluationSheet({
  processId,
  view,
  context,
  onChanged,
}: EvaluationSheetProps) {
  // Depois de salvar, a ficha mostra o que o servidor devolveu, sem esperar a página inteira recarregar.
  const [fresh, setFresh] = useState<InspectionView>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => setFresh(null), [view]);
  const current = fresh ?? view;
  if (!context.permissions?.includes(EVALUATION_PERMISSION) || !current) return null;
  const canEdit = context.permissions.includes("impound:inspect");
  const completed = Boolean(current.inspection.completedAt);

  return (
    <Card
      title="Ficha de Avaliação"
      action={
        canEdit && completed ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
            Corrigir ficha
          </Button>
        ) : undefined
      }
    >
      <div className="pat-ab-detail-grid pat-detalhe-fluido" data-ficha-avaliacao>
        {evaluationRows(current.inspection).map(([label, value]) => (
          <DetailProp key={label} label={label}>
            {value}
          </DetailProp>
        ))}
      </div>
      {open && canEdit && completed ? (
        <EvaluationDialog
          key={current.inspection.id}
          processId={processId}
          context={context}
          onClose={() => setOpen(false)}
          onSaved={async () => {
            setOpen(false);
            try {
              setFresh(await getInspection(context, processId));
            } catch {
              // A gravação valeu; a releitura falhou e a página recarrega abaixo.
            }
            onChanged();
          }}
        />
      ) : null}
    </Card>
  );
}

function EvaluationDialog({
  processId,
  context,
  onClose,
  onSaved,
}: {
  readonly processId: string;
  readonly context: ProcessesApiContext;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [basis, setBasis] = useState<{
    values: EvaluationValues;
    expectedVersion: number;
  }>();
  const [edits, setEdits] = useState<Partial<EvaluationValues>>({});
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadBasis() {
      try {
        // A versão e seus campos vêm da mesma resposta. A versão original ainda pode não estar materializada.
        const versions = await listInspectionVersions(context, processId);
        const expectedVersion = versions.currentVersion;
        const snapshot = versions.items.find((item) => item.version === expectedVersion);
        const live = snapshot ? null : await getInspection(context, processId);
        const source = snapshot?.laudo ?? live?.inspection;
        if (!source || (!snapshot && (versions.currentVersion !== 1 || !live?.inspection.completedAt))) {
          throw new Error("inspection_changed");
        }
        if (!active) return;
        setBasis({ values: evaluationValues(source), expectedVersion });
        setStale(false);
      } catch {
        if (active) setReadError("Não foi possível carregar a versão da vistoria. Tente novamente.");
      } finally {
        if (active) setReading(false);
      }
    }
    void loadBasis();
    return () => { active = false; };
  }, [attempt, context, processId]);

  const before = basis?.values;
  const values = before ? { ...before, ...edits } : null;
  const set = (key: EvaluationField) => (event: { readonly target: { readonly value: string } }) => {
    const value = event.target.value;
    setEdits((previous) => {
      const next = { ...previous };
      if (value === before?.[key]) delete next[key];
      else next[key] = value;
      return next;
    });
  };

  function reload() {
    setReading(true);
    setReadError(undefined);
    setError(null);
    setAttempt((current) => current + 1);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!basis || !before || !values || reading || readError || stale || sending) return;
    const changes = evaluationChanges(before, values);
    const invalid =
      Object.keys(changes).length === 0
        ? "Nada foi alterado na ficha."
        : (evaluationError(values, changes) ??
          (reason.trim().length < CORRECTION_REASON_MIN ? "Escreva o motivo da correção, com pelo menos 5 caracteres." : null));
    if (invalid) {
      setError(invalid);
      return;
    }
    setSending(true);
    setError(null);
    try {
      await correctEvaluationSheet(context, processId, { reason: reason.trim(), expectedVersion: basis.expectedVersion, changes });
      onSaved();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) setStale(true);
      else setError(failureMessage(failure));
      setSending(false);
    }
  }

  const legacy = (value: string, known: readonly string[]) =>
    value && !known.includes(value) ? <option value={value}>{`Valor anterior: ${value}`}</option> : null;

  return (
    <Modal title="Corrigir a Ficha de Avaliação" open onClose={onClose} size="lg">
      {reading ? <Skeleton lines={3} /> : null}
      {readError || stale ? (
        <div role="alert" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-12)", marginBottom: "var(--space-16)" }}>
          <div style={{ flex: "1 1 18rem" }}>
            <Alert tone="warning" title={readError ? "Falha ao carregar a ficha" : "A vistoria mudou enquanto a ficha estava aberta"}>
              {readError ?? "Recarregue para conferir os dados atuais. Seus campos alterados serão mantidos."}
            </Alert>
          </div>
          <div style={{ marginInlineStart: "auto" }}>
            <Button type="button" size="sm" variant="secondary" disabled={reading} onClick={reload}>Recarregar a vistoria</Button>
          </div>
        </div>
      ) : null}
      {before && values ? <form className="pat-ficha-avaliacao-form" onSubmit={(event) => void submit(event)} noValidate>
        <fieldset className="pat-form-colunas" disabled={reading || sending || stale || Boolean(readError)} style={{ border: 0, margin: "0 0 var(--space-16)", padding: 0 }}>
          <Input label="Quantidade de portas" inputMode="numeric" value={values.door_count} onChange={set("door_count")} />
          <Input label="Ano de fabricação" inputMode="numeric" value={values.manufacture_year} onChange={set("manufacture_year")} />
          <Select label="Placa" value={values.plate_condition} onChange={set("plate_condition")}>
            <option value="">Não informado</option>
            {PLATE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            {legacy(before.plate_condition, PLATE_OPTIONS.map((option) => option.value))}
          </Select>
          <Select label="Combustível" value={values.fuel_type} onChange={set("fuel_type")}>
            <option value="">Não informado</option>
            {FUEL_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
            {legacy(before.fuel_type, FUEL_OPTIONS)}
          </Select>
          <Input label="Quantidade de combustível (litros)" inputMode="decimal" value={values.fuel_quantity} onChange={set("fuel_quantity")} />
          <Select label="Tem chave" value={values.has_key} onChange={set("has_key")}>
            <option value="">Não informado</option>
            <option value="true">Sim</option>
            <option value="false">Não</option>
          </Select>
        </fieldset>
        <CorrectionReasonField id="ficha-motivo" value={reason} onChange={setReason} placeholder="Ex.: ano conferido no documento do veículo" />
        {error ? <Alert tone="danger" title="Confira a ficha">{error}</Alert> : null}
        <div className="pat-form-acoes">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={sending || reading || stale || Boolean(readError)}>
            {sending ? "Salvando..." : "Salvar ficha"}
          </Button>
        </div>
      </form> : null}
    </Modal>
  );
}
