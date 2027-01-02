import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { Button, Input, Select } from "../../../../components/ui";
import { vehicleChoicePayload } from "../../dispatches/components/DispatchVehiclePicker";
import { DispatchActionDialog } from "../../dispatches/components/DispatchActionDialog";
import { getDispatchStatusLabel } from "../../dispatches/dispatches.adapter";
import type { DispatchListItem, DispatchReassignPayload, DispatchStatus } from "../../dispatches/dispatches.types";
import type { AllocationVehicle } from "../vehicle-assignments.service";
import {
  DispatchProperty,
  DispatchVehicleSelect,
  formatTravel,
  type DispatchBoxCall,
  type DispatchConfirmRequest,
  type DispatchTechnicianOption,
} from "./OperationsDispatchForm";

/** Resposta de uma gravação. A janela decide o que mostrar; quem grava nunca fecha janela. */
export type DispatchOutcome = {
  readonly kind: "ok" | "stale" | "vehicle-choice" | "refused" | "unconfirmed";
  readonly message?: string;
};

type Submit<Value> = (value: Value) => Promise<DispatchOutcome>;

export type DispatchWindow =
  | {
    readonly kind: "confirm";
    readonly request: DispatchConfirmRequest;
    readonly technician?: DispatchTechnicianOption;
    /** Presente só quando o chamado tem rascunho: a viatura gravada (null = sem viatura), sem seletor. */
    readonly draftVehiclePlate?: string | null;
    readonly onSubmit: Submit<DispatchConfirmRequest>;
  }
  | {
    readonly kind: "status";
    readonly technicianName: string;
    readonly status: DispatchStatus;
    /** Só as próximas aceitas pelo servidor (`nextDispatchStatuses`). */
    readonly options: readonly DispatchStatus[];
    readonly onSubmit: Submit<{ readonly status: DispatchStatus; readonly observation?: string }>;
  }
  | {
    readonly kind: "cancel";
    readonly technicianName: string;
    readonly status: DispatchStatus;
    readonly onSubmit: Submit<{ readonly reason: string; readonly observation?: string }>;
  }
  | {
    readonly kind: "technician";
    readonly technicianName: string;
    readonly currentOperatorUserId: string;
    readonly currentVehiclePlate?: string | null;
    readonly technicians: readonly DispatchTechnicianOption[];
    readonly onSubmit: Submit<DispatchReassignPayload>;
  }
  | {
    readonly kind: "vehicle";
    readonly technicianName: string;
    readonly operatorUserId: string;
    readonly currentVehicleId?: string | null;
    readonly currentVehiclePlate?: string | null;
    readonly onSubmit: Submit<{ readonly towVehicleId?: string | null }>;
  };

export type OperationsDispatchWindowsProps = {
  /** `null` = nenhuma janela. Troque a `key` ao trocar de chamado. */
  readonly window: DispatchWindow | null;
  readonly call: DispatchBoxCall | null | undefined;
  readonly vehicles: readonly AllocationVehicle[];
  readonly close: () => void;
  /** A releitura viu que outra pessoa mudou o chamado: a janela não fecha, o gravar para até conferir. */
  readonly changedElsewhere?: boolean;
  /** Despacho do chamado como a última leitura o trouxe: diz se o que foi enviado já valeu. */
  readonly current?: DispatchListItem;
  /** A releitura tirou o chamado da lista: a janela fica, com o que foi digitado, e não envia. */
  readonly gone?: boolean;
  readonly onAcknowledge?: () => void;
};

const REFUSALS = {
  stale: "Atualizado por outra pessoa",
  "vehicle-choice": "Escolha a viatura.",
  refused: "Não foi possível concluir. Nada foi gravado.",
  unconfirmed: "Não foi possível confirmar a alteração.",
} as const;

// `landscape` entra como espalhamento: o tipo do diálogo é quem o declara.
const LANDSCAPE = { landscape: true };

type WindowProps = Omit<OperationsDispatchWindowsProps, "window" | "call"> & { readonly call: DispatchBoxCall };

const CLOSED: readonly DispatchStatus[] = ["completed", "cancelled", "failed"];

