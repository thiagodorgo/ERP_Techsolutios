import type { FormEvent } from "react";
import { useEffect, useState } from "react";

import { DetailProp } from "../../../../components/patterns";
import { Alert, Button, Card, Input, Modal, Select, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { correctEvaluationSheet, getInspection, listInspectionVersions, saveInspection } from "../processes.service";
import type { InspectionAssessmentFields, InspectionData, InspectionView, ProcessesApiContext } from "../processes.types";
import { CORRECTION_REASON_MIN, CorrectionReasonField } from "./CorrectionReasonField";

// B-LEG-M02-13b — Ficha de Avaliação do veículo no dossiê (6 campos). Sem a permissão a seção NÃO existe (oculta, não
// desabilitada); preencher exige `impound:inspect`. O servidor é quem autoriza e valida.
export const EVALUATION_PERMISSION = "screen:patios:processo:ficha-avaliacao";

/** Lista fechada decidida pelo dono, nesta ordem. */
export const FUEL_OPTIONS = ["Gasolina", "Álcool (etanol)", "Diesel", "GNV", "Outro"] as const;

export const PLATE_OPTIONS = [
  { value: "S", label: "Sim" },
  { value: "N", label: "Não" },
  { value: "A", label: "Avariado" },
] as const;

type Key = "door_count" | "manufacture_year" | "plate_condition" | "fuel_type" | "fuel_quantity" | "has_key";
export type EvaluationValues = Record<Key, string>;

export function evaluationValues(data: InspectionAssessmentFields): EvaluationValues {
  return {
    door_count: data.doorCount == null ? "" : String(data.doorCount),
    manufacture_year: data.manufactureYear == null ? "" : String(data.manufactureYear),
    plate_condition: data.plateCondition ?? "",
    fuel_type: data.fuelType ?? "",
    fuel_quantity: data.fuelQuantity == null ? "" : data.fuelQuantity.replace(".", ","),
    has_key: data.hasKey == null ? "" : String(data.hasKey),
  };
}

/** Só o que a pessoa mexeu. Campo intocado não viaja: valor antigo fora da lista fica byte a byte como está. */
export function evaluationChanges(before: EvaluationValues, after: EvaluationValues): Record<string, string> {
  const changes: Record<string, string> = {};
  for (const key of Object.keys(before) as Key[]) {
    if (after[key] !== before[key]) changes[key] = after[key].trim();
  }
  return changes;
}

function listed(value: string | null | undefined, options: readonly { readonly value: string; readonly label: string }[]): string {
  if (!value) return "Não informado";
  return options.find((option) => option.value === value)?.label ?? `Valor anterior: ${value}`;
}

const fuelAsOptions = FUEL_OPTIONS.map((label) => ({ value: label, label }));

export function evaluationRows(data: InspectionData): readonly (readonly [string, string])[] {
  return [
    ["Quantidade de portas", data.doorCount == null ? "Não informado" : String(data.doorCount)],
    ["Ano de fabricação", data.manufactureYear == null ? "Não informado" : String(data.manufactureYear)],
    ["Placa", listed(data.plateCondition, PLATE_OPTIONS)],
    ["Combustível", listed(data.fuelType, fuelAsOptions)],
    ["Quantidade de combustível", data.fuelQuantity == null ? "Não informado" : `${data.fuelQuantity.replace(".", ",")} litros`],
    ["Tem chave", data.hasKey == null ? "Não informado" : data.hasKey ? "Sim" : "Não"],
  ];
}

export function evaluationError(values: EvaluationValues, changes: Record<string, string>, currentYear = new Date().getUTCFullYear()): string | null {
  const doors = values.door_count.trim();
  if ("door_count" in changes && doors !== "" && !/^\d{1,2}$/.test(doors)) return "Portas: informe um número inteiro de 0 a 99.";
  const year = values.manufacture_year.trim();
  if ("manufacture_year" in changes && year !== "" && !(/^\d{4}$/.test(year) && Number(year) >= 1900 && Number(year) <= currentYear + 1)) {
    return `Ano de fabricação: informe um ano de 1900 a ${currentYear + 1}.`;
  }
  const litres = values.fuel_quantity.trim();
  if ("fuel_quantity" in changes && litres !== "" && !(/^\d+([.,]\d+)?$/.test(litres) && Number(litres.replace(",", ".")) <= 9_999_999.9)) {
    return "Quantidade de combustível: informe os litros, por exemplo 12,5.";
  }
  return null;
}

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
        canEdit ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
            {completed ? "Corrigir ficha" : "Preencher ficha"}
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
      {open ? (
        <EvaluationDialog
          key={current.inspection.id}
          processId={processId}
          view={current}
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
  view,
  context,
  onClose,
  onSaved,
}: {
  readonly processId: string;
  readonly view: NonNullable<InspectionView>;
  readonly context: ProcessesApiContext;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [basis, setBasis] = useState<{
    values: EvaluationValues;
    expectedVersion: number | null;
    draftRevision?: string;
  }>();
  const [edits, setEdits] = useState<Partial<EvaluationValues>>({});
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const completed = Boolean(view.inspection.completedAt);

  useEffect(() => {
    let active = true;
    async function loadBasis() {
      try {
        // A versão e seus campos vêm da mesma resposta. A versão original ainda pode não estar materializada.
        const versions = completed ? await listInspectionVersions(context, processId) : null;
        const expectedVersion = versions?.currentVersion ?? null;
        const snapshot = versions?.items.find((item) => item.version === expectedVersion);
        const live = snapshot ? null : await getInspection(context, processId);
        const source = snapshot?.laudo ?? live?.inspection;
        if (!source || (!snapshot && versions && versions.currentVersion !== 1) ||
            (!snapshot && Boolean(live?.inspection.completedAt) !== completed)) {
          throw new Error("inspection_changed");
        }
        if (!active) return;
        setBasis({ values: evaluationValues(source), expectedVersion, draftRevision: live?.draftRevision });
        setStale(false);
      } catch {
        if (active) setReadError("Não foi possível carregar a versão da vistoria. Tente novamente.");
      } finally {
        if (active) setReading(false);
      }
    }
    void loadBasis();
    return () => { active = false; };
  }, [attempt, completed, context, processId]);

  const before = basis?.values;
  const values = before ? { ...before, ...edits } : null;
  const set = (key: Key) => (event: { readonly target: { readonly value: string } }) => {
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
          (completed && reason.trim().length < CORRECTION_REASON_MIN ? "Escreva o motivo da correção, com pelo menos 5 caracteres." : null));
    if (invalid) {
      setError(invalid);
      return;
    }
    setSending(true);
    setError(null);
    try {
      if (basis.expectedVersion !== null) {
        await correctEvaluationSheet(context, processId, { reason: reason.trim(), expectedVersion: basis.expectedVersion, changes });
      } else {
        await saveInspection(context, processId, changes, basis.draftRevision);
      }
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
    <Modal title={completed ? "Corrigir a Ficha de Avaliação" : "Preencher a Ficha de Avaliação"} open onClose={onClose} size="lg">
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
        {completed ? (
          <CorrectionReasonField id="ficha-motivo" value={reason} onChange={setReason} placeholder="Ex.: ano conferido no documento do veículo" />
        ) : null}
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
