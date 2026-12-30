import { CheckCircle2, Clock, ListChecks, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts";
import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { KpiStatCard, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Chip, Modal, Select } from "../../../../components/ui";
import { auctionIncludeErrorMessage, auctionReasonLabel, formatMoney, getClassificationLabel } from "../auction.adapter";
import { addAuctionLots, AuctionActionError, AUCTION_LOTS_PER_REQUEST, previewAuctionLots } from "../auction.service";
import type { AddLotsSummary, AuctionApiContext, AuctionClassification, EligibleVehicle } from "../auction.types";
import { useEligibleVehicles } from "../useEligibleVehicles";

// B-LEG-M06-02 (P3, tela) — "Incluir veículos": quem pode entrar, quem não pode e por quê. A tela não decide a
// elegibilidade: os motivos vêm do servidor, que confere tudo de novo na inclusão (ou entram todos, ou nenhum).

type Group = "aptos" | "faltando" | "prazo";

const CLASSIFICATIONS: readonly AuctionClassification[] = ["CONSERVED", "SCRAP", "UNRECOVERABLE"];
const YARD_STAYS = [
  { key: "up-to-180", label: "Até 180 dias", min: 0, max: 180 },
  { key: "181-to-365", label: "De 181 a 365 dias", min: 181, max: 365 },
  { key: "over-365", label: "Mais de 365 dias", min: 366, max: Infinity },
] as const;
const DEADLINE = "deadline_not_reached";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string | null) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");

