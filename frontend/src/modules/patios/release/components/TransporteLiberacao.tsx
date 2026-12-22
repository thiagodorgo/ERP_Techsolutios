import { RefreshCw, Truck } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { Alert, Button, Card, Chip } from "../../../../components/ui";
import { createLatestRequestGate } from "../../../../hooks/latestRequestGate";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { ApiError } from "../../../../services/api/client";
import { listReboquesFromApi, updateReboque } from "../../../fleet/reboques/reboques.service";
import { getProviderVehicleKindLabel, type ReboqueItem } from "../../../fleet/reboques/reboques.types";
import {
  CARRIER_DENIAL_MESSAGES,
  CARRIER_HELP_TEXT,
  CARRIER_UNVERIFIED_MESSAGE,
  formatAuthorizationDay,
  isCarrierDenial,
  isCarrierPlate,
  normalizeCarrierPlate,
  SCREEN_OPERATION_DENIED_MESSAGE,
  TRANSPORT_MODE_LABELS,
  TRANSPORT_NOT_INFORMED,
} from "../release.adapter";
import { checkCarrier } from "../release.service";
import type { CarrierCheckDto, CarrierState, ReleaseApiContext, ReleaseDto, TransportInput, TransportMode } from "../release.types";

// B-LEG-M01-06b — como o veículo sai: conveniado ou por terceiro, com a placa do reboque. A tela avisa ANTES da autorização
// e resolve na mesma liberação (informar a validade, trocar de reboque ou usar conveniado). Nada é gravado até "Salvar
// transporte", e quem diz "autorizado" é sempre a consulta ao servidor, nunca a resposta de uma gravação.

export type CarrierCheck = {
  readonly state: CarrierState;
  readonly authorizedUntil: string | null;
  readonly recheck: (plate: string) => Promise<void>;
  readonly setState: (state: CarrierState) => void;
};

/** Situação do reboque a partir da consulta. Consulta que falhou nunca conta como autorizado. */
export function resolveCarrierState(check: CarrierCheckDto | null, checkFailed: boolean): CarrierState {
  if (checkFailed) return "unverified";
  if (!check) return "none";
  if (check.authorized && check.reason === null) return "authorized";
  return check.reason ?? "unverified";
}

/** Consulta a placa ao abrir e a cada troca. Só a consulta mais nova vale: a resposta de uma placa anterior é descartada. */
export function useCarrierCheck(context: ReleaseApiContext, processId: string, plate: string, enabled: boolean): CarrierCheck {
  const active = enabled && isCarrierPlate(plate);
  const [result, setResult] = useState<{ readonly plate: string; readonly state: CarrierState; readonly authorizedUntil: string | null } | null>(null);
  const gate = useRef(createLatestRequestGate()).current;
  const contextRef = useRef(context);
  contextRef.current = context;

  const recheck = useCallback(
    async (target: string) => {
      const ticket = gate.begin();
      let check: CarrierCheckDto | null = null;
      let checkFailed = false;
      try {
        check = await checkCarrier(contextRef.current, processId, target);
      } catch {
        checkFailed = true;
      }
      if (!gate.isLatest(ticket)) return;
      setResult({ plate: target, state: resolveCarrierState(check, checkFailed), authorizedUntil: check?.authorizedUntil ?? null });
    },
    [gate, processId],
  );
  const setState = useCallback((state: CarrierState) => setResult({ plate, state, authorizedUntil: null }), [plate]);

  useEffect(() => {
    if (active) void recheck(plate);
    return () => {
      gate.invalidate();
      setResult(null);
    };
  }, [active, plate, recheck, gate]);

  const current = active && result?.plate === plate ? result : null;
  return { state: !active ? "none" : (current?.state ?? "checking"), authorizedUntil: current?.authorizedUntil ?? null, recheck, setState };
}

const optionRow: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-20)", border: 0, padding: 0, margin: 0 };
const option: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "var(--space-8)", minHeight: 38, fontSize: "var(--text-sm)", cursor: "pointer" };
const actions: CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "end", gap: "var(--space-8)" };
const note: CSSProperties = { margin: 0, fontSize: "var(--text-sm)", color: "var(--text-secondary)" };

