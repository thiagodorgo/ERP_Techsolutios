import type { FormEvent } from "react";
import { useEffect, useState } from "react";

import { DetailProp } from "../../../../components/patterns";
import { Alert, Button, Card, Input, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { correctEvaluationSheet, getInspection, listInspectionVersions, saveInspection } from "../processes.service";
import type { InspectionData, InspectionView, ProcessesApiContext } from "../processes.types";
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

export function evaluationValues(data: InspectionData): EvaluationValues {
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
  if (error instanceof ApiError && error.status === 409) {
    return "A vistoria mudou enquanto a ficha estava aberta. Feche, confira os dados atuais e preencha de novo.";
  }
  return "Não foi possível salvar a ficha. Confira a conexão e tente de novo.";
}

export function EvaluationSheet({
  processId,
  view,
  context,
  onChanged,
}: {
  readonly processId: string;
  readonly view: InspectionView;
  readonly context: ProcessesApiContext;
  readonly onChanged: () => void;
}) {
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
  const [before] = useState(() => evaluationValues(view.inspection));
  const [values, setValues] = useState(before);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const completed = Boolean(view.inspection.completedAt);
  const set = (key: Key) => (event: { readonly target: { readonly value: string } }) => setValues((prev) => ({ ...prev, [key]: event.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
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
      if (completed) {
        const { currentVersion } = await listInspectionVersions(context, processId);
        await correctEvaluationSheet(context, processId, { reason: reason.trim(), expectedVersion: currentVersion, changes });
      } else {
        await saveInspection(context, processId, changes, view.draftRevision ?? undefined);
      }
      onSaved();
    } catch (failure) {
      setError(failureMessage(failure));
      setSending(false);
    }
  }

  const legacy = (value: string, known: readonly string[]) =>
    value && !known.includes(value) ? <option value={value}>{`Valor anterior: ${value}`}</option> : null;

  return (
    <Modal title={completed ? "Corrigir a Ficha de Avaliação" : "Preencher a Ficha de Avaliação"} open onClose={onClose} size="lg">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <div className="pat-form-colunas">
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
        </div>
        {completed ? (
          <CorrectionReasonField id="ficha-motivo" value={reason} onChange={setReason} placeholder="Ex.: ano conferido no documento do veículo" />
        ) : null}
        {error ? <Alert tone="danger" title="Confira a ficha">{error}</Alert> : null}
        <div className="pat-form-acoes">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={sending}>
            {sending ? "Salvando..." : "Salvar ficha"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