/** `applied`: a releitura mostra que o envio desta janela já vale; nada mais é enviado. */
function useOutcome({ close, changedElsewhere, gone, onAcknowledge }: WindowProps, applied?: string | false) {
  const [issue, setIssue] = useState<DispatchOutcome>();
  const stale = changedElsewhere || issue?.kind === "stale";
  const alert = applied ? <p className="opmap-dsp-note" role="status">{applied}</p>
    : gone ? <p className="opmap-dsp-note" role="alert">Chamado encerrado ou fora da lista</p>
    : stale ? (
    <div className="opmap-dsp-note" role="alert">
      <span>{REFUSALS.stale}</span>
      <Button type="button" size="sm" variant="secondary" onClick={() => { setIssue(undefined); onAcknowledge?.(); }}>Conferir</Button>
    </div>
  ) : issue && issue.kind !== "ok" ? <p className="opmap-dsp-error" role="alert">{issue.message ?? REFUSALS[issue.kind]}</p> : null;

  async function run(write: () => Promise<DispatchOutcome>): Promise<DispatchOutcome> {
    setIssue(undefined);
    let outcome: DispatchOutcome;
    try { outcome = await write(); } catch { outcome = { kind: "unconfirmed" }; }
    if (outcome.kind === "ok") close();
    else setIssue(outcome);
    return outcome;
  }

  return { alert, stale: Boolean(stale || gone || applied), run };
}

function focusLater(container: RefObject<HTMLElement | null>, selector: string) {
  // O diálogo só destrava os campos depois que a gravação volta.
  setTimeout(() => container.current?.querySelector<HTMLElement>(selector)?.focus(), 0);
}

function ConfirmWindow(props: WindowProps & { readonly spec: Extract<DispatchWindow, { kind: "confirm" }> }) {
  const { call, spec, vehicles, close } = props;
  const [request, setRequest] = useState(spec.request);
  // A intenção enviada (rascunho a ativar ou despacho novo, e a situação) não muda com a releitura.
  const [sent, setSent] = useState<{ readonly plate: string | null | undefined; readonly request: DispatchConfirmRequest }>();
  const [frozen, setFrozen] = useState(false);
  const draftPlate = frozen ? sent?.plate : spec.draftVehiclePlate;
  const draft = draftPlate !== undefined;
  const dispatch = props.current;
  const applied = sent && dispatch && dispatch.operatorUserId === sent.request.operatorUserId && !CLOSED.includes(dispatch.status)
    && (dispatch.status === "draft") === (sent.request.status === "draft")
    && (sent.request.status === "draft" ? "Rascunho já salvo" : "Despacho já registrado");
  const { alert, stale, run } = useOutcome(props, applied);
  const technician = spec.technician;
  return (
    <DispatchActionDialog {...LANDSCAPE} title="Confirmar despacho" submitLabel="Despachar" busyLabel="Despachando…" close={close} issue={alert} blocked={stale}
      submit={async () => {
        const next = draft ? { ...request, vehicle: "", status: "assigned" as const } : request;
        setSent({ plate: draftPlate, request: next });
        const outcome = await run(() => spec.onSubmit(next));
        // "Atualizado por outra pessoa" é recusado antes de gravar: a janela ainda pode se ajustar.
        if (outcome.kind !== "stale") setFrozen(true);
      }}>
      <div className="opmap-dsp-window">
        <dl className="opmap-dsp-props opmap-dsp-props--three">
          <DispatchProperty label="Chamado" value={call.code} />
          <DispatchProperty label="Técnico" value={technician?.name ?? request.operatorName ?? "Nome indisponível"} />
          <DispatchProperty label="Distância" value={(technician && formatTravel(technician)) ?? "Sem posição"} />
          <DispatchProperty label={call.agency ? "Órgão" : "Cliente"} value={call.agency ?? call.customerName} />
          <DispatchProperty label="Situação do técnico" value={technician?.statusLabel} />
          <DispatchProperty label="Local" value={call.address} />
          {draft ? <DispatchProperty label="Viatura" value={draftPlate ?? "Sem viatura"} /> : null}
        </dl>
        <div className={draft ? "opmap-dsp-fields opmap-dsp-fields--one" : "opmap-dsp-fields"}>
          {draft ? null : (
            <>
              <DispatchVehicleSelect vehicles={vehicles} value={request.vehicle} onChange={(vehicle) => setRequest({ ...request, vehicle })} operatorUserId={request.operatorUserId} orderVehicleId={call.orderVehicleId} allowAutomatic={!request.vehicleRequired} />
              <Select label="Situação inicial" value={request.status} onChange={(event) => setRequest({ ...request, status: event.target.value as DispatchConfirmRequest["status"] })}>
                <option value="assigned">Atribuído</option>
                <option value="draft">Rascunho</option>
              </Select>
            </>
          )}
          <Input label="Observação" maxLength={200} value={request.observation} onChange={(event) => setRequest({ ...request, observation: event.target.value })} />
        </div>
      </div>
    </DispatchActionDialog>
  );
}