function StateBox({ tone, title, children }: { readonly tone: "ok" | "perigo" | "aviso"; readonly title: string; readonly children?: ReactNode }) {
  return (
    <div
      role="status"
      data-reboque={tone}
      style={{ padding: "var(--space-10) var(--space-12)", borderRadius: "var(--radius-8)", border: `1px solid var(--ps-${tone}-borda)`, background: `var(--ps-${tone}-fundo)`, color: `var(--ps-${tone})`, fontSize: "var(--text-sm)" }}
    >
      <strong>{title}</strong>
      {children ? <div>{children}</div> : null}
    </div>
  );
}

export function TransporteLiberacao({
  processId,
  context,
  release,
  savedCheck,
  canProcess,
  readOnly = false,
  busy,
  error,
  onSave,
}: {
  readonly processId: string;
  readonly context: ReleaseApiContext;
  readonly release: ReleaseDto;
  /** Consulta da placa SALVA. Mora no painel porque é ela que entra nas pré-condições. */
  readonly savedCheck: CarrierCheck;
  readonly canProcess: boolean;
  /** Depois da saída para reparo o transporte só se consulta. */
  readonly readOnly?: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSave: (input: TransportInput) => Promise<boolean>;
}) {
  const { can } = usePermissions();
  const canAuthorizeHere = can("provider_vehicles:read") && can("provider_vehicles:update");
  const editable = canProcess && !readOnly;

  // null = segue o que está gravado; assim a atualização automática não apaga o que a pessoa digitou.
  const [draftMode, setDraftMode] = useState<TransportMode | null>(null);
  const [draftPlate, setDraftPlate] = useState<string | null>(null);
  const [plateIncomplete, setPlateIncomplete] = useState(false);
  const plateRef = useRef<HTMLInputElement>(null);

  const mode = draftMode ?? release.transportMode ?? null;
  const savedPlate = normalizeCarrierPlate(release.carrierPlate);
  const plate = draftPlate === null ? savedPlate : normalizeCarrierPlate(draftPlate);
  const isSavedPlate = release.transportMode === "THIRD_PARTY" && plate === savedPlate;
  const draftCheck = useCarrierCheck(context, processId, plate, editable && mode === "THIRD_PARTY" && !isSavedPlate);
  const { state: carrierState, authorizedUntil, recheck: recheckCarrier, setState: setCarrierState } = isSavedPlate ? savedCheck : draftCheck;

  const dirty = mode !== null && (mode !== release.transportMode || (mode === "THIRD_PARTY" && plate !== savedPlate));
  const canSave = editable && !busy && dirty && (mode === "CONVENIADO" || isCarrierPlate(plate));

  async function save(): Promise<void> {
    if (!canSave || !mode) return;
    const saved = await onSave(mode === "THIRD_PARTY" ? { transportMode: mode, carrierPlate: plate } : { transportMode: mode });
    if (!saved) return;
    setDraftMode(null);
    setDraftPlate(null);
  }

  async function refreshCheck(): Promise<void> {
    setCarrierState("checking");
    await recheckCarrier(plate);
  }

  const summary = release.transportMode
    ? [release.transportModeLabel ?? TRANSPORT_MODE_LABELS[release.transportMode], release.transportMode === "THIRD_PARTY" ? release.carrierPlate : null].filter(Boolean).join(" · ")
    : null;

  return (
    <Card title="Como o veículo sai" action={summary ? <Chip tone="info">{summary}</Chip> : <Chip>{TRANSPORT_NOT_INFORMED}</Chip>}>
      <div style={{ display: "grid", gap: "var(--space-12)" }}>
        {error ? (
          <div role="alert">
            <Alert title="Não foi possível salvar o transporte" tone="danger">
              {error}
            </Alert>
          </div>
        ) : null}

        {editable ? (
          <>
            <fieldset style={optionRow}>
              <legend className="sr-only">Como o veículo sai</legend>
              {(Object.keys(TRANSPORT_MODE_LABELS) as TransportMode[]).map((value) => (
                <label key={value} style={option}>
                  <input type="radio" name="release-transport-mode" value={value} checked={mode === value} disabled={busy} onChange={() => setDraftMode(value)} />
                  {TRANSPORT_MODE_LABELS[value]}
                </label>
              ))}
            </fieldset>

            {mode === "THIRD_PARTY" ? (
              <>
                <label className="ui-field" htmlFor="release-carrier-plate" style={{ maxWidth: 260 }}>
                  <span>Placa do reboque *</span>
                  <input
                    ref={plateRef}
                    id="release-carrier-plate"
                    className="ui-input"
                    value={draftPlate ?? release.carrierPlate ?? ""}
                    maxLength={8}
                    autoComplete="off"
                    disabled={busy}
                    aria-invalid={plateIncomplete || undefined}
                    aria-describedby="release-carrier-plate-help"
                    onChange={(event) => {
                      setDraftPlate(event.target.value.toUpperCase());
                      setPlateIncomplete(false);
                    }}
                    onBlur={() => setPlateIncomplete(plate.length > 0 && !isCarrierPlate(plate))}
                  />
                  <small id="release-carrier-plate-help">{plateIncomplete ? "A placa tem 7 letras e números." : "O reboque é conferido assim que a placa fica completa."}</small>
                </label>

                {carrierState === "checking" ? <p style={note} role="status">Conferindo o reboque…</p> : null}
                {carrierState === "authorized" ? <StateBox tone="ok" title="Reboque autorizado">{`Autorizado até ${formatAuthorizationDay(authorizedUntil)}.`}</StateBox> : null}
                {carrierState === "unverified" ? (
                  <StateBox tone="aviso" title={CARRIER_UNVERIFIED_MESSAGE}>
                    <Button type="button" size="sm" variant="secondary" onClick={() => void refreshCheck()}>
                      <RefreshCw size={14} aria-hidden /> Tentar novamente
                    </Button>
                  </StateBox>
                ) : null}
                {isCarrierDenial(carrierState) ? (
                  <>
                    <StateBox tone="perigo" title={CARRIER_DENIAL_MESSAGES[carrierState]}>
                      Com este reboque a liberação não conclui. Resolva aqui mesmo:
                    </StateBox>
                    {carrierState === "not_registered" ? (
                      <p style={note}>
                        O reboque não está no cadastro ou está inativo.{" "}
                        {can("provider_vehicles:create") ? (
                          <Link className="pat-link" to="/cadastros/reboques">
                            Cadastre em Cadastros › Reboques
                          </Link>
                        ) : (
                          CARRIER_HELP_TEXT
                        )}
                      </p>
                    ) : canAuthorizeHere ? (
                      <InformarValidade
                        key={plate}
                        context={context}
                        plate={plate}
                        onSaved={refreshCheck}
                      />
                    ) : (
                      <p style={note}>{CARRIER_HELP_TEXT}</p>
                    )}
                    <div style={actions}>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          setDraftMode("THIRD_PARTY");
                          setDraftPlate("");
                          plateRef.current?.focus();
                        }}
                      >
                        Escolher outro reboque
                      </Button>
                      <Button type="button" variant="secondary" disabled={busy} onClick={() => setDraftMode("CONVENIADO")}>
                        Usar transporte conveniado
                      </Button>
                    </div>
                  </>
                ) : null}
              </>
            ) : null}

            <div style={{ ...actions, justifyContent: "flex-end", alignItems: "center" }}>
              {dirty ? <span style={note}>Alteração ainda não salva.</span> : null}
              <Button type="button" onClick={() => void save()} disabled={!canSave} aria-label="Salvar transporte">
                <Truck size={15} aria-hidden /> {busy ? "Salvando…" : "Salvar transporte"}
              </Button>
            </div>
          </>
        ) : (
          <p style={note}>
            {summary ?? `${TRANSPORT_NOT_INFORMED}.`}
            {readOnly ? " O veículo já saiu: o transporte não muda mais." : ""}
          </p>
        )}
      </div>
    </Card>
  );
}

