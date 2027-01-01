import { Check, TriangleAlert } from "lucide-react";
import type { CSSProperties } from "react";
import { useRef, useState } from "react";

import { Button, Checkbox, Input, Select } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { deriveSettingLabel, formatSettingUpdatedAt } from "../tenant-settings.adapter";
import { resolveTenantSettingEditor } from "../tenant-settings.presentation";
import { upsertTenantSetting } from "../tenant-settings.service";
import type { TenantSettingItem, TenantSettingsApiContext } from "../tenant-settings.types";

type SaveStatus = "idle" | "saved" | "error";

// Uma linha = um parâmetro. Responsabilidade única: manter o rascunho editável do valor, salvar
// via PUT /:key e reportar sucesso/erro. Edição só existe quando `canUpdate` (o backend decide).
export function TenantSettingRow({
  item,
  canUpdate,
  context,
  onSaved,
  onDirtyChange,
  forbidden = false,
}: {
  readonly item: TenantSettingItem;
  readonly canUpdate: boolean;
  readonly context: TenantSettingsApiContext;
  readonly onSaved?: (saved?: TenantSettingItem) => void;
  readonly onDirtyChange?: (key: string, dirty: boolean) => void;
  readonly forbidden?: boolean;
}) {
  const [localDraft, setLocalDraft] = useState<string | null>(null);
  const latestDraft = useRef<string | null>(null);
  const draft = localDraft ?? item.value;
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const label = deriveSettingLabel(item);
  const editor = resolveTenantSettingEditor(item.key);
  const fieldId = `tenant-setting-${item.key.replace(/[^a-z0-9]+/gi, "-")}`;
  const dirty = localDraft !== null && draft !== item.value;

  function changeDraft(value: string) {
    const nextDraft = value === item.value ? null : value;
    latestDraft.current = nextDraft;
    setLocalDraft(nextDraft);
    onDirtyChange?.(item.key, nextDraft !== null);
    setStatus("idle");
    setErrorMessage(null);
  }

  async function handleSave() {
    setSaving(true);
    setStatus("idle");
    setErrorMessage(null);
    try {
      const saved = await upsertTenantSetting(context, item.key, { value: draft });
      setStatus("saved");
      if (latestDraft.current === localDraft) {
        latestDraft.current = null;
        setLocalDraft(null);
        onDirtyChange?.(item.key, false);
      }
      onSaved?.(saved ?? undefined);
    } catch (error) {
      setStatus("error");
      if (error instanceof ApiError) {
        setErrorMessage(error.safeMessage);
      } else {
        setErrorMessage(error instanceof Error ? error.message : "Não foi possível salvar o parâmetro.");
      }
    } finally {
      setSaving(false);
    }
  }

  const knownOption = editor.kind === "select" && editor.options.some((option) => option.value === draft);

  if (forbidden) return localDraft === null ? null : <Input id={fieldId} label="Texto digitado" value={localDraft} readOnly />;

  return (
    <div className="tenant-setting-row ondas-tenantsettingrow-1" >
      <div>
        {item.key === "field_operations.work_hours" ? (
          <WorkHoursEditor value={draft} disabled={!canUpdate || saving} onChange={changeDraft} />
        ) : editor.kind === "select" ? (
          <>
            <Select
              id={fieldId}
              label={label}
              value={draft}
              disabled={!canUpdate}
              onChange={(event) => changeDraft(event.target.value)}
            >
              {knownOption ? null : <option value={draft}>{draft || "—"}</option>}
              {editor.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            {item.description ? <small className="ondas-tenantsettingrow-2" >{item.description}</small> : null}
          </>
        ) : (
          <Input
            id={fieldId}
            label={label}
            value={draft}
            disabled={!canUpdate}
            autoComplete="off"
            helper={item.description ?? undefined}
            onChange={(event) => changeDraft(event.target.value)}
          />
        )}
        <small className="ondas-tenantsettingrow-2" >Atualizado em {formatSettingUpdatedAt(item.updatedAt)}</small>
      </div>

      {canUpdate ? (
        <div className="ondas-tenantsettingrow-3" >
          <Button type="button" size="sm" onClick={() => void handleSave()} disabled={!dirty || saving}>
            {saving ? "Salvando…" : "Salvar"}
          </Button>
          {status === "saved" ? (
            <span role="status" className="ondas-tenantsettingrow-4" >
              <Check size={14} aria-hidden /> Salvo
            </span>
          ) : null}
          {status === "error" ? (
            <span role="alert" className="ondas-tenantsettingrow-5" >
              <TriangleAlert size={14} aria-hidden /> {errorMessage}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

type WorkHoursDraft = { days: number[]; start: string; end: string };
function WorkHoursEditor({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (value: string) => void }) {
  let hours: WorkHoursDraft | null = null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && "days" in parsed && Array.isArray(parsed.days)
      && "start" in parsed && typeof parsed.start === "string" && "end" in parsed && typeof parsed.end === "string") {
      hours = { days: parsed.days.filter((day): day is number => typeof day === "number"), start: parsed.start, end: parsed.end };
    }
  } catch { /* Sem configuração válida, nenhum nome fixo é autorizado. */ }
  const current = hours;
  const emit = (patch: Partial<WorkHoursDraft>) => onChange(JSON.stringify({ ...current, ...patch }));
  return <fieldset disabled={disabled}>
    <legend>Expediente da operação · horário de São Paulo</legend>
    <Checkbox label="Nomear o técnico fixo durante o expediente" checked={Boolean(hours)} onChange={event => onChange(event.target.checked ? JSON.stringify({ days: [1, 2, 3, 4, 5], start: "08:00", end: "18:00" }) : "null")} />
    {hours ? <>
      <Select label="Dias da semana" multiple value={hours.days.map(String)} onChange={event => emit({ days: Array.from(event.target.selectedOptions, option => Number(option.value)) })}>
        {["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"].map((day, index) => <option key={day} value={index}>{day}</option>)}
      </Select>
      <Input type="time" label="Início do expediente" value={hours.start} onChange={event => emit({ start: event.target.value })} />
      <Input type="time" label="Fim do expediente" value={hours.end} onChange={event => emit({ end: event.target.value })} />
      <small>O fim pode ser no dia seguinte. Fora do expediente, o carro sem chamado aceito aparece sem nome.</small>
    </> : <small>Sem expediente cadastrado, o carro sem chamado aceito aparece sem nome.</small>}
  </fieldset>;
}

export default TenantSettingRow;