export function IncluirVeiculosModal({ context, eventId, eventName, onClose, onIncluded }: {
  readonly context: AuctionApiContext;
  readonly eventId: string;
  readonly eventName: string;
  readonly onClose: () => void;
  /** Algo mudou no servidor: a página relê a lista e o detalhe. */
  readonly onIncluded: () => void;
}) {
  const { status, data, reload } = useEligibleVehicles(context, eventId);
  const [group, setGroup] = useState<Group>("aptos");
  const [yardStayKey, setYardStayKey] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [classification, setClassification] = useState<AuctionClassification | "">("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ readonly message: string; readonly vehicles: readonly string[] } | null>(null);
  const [result, setResult] = useState<AddLotsSummary | null>(null);

  const inEvent = useMemo(() => new Set(data.inEvent), [data.inEvent]);
  const withdrawn = useMemo(() => new Set(data.withdrawn), [data.withdrawn]);
  const selectable = (vehicle: EligibleVehicle) => vehicle.eligible && !inEvent.has(vehicle.processId) && !withdrawn.has(vehicle.processId);
  const groups = useMemo<Readonly<Record<Group, readonly EligibleVehicle[]>>>(() => ({
    aptos: data.eligible,
    faltando: data.pending.filter((vehicle) => !vehicle.reasons.includes(DEADLINE)),
    prazo: data.pending.filter((vehicle) => vehicle.reasons.includes(DEADLINE)),
  }), [data.eligible, data.pending]);

  const yardStays = YARD_STAYS.map(({ key, label, min, max }) => {
    const vehicles = groups[group].filter(({ daysInYard }) => daysInYard >= min && daysInYard <= max);
    return { key, label, vehicles, value: vehicles.length, displayValue: String(vehicles.length), color: "var(--color-status-info)" };
  });
  const yardStay = yardStays.find(({ key }) => key === yardStayKey);
  const rows = yardStay?.vehicles ?? groups[group];
  const free = data.eligible.filter(selectable);
  const chosen = free.filter((vehicle) => selected.has(vehicle.processId));
  const visibleFree = rows.filter(selectable);
  const visibleIds = new Set(rows.map(({ processId }) => processId));
  const outsideFilter = chosen.filter(({ processId }) => !visibleIds.has(processId)).length;
  const full = chosen.length >= AUCTION_LOTS_PER_REQUEST;
  const showBalance = [...data.eligible, ...data.pending].some((vehicle) => vehicle.balance !== null);

  const selection = showBalance && !result && status === "ready" && chosen.length > 0
    ? JSON.stringify(chosen.map(({ processId }) => processId)) : null;
  const inclusionHint = status === "ready" && !busy
    ? chosen.length === 0 ? "Escolha os veículos." : !classification ? "Escolha a classificação." : null
    : null;

  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else if (next.size < AUCTION_LOTS_PER_REQUEST) next.add(id);
    return next;
  });
  const showGroup = (next: Group) => {
    setGroup(next);
    setOpenId(null);
  };

  const filterYardStay = (next: string | null) => {
    setYardStayKey(yardStayKey === next ? null : next);
    setOpenId(null);
  };

  const include = async () => {
    if (busy || chosen.length === 0 || status !== "ready" || !classification) return;
    setBusy(true);
    setRefusal(null);
    try {
      setResult(await addAuctionLots(context, eventId, chosen.map((vehicle) => vehicle.processId), classification));
      onIncluded();
    } catch (error) {
      const failure = error instanceof AuctionActionError ? error : null;
      const message = auctionIncludeErrorMessage(failure?.reason ?? null, failure?.status);
      const explicitReasons = new Map(failure?.auctionRejections.map(({ processId, reasons }) => [processId, reasons]));
      const refusalLines = (pending?: readonly EligibleVehicle[]) => chosen.flatMap((vehicle) => {
        const reasons = explicitReasons.get(vehicle.processId)
          ?? pending?.find((item) => item.processId === vehicle.processId)?.reasons;
        return reasons?.length ? [`${vehicle.plate ?? vehicle.label ?? "Veículo sem placa"}: ${reasons.map(auctionReasonLabel).join("; ")}`] : [];
      });
      setRefusal({ message, vehicles: refusalLines() });
      const fresh = await reload();
      const stillFree = new Set(fresh?.eligible
        .filter((vehicle) => !fresh.inEvent.includes(vehicle.processId) && !fresh.withdrawn.includes(vehicle.processId))
        .map((vehicle) => vehicle.processId));
      setSelected((current) => new Set([...current].filter((id) => !explicitReasons.has(id) && (!fresh || stillFree.has(id)))));
      setRefusal({ message, vehicles: refusalLines(fresh?.pending) });
      onIncluded();
    } finally {
      setBusy(false);
    }
  };

  const situation = (vehicle: EligibleVehicle) => {
    if (inEvent.has(vehicle.processId)) return "Já está neste leilão";
    if (withdrawn.has(vehicle.processId)) return "Retirado deste leilão";
    return vehicle.eligible ? "Pode entrar" : vehicle.reasons.map(auctionReasonLabel).join("; ");
  };

  const columns: DenseColumn<EligibleVehicle>[] = [
    {
      key: "escolha", header: "", width: 44,
      render: (vehicle) => selectable(vehicle) ? (
        // O clique e a tecla na caixa não podem abrir a linha.
        <label className="leiloes-incluir__caixa" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <input type="checkbox" aria-label={`Escolher ${vehicle.plate ?? vehicle.label ?? "veículo sem placa"}`} checked={selected.has(vehicle.processId)} disabled={busy || (full && !selected.has(vehicle.processId))} onChange={() => toggle(vehicle.processId)} />
        </label>
      ) : null,
    },
    { key: "placa", header: "Placa", width: 100, render: (vehicle) => vehicle.plate ?? "—" },
    { key: "veiculo", header: "Veículo", render: (vehicle) => vehicle.label ?? "—" },
    { key: "dias", header: "Dias no pátio", width: 112, align: "right", tabular: true, render: (vehicle) => vehicle.daysInYard },
    {
      key: "situacao", header: "Situação", width: 240,
      render: (vehicle) => (
        <span>
          {vehicle.alerts.some((alert) => alert.type === "RENAJUD") ? <Chip tone="warning">Aviso Renajud</Chip> : null} {situation(vehicle)}
        </span>
      ),
    },
    ...(showBalance ? [{ key: "saldo", header: "Saldo na data", width: 128, align: "right" as const, tabular: true, render: (vehicle: EligibleVehicle) => (vehicle.balance === null ? "—" : formatMoney(vehicle.balance)) }] : []),
  ];

  const cards: readonly { readonly key: Group; readonly label: string; readonly icon: typeof CheckCircle2; readonly tone: string }[] = [
    { key: "aptos", label: "Podem entrar", icon: CheckCircle2, tone: "var(--color-status-success)" },
    { key: "faltando", label: "Faltando algo", icon: TriangleAlert, tone: "var(--color-status-warning)" },
    { key: "prazo", label: "Fora do prazo", icon: Clock, tone: "var(--color-status-info)" },
  ];

  return (
    <Modal title={`Incluir veículos · ${eventName}`} open onClose={busy ? undefined : onClose} size="lg">
      <div className="leiloes-incluir">
        {result ? (
          <>
            <div role="status" className="leiloes-incluir__feito">
              <ListChecks size={18} aria-hidden="true" />
              <span>{plural(result.created, "veículo incluído", "veículos incluídos")}{result.skipped > 0 ? ` · ${plural(result.skipped, "já estava", "já estavam")} no leilão` : ""}.</span>
            </div>
            <div className="leiloes-form__footer">
              <button type="button" className="pat-btn pat-btn--primary" onClick={onClose}>Concluir</button>
            </div>
          </>
        ) : (
          <>
            {refusal ? (
              <div role="alert" className="leiloes-form__erro">
                <strong>{refusal.message}</strong>
                {refusal.vehicles.length > 0 ? <ul>{refusal.vehicles.map((line) => <li key={line}>{line}</li>)}</ul> : null}
              </div>
            ) : null}
            {status === "forbidden" ? (
              <StatePanel tone="forbidden" title="Sem acesso" detail="O seu acesso não permite ver os veículos deste leilão." />
            ) : status === "error" ? (
              <StatePanel tone="error" title="Não foi possível carregar os veículos" detail="Tente novamente em instantes." actions={<StatePanelAction label="Tentar de novo" onClick={() => void reload()} />} />
            ) : status === "loading" ? (
              <p className="rnota" role="status">Conferindo os veículos do pátio…</p>
            ) : data.eligible.length + data.pending.length === 0 ? (
              <StatePanel tone="empty" title="Nenhum veículo para conferir" detail="Não há veículos em guarda no seu pátio para este leilão." />
            ) : (
              <>
                <div className="leiloes-incluir__cartoes">
                  {cards.map((card) => (
                    <KpiStatCard key={card.key} icon={card.icon} iconColor={card.tone} iconBg="var(--surface-panel-muted)" value={groups[card.key].length} label={card.label} pressed={group === card.key} onClick={() => showGroup(card.key)} />
                  ))}
                </div>
                <div className="leiloes-incluir__dias">
                  <h3>Dias no pátio</h3>
                  <ProportionBars items={yardStays} ariaLabel="Tempo no pátio" pressedKey={yardStayKey} onSelect={filterYardStay} />
                </div>
                <div className="leiloes-incluir__barra">
                  <span className="leiloes-form__aviso">Até {AUCTION_LOTS_PER_REQUEST} veículos por vez. {plural(chosen.length, "escolhido", "escolhidos")}.</span>
                  {yardStay ? <button type="button" className="pat-btn" onClick={() => filterYardStay(null)}>Limpar filtro</button> : null}
                  {outsideFilter > 0 ? <span className="leiloes-form__aviso">{plural(outsideFilter, "escolhido fora do filtro atual", "escolhidos fora do filtro atual")}.</span> : null}
                  {chosen.length > 0 ? <button type="button" className="pat-btn" disabled={busy} onClick={() => setSelected(new Set())}>Limpar</button> : null}
                  {group === "aptos" ? (
                    <button type="button" className="pat-btn" disabled={busy || visibleFree.length === 0 || full} onClick={() => setSelected((current) => {
                      const next = new Set(current);
                      for (const vehicle of visibleFree) {
                        if (next.size >= AUCTION_LOTS_PER_REQUEST) break;
                        next.add(vehicle.processId);
                      }
                      return next;
                    })}>
                      Escolher {visibleFree.length > AUCTION_LOTS_PER_REQUEST ? `os primeiros ${AUCTION_LOTS_PER_REQUEST}` : "todos"}
                    </button>
                  ) : null}
                </div>
                <div className="leiloes-incluir__lista">
                  {rows.length === 0 ? (
                    <p className="rnota">Nenhum veículo nesta situação.</p>
                  ) : (
                    <DenseTable
                      rows={rows}
                      keyForRow={(vehicle) => vehicle.processId}
                      columns={columns}
                      sort={null}
                      onSort={() => undefined}
                      onRowClick={(vehicle) => setOpenId((current) => (current === vehicle.processId ? null : vehicle.processId))}
                      expandedKey={openId}
                      cellTitle={(vehicle, key) => (key === "situacao" ? situation(vehicle) : key === "veiculo" ? vehicle.label ?? undefined : undefined)}
                      renderDetail={(vehicle) => (
                        <div className="pat-ab-detail-content">
                          <p className="leiloes-form__aviso">Entrada no pátio: {day(vehicle.enteredAt)}{vehicle.alerts.length > 0 ? ` · Registros: ${vehicle.alerts.map((alert) => alert.label).join(", ")}` : ""}</p>
                          {vehicle.eligible ? <p>{situation(vehicle)}.</p> : <ul>{vehicle.reasons.map((reason) => <li key={reason}>{auctionReasonLabel(reason)}</li>)}</ul>}
                          <div className="pat-ab-detail-actions">
                            <Link className="pat-btn" to={`/patios/processos/${encodeURIComponent(vehicle.processId)}`}>Abrir dossiê</Link>
                          </div>
                        </div>
                      )}
                    />
                  )}
                </div>
              </>
            )}
            <div className="leiloes-form__footer">
              {selection !== null ? (
                <div className="leiloes-incluir__saldo">
                  <SelectedLotsBalance key={selection} context={context} eventId={eventId} selection={selection} />
                </div>
              ) : null}
              {chosen.length > 0 && status === "ready" ? (
                <div className="leiloes-incluir__classe">
                  <Select
                    label="Classificação dos lotes"
                    aria-label="Classificação dos lotes"
                    required
                    disabled={busy}
                    value={classification}
                    onChange={(event) => setClassification(CLASSIFICATIONS.find((value) => value === event.target.value) ?? "")}
                  >
                    <option value="">Selecione</option>
                    {CLASSIFICATIONS.map((value) => <option key={value} value={value}>{getClassificationLabel(value)}</option>)}
                  </Select>
                </div>
              ) : null}
              <div className="leiloes-incluir__confirmar">
                {inclusionHint ? (
                  <p id="leiloes-incluir-orientacao" className="leiloes-form__aviso">{inclusionHint}</p>
                ) : null}
                <button type="button" className="pat-btn" disabled={busy} onClick={onClose}>Fechar</button>
                <button
                  type="button"
                  className="pat-btn pat-btn--primary"
                  disabled={busy || chosen.length === 0 || status !== "ready" || !classification}
                  aria-describedby={inclusionHint ? "leiloes-incluir-orientacao" : undefined}
                  onClick={() => void include()}
                >
                  {busy ? "Incluindo…" : chosen.length > 0 ? `Incluir ${plural(chosen.length, "veículo", "veículos")}` : "Incluir"}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function SelectedLotsBalance({ context, eventId, selection }: {
  readonly context: AuctionApiContext;
  readonly eventId: string;
  readonly selection: string;
}) {
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<{
    context: AuctionApiContext;
    eventId: string;
    attempt: number;
    value: { balance: string | null } | { error: true };
  } | null>(null);
  useEffect(() => {
    const request = new AbortController();
    const save = (value: NonNullable<typeof preview>["value"]) => {
      if (!request.signal.aborted) setPreview({ context, eventId, attempt, value });
    };
    const processIds: string[] = JSON.parse(selection);
    void previewAuctionLots(context, eventId, processIds, request.signal).then((balance) => save({ balance }), () => save({ error: true }));
    return () => request.abort();
  }, [context, eventId, selection, attempt]);

  const current = preview?.context === context && preview.eventId === eventId && preview.attempt === attempt ? preview.value : null;
  if (current && "error" in current) {
    return (
      <div className="leiloes-envio__erro" role="alert">
        <span>Não foi possível consultar o saldo dos escolhidos.</span>
        <button type="button" className="pat-btn" onClick={() => setAttempt((value) => value + 1)}>Consultar saldo de novo</button>
      </div>
    );
  }
  return <span role="status">Saldo dos escolhidos: {current ? (current.balance === null ? "indisponível" : formatMoney(current.balance)) : "consultando…"}</span>;
}
