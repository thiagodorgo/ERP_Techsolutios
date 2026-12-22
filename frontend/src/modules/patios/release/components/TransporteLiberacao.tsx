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

function transportOf(release: Pick<ReleaseDto, "transportMode" | "carrierPlate">): string {
  if (!release.transportMode) return "";
  return release.transportMode === "THIRD_PARTY" ? `${TRANSPORT_MODE_LABELS.THIRD_PARTY} · ${normalizeCarrierPlate(release.carrierPlate)}` : TRANSPORT_MODE_LABELS.CONVENIADO;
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

export type ServerChange = { readonly key: string; readonly label: string; readonly now: string; readonly mine: string };

/** Outra pessoa gravou enquanto esta editava: mostra os dois valores e só grava por cima com confirmação. */
export function MudouNoServidor({ items, note: text, onKeepSaved, onOverwrite }: { readonly items: readonly ServerChange[]; readonly note?: string; readonly onKeepSaved: () => void; readonly onOverwrite?: () => void }) {
  return (
    <div role="alert" data-mudou-no-servidor="" style={{ display: "grid", gap: "var(--space-8)", padding: "var(--space-12)", borderRadius: "var(--radius-8)", border: "1px solid var(--ps-aviso-borda)", background: "var(--ps-aviso-fundo)", color: "var(--ps-aviso)", fontSize: "var(--text-sm)" }}>
      <strong>Outra pessoa mudou estes dados enquanto você editava</strong>
      <ul style={{ margin: 0, paddingLeft: "var(--space-20)" }}>
        {items.map((item) => (
          <li key={item.key}>{`${item.label}: gravado agora "${item.now}"; você informou "${item.mine}".`}</li>
        ))}
      </ul>
      <span>{text ?? "Nada foi gravado ainda. Qual vale?"}</span>
      <div style={actions}>
        <Button type="button" variant="secondary" onClick={onKeepSaved}>
          Ficar com o que está gravado
        </Button>
        {onOverwrite ? (
          <Button type="button" onClick={onOverwrite}>
            Gravar o que eu informei
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function NaoConferido() {
  return (
    <p role="alert" style={{ ...note, color: "var(--ps-perigo)" }}>
      Não foi possível conferir os dados no servidor. Nada foi gravado e o que você informou continua aqui. Tente salvar de novo.
    </p>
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
  readCurrent,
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
  /** Relê a liberação antes de gravar; `undefined` = não deu para reler, e nada é gravado. */
  readonly readCurrent?: () => Promise<ReleaseDto | undefined>;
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
  // O transporte gravado quando a pessoa começou a mexer.
  const baseRef = useRef<string | null>(null);
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const [unread, setUnread] = useState(false);
  const [conflict, setConflict] = useState<(ServerChange & { readonly raw: string }) | null>(null);
  const edit = (change: { readonly mode?: TransportMode; readonly plate?: string }) => {
    if (draftMode === null && draftPlate === null) baseRef.current = transportOf(release);
    setConflict(null);
    if (change.mode !== undefined) setDraftMode(change.mode);
    if (change.plate !== undefined) setDraftPlate(change.plate);
  };

  const mode = draftMode ?? release.transportMode ?? null;
  const savedPlate = normalizeCarrierPlate(release.carrierPlate);
  const plate = draftPlate === null ? savedPlate : normalizeCarrierPlate(draftPlate);
  const isSavedPlate = release.transportMode === "THIRD_PARTY" && plate === savedPlate;
  const draftCheck = useCarrierCheck(context, processId, plate, editable && mode === "THIRD_PARTY" && !isSavedPlate);
  const { state: carrierState, authorizedUntil, recheck: recheckCarrier, setState: setCarrierState } = isSavedPlate ? savedCheck : draftCheck;

  const dirty = mode !== null && (mode !== release.transportMode || (mode === "THIRD_PARTY" && plate !== savedPlate));
  const canSave = editable && !busy && !checking && dirty && (mode === "CONVENIADO" || isCarrierPlate(plate));

  function dropDrafts(): void {
    setDraftMode(null);
    setDraftPlate(null);
    setConflict(null);
  }

  async function save(accepted?: string): Promise<void> {
    if (!canSave || !mode || checkingRef.current) return;
    if (readCurrent) {
      checkingRef.current = true;
      setChecking(true);
      setUnread(false);
      try {
        const fresh = await readCurrent();
        if (!fresh) {
          setUnread(true);
          return;
        }
        const now = transportOf(fresh);
        const mine = transportOf({ transportMode: mode, carrierPlate: plate });
        if (now !== baseRef.current && now !== mine && now !== accepted) {
          setConflict({ key: "transport", label: "Como o veículo sai", now: now || TRANSPORT_NOT_INFORMED, mine, raw: now });
          return;
        }
        setConflict(null);
      } finally {
        checkingRef.current = false;
        setChecking(false);
      }
    }
    const saved = await onSave(mode === "THIRD_PARTY" ? { transportMode: mode, carrierPlate: plate } : { transportMode: mode });
    if (saved) dropDrafts();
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
                  <input type="radio" name="release-transport-mode" value={value} checked={mode === value} disabled={busy} onChange={() => edit({ mode: value })} />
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
                      edit({ plate: event.target.value.toUpperCase() });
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
                        onChangedElsewhere={() => recheckCarrier(plate)}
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
                          edit({ mode: "THIRD_PARTY", plate: "" });
                          plateRef.current?.focus();
                        }}
                      >
                        Escolher outro reboque
                      </Button>
                      <Button type="button" variant="secondary" disabled={busy} onClick={() => edit({ mode: "CONVENIADO" })}>
                        Usar transporte conveniado
                      </Button>
                    </div>
                  </>
                ) : null}
              </>
            ) : null}

            {unread ? <NaoConferido /> : null}
            {conflict ? <MudouNoServidor items={[conflict]} onKeepSaved={dropDrafts} onOverwrite={() => void save(conflict.raw)} /> : null}

            <div style={{ ...actions, justifyContent: "flex-end", alignItems: "center" }}>
              {dirty ? <span style={note}>Alteração ainda não salva.</span> : null}
              <Button type="button" onClick={() => void save()} disabled={!canSave} aria-label="Salvar transporte">
                <Truck size={15} aria-hidden /> {busy ? "Salvando…" : checking ? "Conferindo…" : "Salvar transporte"}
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

/** Cadastros ativos da placa. A lista responde "fallback" quando a consulta falha: é erro (null), nunca "não achei". */
async function findActiveVehicles(context: ReleaseApiContext, plate: string): Promise<ReboqueItem[] | null> {
  const data = await listReboquesFromApi(context, { search: plate, limit: 50 });
  return data.source === "fallback" ? null : data.items.filter((item) => item.isActive && normalizeCarrierPlate(item.plate) === plate);
}

/** Só para quem altera Reboques: acha o cadastro ativo da placa e grava a data que a pessoa informar, sem sugestão. */
function InformarValidade({ context, plate, onSaved, onChangedElsewhere }: { readonly context: ReleaseApiContext; readonly plate: string; readonly onSaved: () => Promise<void>; readonly onChangedElsewhere: () => Promise<void> }) {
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
    void findActiveVehicles(contextRef.current, plate).then((items) => {
      if (!current) return;
      setFound(items ? { status: "ready", items } : { status: "error", items: [] });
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
      // Outra pessoa pode ter informado a data enquanto esta tela estava aberta: relê antes de gravar por cima.
      const fresh = await findActiveVehicles(contextRef.current, plate);
      const now = fresh?.find((item) => item.id === chosenId);
      if (!fresh || !now) {
        setError("Não foi possível conferir o cadastro do reboque. Nada foi gravado. Tente de novo.");
        return;
      }
      const seen = formatAuthorizationDay(found.items.find((item) => item.id === chosenId)?.authorizedUntil);
      if (formatAuthorizationDay(now.authorizedUntil) !== seen) {
        setFound({ status: "ready", items: fresh });
        setError(`Outra pessoa já mudou a validade deste reboque: agora está ${now.authorizedUntil ? `até ${formatAuthorizationDay(now.authorizedUntil)}` : "sem data"}. Nada foi gravado. Confira e informe de novo se ainda for preciso.`);
        await onChangedElsewhere();
        return;
      }
      await updateReboque(contextRef.current, chosenId, { authorizedUntil: date });
      // A data que esta pessoa acabou de gravar não é mudança de outra: a próxima comparação parte dela.
      setFound({ status: "ready", items: fresh.map((item) => (item.id === chosenId ? { ...item, authorizedUntil: date } : item)) });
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
