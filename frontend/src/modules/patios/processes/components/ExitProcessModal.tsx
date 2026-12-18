import { AlertTriangle, Check, Info, Lock, Route, Scale, ShieldCheck } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";

import { Alert, Button, Input, Modal, Select } from "../../../../components/ui";
import type { Appearance } from "../../../appearance";
import { formatMoney } from "../../charges/charges.adapter";
import { getYardOccupancy, listYardsFromApi } from "../../yards/yards.service";
import type { YardItem, YardSpotItem } from "../../yards/yards.types";
import { registerJudicialExit, registerOtherDestinationExit, ProcessExitError } from "../processes.service";
import type { ProcessDetail, ProcessExitAct, ProcessExitDestinationType, ProcessesApiContext } from "../processes.types";
import { SpotPickerSelectors } from "./SpotPickerModal";

// B-LEG-M01-01 (fatia 01c) — "Registrar saída" da ficha do processo (referência aprovada
// `screen-refs/outros-destinos-ordens-judiciais-3opcoes.reference.html`, partes T3/T4; molde `SpotPickerModal.tsx`).
// Dois tipos: outro destino (POST …/exits, impound:transition) e ordem judicial (POST …/judicial-exit, impound:transition +
// release:process). A tela valida o óbvio (obrigatórios, data nunca no futuro nem antes da entrada, motivo até 500); o
// servidor decide o resto numa transação só (erro = nada muda). O débito mostrado é o SALDO que o servidor devolveu na guia
// de débitos: a tela não soma, não recalcula e não quita (E-01C-06). As três aparências da ficha mudam só a arrumação.

export type ExitKindChoice = "other" | "judicial";

export const EXIT_DESTINATIONS: readonly { readonly value: ProcessExitDestinationType; readonly label: string; readonly hint: string }[] = [
  { value: "AUTHORITY", label: "Órgão público", hint: "DETRAN, PRF, delegacia…" },
  { value: "SAME_TENANT_YARD", label: "Outro pátio da organização", hint: "abre uma nova passagem lá" },
  { value: "REPAIR", label: "Reparo", hint: "oficina, com o motivo" },
  { value: "THEFT_REPORT", label: "Comunicação de furto", hint: "fica protegido na fila" },
  { value: "OTHER", label: "Outro destino", hint: "descreva no motivo" },
];

const REASON_MAX = 500;
const FUTURE_SKEW_MS = 5 * 60 * 1000;