function validityErrorMessage(cause: unknown): string {
  if (cause instanceof ApiError && cause.reason === "screen_permission_required") return SCREEN_OPERATION_DENIED_MESSAGE;
  if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) return `Você não pode alterar este reboque. ${CARRIER_HELP_TEXT}`;
  if (cause instanceof ApiError && cause.status === 400) return "Data inválida. Confira a data e informe de novo.";
  return "Não foi possível gravar a validade. Tente de novo.";
}

/** Só para quem altera Reboques: acha o cadastro ativo da placa e grava a data que a pessoa informar, sem sugestão. */
function InformarValidade({ context, plate, onSaved }: { readonly context: ReleaseApiContext; readonly plate: string; readonly onSaved: () => Promise<void> }) {
  const [found, setFound] = useState<{ readonly status: "loading" | "error" | "ready"; readonly items: readonly ReboqueItem[] }>({ status: "loading", items: [] });
  const [attempt, setAttempt] = useState(0);
  const [vehicleId, setVehicleId] = useState("");
  const [date, setDate] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const contextRef = useRef(context);
  contextRef.current = context;

  useEffect(() => {
    let current = true;
    setFound({ status: "loading", items: [] });
    void listReboquesFromApi(contextRef.current, { search: plate, limit: 50 }).then((data) => {
      if (!current) return;
      // A lista responde "fallback" quando a consulta falha: é erro, nunca "não achei".
      if (data.source === "fallback") setFound({ status: "error", items: [] });
      else setFound({ status: "ready", items: data.items.filter((item) => item.isActive && normalizeCarrierPlate(item.plate) === plate) });
    });
    return () => {
      current = false;
    };
  }, [plate, attempt]);

  if (found.status === "loading") return <p style={note} role="status">Procurando o cadastro do reboque…</p>;
  if (found.status === "error") {
    return (
      <StateBox tone="aviso" title="Não foi possível consultar o cadastro de Reboques">
        <p style={{ margin: "0 0 var(--space-8)" }}>
          Se continuar, informe a validade em <Link className="pat-link" to="/cadastros/reboques">Cadastros › Reboques</Link> e volte aqui.
        </p>
        <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt((value) => value + 1)}>
          <RefreshCw size={14} aria-hidden /> Tentar novamente
        </Button>
      </StateBox>
    );
  }
  // O reboque existe, mas é de um prestador que esta pessoa não vê.
  if (found.items.length === 0) return <p style={note}>{CARRIER_HELP_TEXT}</p>;

  const chosenId = found.items.length === 1 ? found.items[0].id : vehicleId;

  async function submit(): Promise<void> {
    if (savingRef.current || !chosenId || !date) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await updateReboque(contextRef.current, chosenId, { authorizedUntil: date });
      await onSaved();
    } catch (cause) {
      setError(validityErrorMessage(cause));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: "var(--space-8)" }} data-informar-validade="">
      {found.items.length > 1 ? (
        <fieldset style={{ ...optionRow, gap: "var(--space-4) var(--space-20)" }}>
          <legend style={{ ...note, fontWeight: 700 }}>Há mais de um cadastro com esta placa. Qual deles?</legend>
          {found.items.map((item) => (
            <label key={item.id} style={option}>
              <input type="radio" name="release-carrier-vehicle" value={item.id} checked={chosenId === item.id} onChange={() => setVehicleId(item.id)} />
              {`${getProviderVehicleKindLabel(item.kind)} · ${item.authorizedUntil ? `autorizado até ${formatAuthorizationDay(item.authorizedUntil)}` : "sem data"}`}
            </label>
          ))}
        </fieldset>
      ) : null}
      <div style={actions}>
        <label className="ui-field" htmlFor="release-carrier-until">
          <span>Autorizado até *</span>
          <input id="release-carrier-until" className="ui-input" type="date" value={date} disabled={saving} onChange={(event) => setDate(event.target.value)} />
        </label>
        <Button type="button" onClick={() => void submit()} disabled={saving || !chosenId || !date} aria-label="Informar validade do reboque">
          {saving ? "Gravando…" : "Informar validade"}
        </Button>
      </div>
      {error ? (
        <p style={{ ...note, color: "var(--ps-perigo)" }} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default TransporteLiberacao;