function CurrentDispatch({ call, technicianName, status, children }: { call: DispatchBoxCall; technicianName: string; status?: DispatchStatus; children?: ReactNode }) {
  return (
    <dl className="opmap-dsp-props opmap-dsp-props--three">
      <DispatchProperty label="Chamado" value={call.code} />
      <DispatchProperty label={status ? "Técnico" : "Técnico atual"} value={technicianName} />
      {status ? <DispatchProperty label="Situação atual" value={getDispatchStatusLabel(status)} /> : null}
      {children}
    </dl>
  );
}

function StatusWindow(props: WindowProps & { readonly spec: Extract<DispatchWindow, { kind: "status" }> }) {
  const { call, spec, close } = props;
  // A situação escolhida ao abrir não é trocada por outra quando a releitura muda as opções.
  const [picked, setPicked] = useState<DispatchStatus | undefined>(() => spec.options[0]);
  const [observation, setObservation] = useState("");
  const chosen = picked && spec.options.includes(picked) ? picked : undefined;
  const [sent, setSent] = useState<DispatchStatus>();
  const { alert, stale, run } = useOutcome(props, sent && props.current?.status === sent && "Situação já alterada");
  return (
    <DispatchActionDialog {...LANDSCAPE} title="Mudar situação" submitLabel="Salvar situação" busyLabel="Salvando…" close={close} issue={alert} blocked={stale || !chosen}
      submit={async () => { if (chosen) { setSent(chosen); await run(() => spec.onSubmit({ status: chosen, ...(observation.trim() ? { observation: observation.trim() } : {}) })); } }}>
      <div className="opmap-dsp-window">
        <CurrentDispatch call={call} technicianName={spec.technicianName} status={spec.status} />
        <div className="opmap-dsp-fields opmap-dsp-fields--two">
          <Select label="Nova situação" value={chosen ?? ""} onChange={(event) => setPicked(event.target.value as DispatchStatus)}>
            {!chosen ? <option value="" disabled>Escolha a situação</option> : null}
            {spec.options.map((status) => <option key={status} value={status}>{getDispatchStatusLabel(status)}</option>)}
          </Select>
          <Input label="Observação" maxLength={200} value={observation} onChange={(event) => setObservation(event.target.value)} />
        </div>
      </div>
    </DispatchActionDialog>
  );
}

function CancelWindow(props: WindowProps & { readonly spec: Extract<DispatchWindow, { kind: "cancel" }> }) {
  const { call, spec, close } = props;
  const [sent, setSent] = useState(false);
  const { alert, stale, run } = useOutcome(props, sent && props.current?.status === "cancelled" && "Despacho já cancelado");
  const [reason, setReason] = useState("");
  const [observation, setObservation] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => { if (reasonMissing) focusLater(fields, "input"); }, [reasonMissing]);

  async function submit() {
    if (!reason.trim()) return setReasonMissing(true);
    setSent(true);
    await run(() => spec.onSubmit({ reason: reason.trim(), ...(observation.trim() ? { observation: observation.trim() } : {}) }));
  }

  return (
    <DispatchActionDialog {...LANDSCAPE} title="Cancelar despacho" submitLabel="Cancelar despacho" busyLabel="Cancelando…" close={close} issue={alert} blocked={stale} submit={submit}>
      <div className="opmap-dsp-window opmap-dsp-window--cancel">
        <CurrentDispatch call={call} technicianName={spec.technicianName} status={spec.status} />
        <div className="opmap-dsp-fields opmap-dsp-fields--two" ref={fields}>
          <Input label="Motivo do cancelamento" maxLength={200} value={reason} aria-invalid={reasonMissing || undefined}
            onChange={(event) => { setReason(event.target.value); setReasonMissing(false); }} />
          <Input label="Observação" maxLength={200} value={observation} onChange={(event) => setObservation(event.target.value)} />
        </div>
        {reasonMissing ? <p className="opmap-dsp-error" role="alert">Informe o motivo</p> : null}
      </div>
    </DispatchActionDialog>
  );
}