/** "Agora" no formato do campo de data e hora (local, AAAA-MM-DDTHH:mm). */
export function nowLocalInput(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** Valida a data da saída: obrigatória, nunca no futuro, nunca antes da entrada. Devolve a mensagem ou null. */
export function exitDateProblem(value: string, enteredAt: string | null, now: Date = new Date()): string | null {
  if (!value) return "Informe a data e a hora da saída.";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Informe a data e a hora da saída.";
  if (date.getTime() > now.getTime() + FUTURE_SKEW_MS) return "A saída não pode ser no futuro.";
  if (enteredAt) {
    const entered = new Date(enteredAt);
    if (!Number.isNaN(entered.getTime()) && date.getTime() < entered.getTime()) return "A saída não pode ser antes da entrada no pátio.";
  }
  return null;
}

/** Trava da saída judicial: bloqueio judicial ativo ou débito sem cálculo (saldo do servidor ausente ou zero). */
export function judicialLock(process: Pick<ProcessDetail, "status">, debtBalance: string | null): "hold" | "debt" | null {
  if (process.status === "JUDICIAL_HOLD") return "hold";
  if (debtBalance === null) return "debt";
  const amount = Number(debtBalance);
  if (!Number.isFinite(amount) || amount <= 0) return "debt";
  return null;
}

/**
 * Que gesto de saída a ficha oferece: o botão "Registrar saída" só com impound:transition e só com o veículo em custódia
 * (ativa ou em bloqueio judicial); a ordem judicial só com release:process também. Sem permissão, nenhum gesto aparece
 * (o servidor recusa de novo com 403).
 */
export function exitActions(can: (permission: string) => boolean, status: ProcessDetail["status"]): { readonly register: boolean; readonly judicial: boolean } {
  const register = can("impound:transition") && (status === "ACTIVE_CUSTODY" || status === "JUDICIAL_HOLD");
  return { register, judicial: register && can("release:process") };
}

type FieldErrors = Partial<Record<string, string>>;

export function ExitProcessModal({
  process,
  context,
  canJudicial,
  debtBalance,
  currency,
  initialKind = "other",
  appearance = "A",
  onClose,
  onDone,
}: {
  readonly process: ProcessDetail;
  readonly context: ProcessesApiContext;
  /** Só quem pode liberar veículos (release:process) vê a ordem judicial. */
  readonly canJudicial: boolean;
  /** Saldo devedor como o servidor devolveu (guia de débitos); null = sem resposta do servidor. */
  readonly debtBalance: string | null;
  readonly currency: string;
  readonly initialKind?: ExitKindChoice;
  readonly appearance?: Appearance;
  readonly onClose: () => void;
  readonly onDone: (act: ProcessExitAct) => void;
}) {
  const [kind, setKind] = useState<ExitKindChoice>(canJudicial ? initialKind : "other");
  const [destination, setDestination] = useState<ProcessExitDestinationType>("AUTHORITY");
  const [destinationRef, setDestinationRef] = useState("");
  const [reason, setReason] = useState("");
  const [exitAt, setExitAt] = useState(() => nowLocalInput());
  const [courtCaseNumber, setCourtCaseNumber] = useState("");
  const [courtName, setCourtName] = useState("");
  const [officerName, setOfficerName] = useState("");
  const [officerFunctionalId, setOfficerFunctionalId] = useState("");
  const [orderReference, setOrderReference] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2>(1);

  // Pátio e vaga de destino (só para "Outro pátio da organização"): o mesmo seletor do "Mover vaga".
  const [yards, setYards] = useState<YardItem[]>([]);
  const [yardId, setYardId] = useState("");
  const [spots, setSpots] = useState<YardSpotItem[]>([]);
  const [spotId, setSpotId] = useState("");
  const [loadingYards, setLoadingYards] = useState(false);
  const [loadingSpots, setLoadingSpots] = useState(false);
  const [yardsError, setYardsError] = useState<string | null>(null);
  const [spotsError, setSpotsError] = useState<string | null>(null);
  const [yardsReload, setYardsReload] = useState(0);
  const [spotsReload, setSpotsReload] = useState(0);
  const needsYard = kind === "other" && destination === "SAME_TENANT_YARD";

  useEffect(() => {
    if (!needsYard) return undefined;
    let active = true;
    setLoadingYards(true);
    setYardsError(null);
    void listYardsFromApi(context, { limit: 100 })
      .then((data) => {
        if (active) setYards(data.items.filter((yard) => yard.id !== process.yardId));
      })
      .catch(() => {
        if (active) setYardsError("Tente novamente para consultar os pátios.");
      })
      .finally(() => {
        if (active) setLoadingYards(false);
      });
    return () => {
      active = false;
    };
  }, [context, needsYard, process.yardId, yardsReload]);

  useEffect(() => {
    if (!needsYard || !yardId) {
      setSpots([]);
      return undefined;
    }
    let active = true;
    setLoadingSpots(true);
    setSpotsError(null);
    void getYardOccupancy(context, yardId)
      .then((occupancy) => {
        if (active) setSpots(occupancy.items.filter((spot) => spot.status === "FREE"));
      })
      .catch(() => {
        if (active) setSpotsError("Tente novamente para consultar as vagas livres.");
      })
      .finally(() => {
        if (active) setLoadingSpots(false);
      });
    return () => {
      active = false;
    };
  }, [context, needsYard, yardId, spotsReload]);

  const lock = kind === "judicial" ? judicialLock(process, debtBalance) : null;
  const debtText = debtBalance === null ? null : formatMoney(debtBalance, currency);

  function validate(): FieldErrors {
    const errors: FieldErrors = {};
    const dateProblem = exitDateProblem(exitAt, process.enteredAt);
    if (dateProblem) errors.exitAt = dateProblem;
    if (kind === "other") {
      if (!reason.trim()) errors.reason = "Informe o motivo da saída.";
      else if (reason.length > REASON_MAX) errors.reason = `O motivo tem no máximo ${REASON_MAX} caracteres.`;
      if (needsYard && !yardId) errors.yard = "Escolha o pátio de destino.";
      if (needsYard && !spotId) errors.spot = "Escolha a vaga de destino.";
    } else {
      if (!courtCaseNumber.trim()) errors.courtCaseNumber = "Informe o número do processo judicial.";
      if (!courtName.trim()) errors.courtName = "Informe a vara.";
      if (!officerName.trim()) errors.officerName = "Informe o nome do oficial de justiça.";
      if (!officerFunctionalId.trim()) errors.officerFunctionalId = "Informe a identificação funcional do oficial.";
      if (!orderReference.trim()) errors.orderReference = "Informe o documento da ordem.";
    }
    return errors;
  }

  async function register() {
    const errors = validate();
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || lock) return;
    setSaving(true);
    setFailure(null);
    const exitIso = new Date(exitAt).toISOString();
    try {
      const act =
        kind === "judicial"
          ? await registerJudicialExit(context, process.id, { courtCaseNumber, courtName, officerName, officerFunctionalId, orderReference, exitAt: exitIso })
          : await registerOtherDestinationExit(context, process.id, {
              destinationType: destination,
              destinationRef,
              ...(needsYard ? { destinationYardId: yardId, destinationSpotId: spotId } : {}),
              exitAt: exitIso,
              reason: reason.trim(),
            });
      onDone(act);
    } catch (error) {
      setFailure(error instanceof ProcessExitError ? error.message : "Não foi possível registrar a saída.");
      setStep(1);
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (appearance === "B" && step === 1) {
      const errors = validate();
      setFieldErrors(errors);
      if (Object.keys(errors).length === 0 && !lock) setStep(2);
      return;
    }
    void register();
  }

  const subtitle = [process.vehiclePlate, [process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
  const submitLabel = kind === "judicial" ? "Registrar saída judicial" : "Registrar saída";
  const lockReason = lock === "hold" ? "Registre o levantamento do bloqueio antes" : lock === "debt" ? "Calcule o débito antes de registrar a saída judicial" : null;

  const kindSelector = canJudicial ? (
    <div className="pat-seg" role="group" aria-label="Tipo de saída" style={{ display: "flex", gap: 8, marginBottom: 12 }}>
      <Button type="button" variant={kind === "other" ? "primary" : "secondary"} aria-pressed={kind === "other"} onClick={() => { setKind("other"); setStep(1); }}>
        <Route size={15} aria-hidden /> Outro destino
      </Button>
      <Button type="button" variant={kind === "judicial" ? "primary" : "secondary"} aria-pressed={kind === "judicial"} onClick={() => { setKind("judicial"); setStep(1); }}>
        <Scale size={15} aria-hidden /> Ordem judicial
      </Button>
    </div>
  ) : null;

  const dateField = (
    <Input
      type="datetime-local"
      label="Data e hora da saída *"
      value={exitAt}
      onChange={(event) => setExitAt(event.target.value)}
      helper={fieldErrors.exitAt ?? (kind === "judicial" ? "Começa com agora; nunca no futuro." : "Começa com agora. Pode ser anterior, nunca no futuro nem antes da entrada.")}
      aria-invalid={fieldErrors.exitAt ? true : undefined}
      data-campo="exitAt"
    />
  );

  const otherFields = (
    <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
      <Select label="Destino *" value={destination} onChange={(event) => setDestination(event.target.value as ProcessExitDestinationType)} data-campo="destination">
        {EXIT_DESTINATIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label} — {option.hint}
          </option>
        ))}
      </Select>
      {dateField}
      {needsYard ? (
        <div style={{ gridColumn: "1 / -1", display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
          <SpotPickerSelectors
            yards={yards}
            yardId={yardId}
            spots={spots}
            spotId={spotId}
            loadingYards={loadingYards}
            loadingSpots={loadingSpots}
            yardsError={yardsError}
            spotsError={spotsError}
            onYardChange={(next) => {
              setYardId(next);
              setSpotId("");
            }}
            onSpotChange={setSpotId}
            onRetryYards={() => setYardsReload((value) => value + 1)}
            onRetrySpots={() => setSpotsReload((value) => value + 1)}
          />
          {fieldErrors.yard || fieldErrors.spot ? <small style={{ color: "var(--color-status-danger)", gridColumn: "1 / -1" }}>{fieldErrors.yard ?? fieldErrors.spot}</small> : null}
        </div>
      ) : null}
      <Input label="Referência do destino" value={destinationRef} onChange={(event) => setDestinationRef(event.target.value)} placeholder="Ofício ou protocolo, se houver" helper="Opcional." maxLength={240} />
      <label className="ui-field" style={{ gridColumn: "1 / -1" }}>
        <span>Motivo *</span>
        <textarea
          className="ui-input"
          rows={2}
          value={reason}
          maxLength={REASON_MAX}
          onChange={(event) => setReason(event.target.value)}
          aria-invalid={fieldErrors.reason ? true : undefined}
          data-campo="reason"
        />
        <small>{fieldErrors.reason ?? `${reason.length} de ${REASON_MAX} caracteres. Fica na ficha; na fila aparece só para quem pode ver.`}</small>
      </label>
    </div>
  );

  const judicialFields = (
    <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
      <Input label="Nº do processo judicial *" value={courtCaseNumber} onChange={(event) => setCourtCaseNumber(event.target.value)} helper={fieldErrors.courtCaseNumber} maxLength={160} data-campo="courtCaseNumber" />
      <Input label="Vara *" value={courtName} onChange={(event) => setCourtName(event.target.value)} helper={fieldErrors.courtName} maxLength={160} data-campo="courtName" />
      <Input label="Nome do oficial de justiça *" value={officerName} onChange={(event) => setOfficerName(event.target.value)} helper={fieldErrors.officerName} maxLength={160} data-campo="officerName" />
      <Input label="Identificação do oficial de justiça *" value={officerFunctionalId} onChange={(event) => setOfficerFunctionalId(event.target.value)} helper={fieldErrors.officerFunctionalId ?? "Matrícula ou identificação funcional."} maxLength={80} data-campo="officerFunctionalId" />
      <Input label="Documento da ordem *" value={orderReference} onChange={(event) => setOrderReference(event.target.value)} helper={fieldErrors.orderReference} maxLength={240} data-campo="orderReference" />
      {dateField}
    </div>
  );

  const debtPanel: ReactNode =
    kind !== "judicial" ? null : lock === "hold" ? (
      <div role="alert" className="pat-banner pat-banner--warning" data-trava="bloqueio">
        <Lock size={15} aria-hidden="true" />
        <span>
          <b>Este processo está em bloqueio judicial.</b> Registre primeiro o levantamento do bloqueio, com o fundamento, na ficha. Depois disso, a saída por ordem judicial fica liberada.
        </span>
      </div>
    ) : lock === "debt" ? (
      <div role="alert" className="pat-banner pat-banner--warning" data-trava="debito">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>
          <b>O débito ainda não foi calculado.</b> A ordem judicial dispensa o pagamento, mas não o cálculo: calcule as diárias na ficha e volte para registrar a saída.
        </span>
      </div>
    ) : (
      <div className="pat-banner" data-debito-saida="">
        <Info size={15} aria-hidden="true" />
        <span>
          <b data-valor-debito="">Débito apurado: {debtText}</b> A ordem dispensa o pagamento, não a apuração: o valor fica registrado na saída e continua em aberto no histórico.
        </span>
      </div>
    );

  const whatHappens = (
    <ul className="pat-ab-detail-note" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }} aria-label="O que vai acontecer">
      <li>A vaga fica livre e as diárias param de contar na data da saída.</li>
      {kind === "judicial" ? (
        <>
          <li>O débito fica registrado na saída, sem quitar.</li>
          <li>O veículo aparece em Ordens judiciais e em Outros destinos.</li>
          <li>O termo de liberação fica pronto para imprimir.</li>
        </>
      ) : (
        <>
          <li>O veículo sai do estoque e passa para Outros destinos.</li>
          {needsYard ? <li>No pátio de destino nasce uma nova passagem, ligada a esta, em Recepção.</li> : null}
        </>
      )}
      <li>Não dá para desfazer pela tela.</li>
    </ul>
  );

  const confirmation = (
    <dl className="pat-ab-detail-grid" style={{ gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "6px 14px", margin: 0 }} data-passo="conferir">
      <dt>Tipo</dt>
      <dd>{kind === "judicial" ? "Saída por ordem judicial" : "Saída para outro destino"}</dd>
      {kind === "judicial" ? (
        <>
          <dt>Processo</dt>
          <dd className="pat-mono">{courtCaseNumber}</dd>
          <dt>Vara</dt>
          <dd>{courtName}</dd>
          <dt>Oficial</dt>
          <dd>{officerName} · {officerFunctionalId}</dd>
          <dt>Documento</dt>
          <dd>{orderReference}</dd>
          <dt>Débito</dt>
          <dd>{debtText ?? "—"} · fica em aberto</dd>
        </>
      ) : (
        <>
          <dt>Destino</dt>
          <dd>{EXIT_DESTINATIONS.find((option) => option.value === destination)?.label}</dd>
          <dt>Motivo</dt>
          <dd>{reason}</dd>
        </>
      )}
      <dt>Saída</dt>
      <dd>{exitAt.replace("T", " ")}</dd>
    </dl>
  );

  const fields = kind === "judicial" ? judicialFields : otherFields;
  const body =
    appearance === "B" && step === 2 ? (
      <>
        {confirmation}
        {whatHappens}
      </>
    ) : appearance === "C" ? (
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
        <div>{fields}</div>
        <aside aria-label="O que vai acontecer" style={{ display: "grid", gap: 10 }}>
          <strong>O que vai acontecer</strong>
          {debtPanel}
          {whatHappens}
        </aside>
      </div>
    ) : (
      <>
        {fields}
        {debtPanel}
        {appearance === "B" ? null : whatHappens}
      </>
    );

  const primaryLabel = appearance === "B" && step === 1 ? "Continuar" : saving ? "Registrando…" : submitLabel;
  const memoSubtitle = useMemo(() => subtitle, [subtitle]);

  return (
    <Modal title={appearance === "B" && step === 2 ? "Conferir a saída" : "Registrar saída do pátio"} open onClose={onClose} size="lg">
      <form onSubmit={handleSubmit} noValidate data-modal="registrar-saida" data-aparencia-modal={appearance}>
        <p className="pat-ab-detail-note" style={{ margin: "0 0 10px" }}>{memoSubtitle}</p>
        {failure ? (
          <Alert title="Não foi possível registrar a saída." tone="danger">
            Nada foi alterado: o processo, a vaga e o débito continuam como estavam. {failure}
          </Alert>
        ) : null}
        {appearance === "B" && step === 2 ? null : kindSelector}
        <div style={{ display: "grid", gap: 12 }}>{body}</div>
        <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8, marginTop: 16 }}>
          <span className="pat-ab-detail-note" style={{ marginRight: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <ShieldCheck size={14} aria-hidden /> {kind === "judicial" ? "Só quem pode liberar veículos vê esta opção." : "Fica registrado com o seu perfil e a hora."}
          </span>
          {appearance === "B" && step === 2 ? (
            <Button type="button" variant="secondary" onClick={() => setStep(1)} disabled={saving}>
              Voltar
            </Button>
          ) : (
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
              Cancelar
            </Button>
          )}
          <Button type="submit" disabled={saving || Boolean(lock)} title={lockReason ?? undefined} aria-busy={saving ? true : undefined} data-acao="registrar-saida">
            <Check size={14} aria-hidden /> {primaryLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
