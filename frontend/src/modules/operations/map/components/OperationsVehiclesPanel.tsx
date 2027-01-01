import { useEffect, useRef, useState } from "react";
import { Button, Modal, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { OperationsMapApiContext } from "../operations-map.types";
import { fixVehicle, getOpenVehicleCalls, getVehicleResponsibility, listAllocationVehicles, releaseVehicle, vehiclePositionIsStale, type AllocationVehicle, type VehicleResponsibilityPeriod, type VehiclePositionLayer } from "../vehicle-assignments.service";
import { listUserOptions } from "../../../users/users.service";
import { DispatchVehicleChangeForm } from "../../dispatches/components/DispatchVehicleChangeForm";

export function OperationsVehiclesPanel({ context, positions, onPan, onChanged }: {
  context: OperationsMapApiContext; positions: VehiclePositionLayer;
  onPan: (latitude: number, longitude: number) => void; onChanged: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<string>();
  const [filter, setFilter] = useState<"all" | "with" | "free">("all");
  const [loaded, setLoaded] = useState<{ context: typeof context; items: AllocationVehicle[]; error?: string }>();
  const [selection, setSelection] = useState<{ vehicleId: string; operatorId: string; confirm: boolean }>();
  const [history, setHistory] = useState<{ context: typeof context; vehicleId: string; items?: VehicleResponsibilityPeriod[]; error?: string }>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; message: string }>();
  const [calls, setCalls] = useState<{ context: typeof context; result: Awaited<ReturnType<typeof getOpenVehicleCalls>> }>();
  const currentContext = useRef(context);
  currentContext.current = context;
  const [technicians, setTechnicians] = useState<{ context: typeof context; items: { id: string; name: string }[]; error: boolean }>();
  const canList = ["work_orders:create", "work_orders:assign", "field_dispatch:create"].some(key => context.permissions?.includes(key));
  const canEdit = context.permissions?.includes("field_dispatch:create") === true;
  useEffect(() => { setNotice(undefined); setPending(false); setOpened(undefined); setFilter("all"); }, [context]);
  useEffect(() => {
    const controller = new AbortController();
    void getOpenVehicleCalls(context, controller.signal).then(result => { if (!controller.signal.aborted) setCalls({ context, result }); });
    return () => controller.abort();
  }, [context, attempt]);
  useEffect(() => {
    if (!canEdit) return;
    let active = true;
    void listUserOptions(context, undefined, "dispatch").then(result => {
      if (active) setTechnicians({ context, items: result.items.filter(item => item.active !== false), error: result.source !== "api" });
    });
    return () => { active = false; };
  }, [context, attempt, canEdit]);
  useEffect(() => {
    if (!canList) return;
    const controller = new AbortController();
    setSelection(undefined); setHistory(undefined);
    void listAllocationVehicles(context, controller.signal).then(items => { if (!controller.signal.aborted) setLoaded({ context, items }); })
      .catch(error => { if (!controller.signal.aborted) setLoaded({ context, items: [], error: error instanceof ApiError && error.status === 403 ? "Acesso aos veículos não permitido." : "Não foi possível carregar os veículos." }); });
    return () => controller.abort();
  }, [context, attempt, canList]);
  useEffect(() => {
    if (!history || history.context !== context || history.items || history.error) return;
    const controller = new AbortController();
    void getVehicleResponsibility(context, history.vehicleId, controller.signal)
      .then(items => { if (!controller.signal.aborted) setHistory({ ...history, items }); })
      .catch(() => { if (!controller.signal.aborted) setHistory({ ...history, error: "Não foi possível carregar o histórico." }); });
    return () => controller.abort();
  }, [context, history]);
  if (!canList) return null;
  const data = loaded?.context === context ? loaded : undefined;
  const visibleVehicles = data?.items.filter(vehicle => filter === "all" || (filter === "with" ? Boolean(vehicle.holder) : !vehicle.holder)) ?? [];
  async function change(action: () => Promise<void>, message: string) {
    const scope = context;
    setPending(true); setNotice(undefined);
    try { await action(); if (scope === currentContext.current) { setNotice({ kind: "success", message }); setOpened(undefined); setAttempt(value => value + 1); onChanged(); } }
    catch (error) { if (scope === currentContext.current) setNotice({ kind: "error", message: error instanceof ApiError ? error.safeMessage : "Não foi possível concluir. Tente novamente." }); }
    finally { if (scope === currentContext.current) setPending(false); }
  }
  return <div style={{ display: "grid", gap: "var(--space-8)" }}>
    <p>Fixo é o carro do dia. A escolha de um chamado pode ser diferente.</p>
    {data && !data.error ? <div role="group" aria-label="Filtrar veículos" style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-8)" }}>
      <Button size="sm" variant="ghost" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>Todos ({data.items.length})</Button>
      <Button size="sm" variant="ghost" aria-pressed={filter === "with"} onClick={() => setFilter("with")}>Com técnico ({data.items.filter(vehicle => Boolean(vehicle.holder)).length})</Button>
      <Button size="sm" variant="ghost" aria-pressed={filter === "free"} onClick={() => setFilter("free")}>Livres ({data.items.filter(vehicle => !vehicle.holder).length})</Button>
    </div> : null}
    {pending ? <p role="status">Salvando vínculo…</p> : null}
    {canEdit && context.permissions?.includes("field_dispatch:read") && calls?.context !== context ? <p role="status">Conferindo chamados em andamento…</p> : null}
    {!data ? <p role="status">Carregando veículos…</p> : data.error ? <div><p role="alert">{data.error}</p><Button size="sm" variant="secondary" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</Button></div>
      : !data.items.length ? <p>Nenhum veículo disponível.</p> : !visibleVehicles.length ? <p>Nenhum veículo neste filtro.</p> : visibleVehicles.map(vehicle => {
        const point = positions.enabled ? positions.items.find(item => item.vehicleId === vehicle.id) : undefined;
        return <article key={vehicle.id} style={{ display: "grid", gap: "var(--space-8)", padding: "var(--space-8) 0", borderBottom: "1px solid var(--border-subtle)" }}>
          <Button size="sm" variant="ghost" style={{ minHeight: 44, width: "100%", minWidth: 0, justifyContent: "space-between" }} onClick={() => { setOpened(vehicle.id); setSelection({ vehicleId: vehicle.id, operatorId: "", confirm: false }); if (canEdit) setHistory({ context, vehicleId: vehicle.id }); }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{vehicle.plate} · {vehicle.model} · {vehicle.type ?? "Tipo não informado"}</span>
            <span style={{ maxWidth: "45%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{vehicle.holder && "name" in vehicle.holder ? vehicle.holder.name : vehicle.holder ? "Fora do alcance" : "Livre"}</span>
          </Button>
          {opened === vehicle.id ? <Modal open size="lg" title={`Viatura ${vehicle.plate}`} onClose={() => { if (!pending) setOpened(undefined); }}>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: "var(--space-16)" }}>
          <section><h3>Veículo</h3><strong>{vehicle.plate}</strong><p>{vehicle.model} · {vehicle.type ?? "Tipo não informado"}</p>
          {positions.enabled ? <p style={{ opacity: point && vehiclePositionIsStale(point) ? 0.6 : 1 }}>{point ? `${point.technician?.name ?? "Frota"} · ${vehiclePositionIsStale(point) ? "Última posição antiga" : "Última posição"}: ${new Date(point.recordedAt).toLocaleString("pt-BR")}` : "Sem posição informada"}</p> : null}
          {point ? <Button size="sm" variant="ghost" onClick={() => onPan(point.latitude, point.longitude)}>Localizar no mapa</Button> : null}
          </section><section><h3>Responsável</h3><p>{vehicle.holder && "name" in vehicle.holder ? vehicle.holder.name : vehicle.holder ? "Responsável fora do seu alcance" : "Livre"}</p>
          {canEdit ? <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-8)" }}>
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => setSelection({ vehicleId: vehicle.id, operatorId: "", confirm: false })}>Fixar ou trocar técnico</Button>
            {vehicle.holder ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => void change(() => releaseVehicle(context, vehicle.id), "Carro fixo solto. Os chamados em andamento mantêm a viatura que tinham.")}>Soltar fixo</Button> : null}
            <Button size="sm" variant="ghost" onClick={() => setHistory({ context, vehicleId: vehicle.id })}>Ver histórico</Button>
          </div> : null}
          {canEdit && selection?.vehicleId === vehicle.id ? <div>
            <Select label="Técnico do carro fixo" value={selection.operatorId} onChange={event => setSelection({ ...selection, operatorId: event.target.value, confirm: false })}>
              <option value="">Selecione um técnico</option>
              {(technicians?.context === context ? technicians.items : []).map(tech => <option key={tech.id} value={tech.id}>{tech.name}</option>)}
            </Select>
            {technicians?.context !== context ? <p role="status">Carregando técnicos…</p> : technicians.error ? <div><p role="alert">Não foi possível carregar os técnicos.</p><Button size="sm" variant="ghost" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</Button></div> : !technicians.items.length ? <p>Nenhum técnico disponível.</p> : null}
            {vehicle.holder && !selection.confirm ? <><p role="alert">Este carro está com {"name" in vehicle.holder ? vehicle.holder.name : "um técnico fora do seu alcance"}. Trocar o responsável?</p><Button size="sm" disabled={!selection.operatorId || pending} onClick={() => setSelection({ ...selection, confirm: true })}>Confirmar troca do fixo</Button></>
              : <Button size="sm" disabled={!selection.operatorId || pending} onClick={() => void change(() => fixVehicle(context, vehicle.id, selection.operatorId, Boolean(vehicle.holder)), "Carro fixo atualizado. Os chamados em andamento mantêm a viatura que tinham; troque um a um na lista de chamados de cada veículo, se necessário.")}>Salvar fixo</Button>}
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setSelection(undefined)}>Cancelar</Button>
          </div> : null}
          </section></div>
          {canEdit && context.permissions?.includes("field_dispatch:read") && calls?.context === context ? <details>
            <summary style={{ minHeight: 44, display: "flex", alignItems: "center", cursor: "pointer" }}>Chamados com esta viatura ({calls.result.items.filter(item => item.towVehicleId === vehicle.id).length})</summary>
            {calls.result.error ? <p role="alert">{calls.result.error}</p> : calls.result.items.filter(item => item.towVehicleId === vehicle.id).map(call => <div key={call.id}>
              <p>{call.workOrderCode ?? "Chamado em andamento"} · {call.operatorName ?? "Nome não informado"} · {new Date(call.createdAt).toLocaleString("pt-BR")}</p>
              <DispatchVehicleChangeForm context={context} dispatchId={call.id} onChanged={() => { setAttempt(value => value + 1); onChanged(); }} />
            </div>)}
          </details> : null}
          {canEdit && history?.context === context && history.vehicleId === vehicle.id ? <div aria-label={`Histórico de ${vehicle.plate}`}>
            {!history.items && !history.error ? <p role="status">Carregando histórico…</p> : history.error ? <p role="alert">{history.error}</p> : !history.items?.length ? <p>Nenhum período registrado.</p> : <ol style={{ maxHeight: 160, overflowY: "auto" }}>{history.items.map(period => <li key={period.id}>
              {"name" in period.holder ? period.holder.name : "hidden" in period.holder ? "Responsável fora do seu alcance" : "Responsável não comprovado"} · {new Date(period.startedAt).toLocaleString("pt-BR")} até {period.endedAt ? new Date(period.endedAt).toLocaleString("pt-BR") : "agora"}
            </li>)}</ol>}
            <Button size="sm" variant="ghost" onClick={() => setHistory(undefined)}>Fechar histórico</Button>
          </div> : null}
          {notice ? <p role={notice.kind === "success" ? "status" : "alert"}>{notice.message}</p> : null}
          </Modal> : null}
        </article>;
      })}
    {notice && !opened ? <p role={notice.kind === "success" ? "status" : "alert"}>{notice.message}</p> : null}
    {positions.error ? <p role="alert">{positions.error}</p> : null}
  </div>;
}