function TechnicianChangeWindow(props: WindowProps & { readonly spec: Extract<DispatchWindow, { kind: "technician" }> }) {
  const { call, spec, vehicles, close } = props;
  const [sent, setSent] = useState<string>();
  const { alert, stale, run } = useOutcome(props, sent !== undefined && props.current?.operatorUserId === sent && "Técnico já trocado");
  const options = spec.technicians.filter((technician) => technician.userId !== spec.currentOperatorUserId);
  const [picked, setPicked] = useState(() => options[0]?.userId);
  const [vehicle, setVehicle] = useState("");
  // Depois que o servidor pede a viatura, "Automática" só repetiria a recusa.
  const [mustChoose, setMustChoose] = useState(false);
  const [reason, setReason] = useState("");
  const [observation, setObservation] = useState("");
  const fields = useRef<HTMLDivElement>(null);
  const chosen = picked && options.some((technician) => technician.userId === picked) ? picked : undefined;

  async function submit() {
    if (!chosen) return;
    setSent(chosen);
    const outcome = await run(() => spec.onSubmit({
      operatorUserId: chosen,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      ...(observation.trim() ? { observation: observation.trim() } : {}),
      ...vehicleChoicePayload(vehicle),
    }));
    if (outcome.kind === "vehicle-choice") {
      setMustChoose(true);
      setVehicle("");
      focusLater(fields, ".opmap-dsp-vehicle select");
    }
  }

  return (
    <DispatchActionDialog {...LANDSCAPE} title="Trocar técnico" submitLabel="Trocar técnico" busyLabel="Trocando…" close={close} issue={alert}
      blocked={stale || !chosen || (mustChoose && !vehicle)} submit={submit}>
      <div className="opmap-dsp-window">
        <CurrentDispatch call={call} technicianName={spec.technicianName}>
          <DispatchProperty label="Viatura atual" value={spec.currentVehiclePlate ?? "Sem viatura"} />
        </CurrentDispatch>
        <div className="opmap-dsp-fields" ref={fields}>
          <Select label="Novo técnico" value={chosen ?? ""} onChange={(event) => { setPicked(event.target.value); if (!mustChoose) setVehicle(""); }}>
            {!chosen ? <option value="" disabled>{options.length ? "Escolha o técnico" : "Nenhum técnico"}</option> : null}
            {options.map((technician) => {
              const distance = formatTravel({ distanceKm: technician.distanceKm });
              return <option key={technician.userId} value={technician.userId}>{distance ? `${technician.name} · ${distance}` : technician.name}</option>;
            })}
          </Select>
          <DispatchVehicleSelect vehicles={vehicles} value={vehicle} onChange={setVehicle} operatorUserId={chosen} allowAutomatic={!mustChoose} />
          <Input label="Motivo" maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
          <div className="opmap-dsp-wide">
            <Input label="Observação" maxLength={200} value={observation} onChange={(event) => setObservation(event.target.value)} />
          </div>
        </div>
      </div>
    </DispatchActionDialog>
  );
}

function VehicleChangeWindow(props: WindowProps & { readonly spec: Extract<DispatchWindow, { kind: "vehicle" }> }) {
  const { call, spec, vehicles, close } = props;
  const currentVehicle = spec.currentVehicleId ?? "none";
  // Sem escolha, o campo acompanha a atual: uma troca feita por outra pessoa nunca é desfeita sozinha.
  const [picked, setVehicle] = useState<string>();
  const vehicle = picked ?? currentVehicle;
  const unchanged = vehicle === currentVehicle;
  const [sent, setSent] = useState<string>();
  const { alert, stale, run } = useOutcome(props, sent !== undefined && props.current && (props.current.towVehicleId ?? "none") === sent && "Viatura já trocada");
  return (
    <DispatchActionDialog {...LANDSCAPE} title="Trocar viatura" submitLabel="Trocar viatura" busyLabel="Salvando…" close={close} issue={alert} blocked={stale || unchanged}
      submit={async () => { if (!unchanged) { setSent(vehicle); await run(() => spec.onSubmit(vehicleChoicePayload(vehicle))); } }}>
      <div className="opmap-dsp-window">
        <CurrentDispatch call={call} technicianName={spec.technicianName}>
          <DispatchProperty label="Viatura atual" value={spec.currentVehiclePlate ?? "Sem viatura"} />
        </CurrentDispatch>
        <div className="opmap-dsp-fields opmap-dsp-fields--two">
          <DispatchVehicleSelect label="Nova viatura" vehicles={vehicles} value={vehicle} onChange={setVehicle} operatorUserId={spec.operatorUserId} allowAutomatic={false} currentVehicleId={spec.currentVehicleId} />
        </div>
      </div>
    </DispatchActionDialog>
  );
}

export function OperationsDispatchWindows({ window: spec, call, ...rest }: OperationsDispatchWindowsProps) {
  if (!spec || !call) return null;
  const common = { ...rest, call };
  if (spec.kind === "confirm") return <ConfirmWindow {...common} spec={spec} />;
  if (spec.kind === "status") return <StatusWindow {...common} spec={spec} />;
  if (spec.kind === "cancel") return <CancelWindow {...common} spec={spec} />;
  if (spec.kind === "technician") return <TechnicianChangeWindow {...common} spec={spec} />;
  return <VehicleChangeWindow {...common} spec={spec} />;
}
