import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { StatePanel, StatusPill } from "../../../../components/patterns";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { ApresentacoesView, type ApresentacoesViewModel } from "../components/ApresentacoesView";
import { PresentationActions } from "../components/PresentationActions";
import { DETAIL_COLUMNS, PresentationHistory } from "../components/PresentationHistory";
import { formatInstantDate, formatInstantDateTime, presentationDueLabel, presentationNotificationDetail, presentationVehicleLabel, readTarget, presentationState, presentationStateTone, STATE_LABELS } from "../presentations.adapter";
import type { PresentationItem, PresentationTarget } from "../presentations.types";
import { usePresentations } from "../usePresentations";

const DEFAULT_PAGE_SIZE = 25;
function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) { return <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">{label}</span><span className="pat-ab-detail-val">{children}</span></div>; }

export function ApresentacoesPage() {
  const { activeContext } = useTenantContext();
  const { isAuthenticated } = useAuth();
  if (!isAuthenticated) return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Entre novamente para consultar os veículos a apresentar." />;
  return <ApresentacoesContent key={JSON.stringify([activeContext?.tenantId, activeContext?.branchId])} />;
}

function ApresentacoesContent() {
  const [searchParams, setSearchParams] = useSearchParams();
  const target = readTarget(searchParams.get("bloco"));
  const pageRaw = Number(searchParams.get("pagina") ?? "1");
  const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const { list, counts, status, stale, lastUpdatedAt, refresh, context } = usePresentations(target, page, pageSize);
  const canReadProcess = context.permissions?.includes("impound:read");
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });
  // Acesso recusado fecha o detalhe: ele não reabre sozinho se o acesso voltar.
  useEffect(() => { if (status === "forbidden") setOpenKey(null); }, [status]);
  const write = (next: { bloco?: PresentationTarget | null; pagina?: number }) => { const params = new URLSearchParams(searchParams); const put = (key: string, value: string | null) => value ? params.set(key, value) : params.delete(key); if ("bloco" in next) put("bloco", next.bloco ?? null); put("pagina", next.pagina && next.pagina > 1 ? String(next.pagina) : null); setOpenKey(null); setSearchParams(params, { replace: true }); };
  const renderDetail = (item: PresentationItem) => {
    const tone = presentationStateTone(item, list.serverNow);
    return <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid" style={DETAIL_COLUMNS}>
        <div className="pat-ab-detail-col"><Field label="Placa">{item.vehicle.plate ?? "sem placa"}</Field><Field label="Veículo">{presentationVehicleLabel(item.vehicle)}</Field><Field label="Situação"><StatusPill sm label={STATE_LABELS[presentationState(item, list.serverNow)]} bg={tone.bg} fg={tone.fg} dot={tone.fg} /></Field></div>
        <div className="pat-ab-detail-col"><Field label="Prazo de apresentação">{`${formatInstantDate(item.dueAt)} · ${presentationDueLabel(item, list.serverNow)}`}</Field>{item.presentedAt ? <Field label="Apresentado em">{formatInstantDateTime(item.presentedAt)}</Field> : null}{item.voidedAt ? <><Field label="Anulada em">{formatInstantDateTime(item.voidedAt)}</Field><Field label="Motivo">{item.voidReason ?? "—"}</Field></> : null}</div>
        <div className="pat-ab-detail-col"><Field label="Notificação">{presentationNotificationDetail(item.notification)}</Field></div>
      </div>
      {item.state === "OVERDUE" && item.notification && item.notification.status !== "ISSUED" ? <aside role="status" className="pat-banner pat-banner--warning"><div><strong>A notificação de reapresentação vencida já está aberta</strong>{canReadProcess ? <p>Registre a emissão em Notificações ao proprietário para correr o prazo legal.</p> : null}</div>{canReadProcess ? <Link className="pat-btn" to="/patios/notificacoes?bloco=devidas">Ir para a notificação</Link> : null}</aside> : null}
      <PresentationHistory key={`historico:${item.id}`} item={item} context={context} onRefused={() => void refresh()} />
      <PresentationActions key={item.id} item={item} context={context} onDone={() => void refresh()} />
      {canReadProcess ? <div className="pat-ab-detail-actions"><Link className="pat-btn" to={`/patios/processos/${item.processId}`}>Abrir o dossiê</Link></div> : null}
    </div>;
  };
  const model: ApresentacoesViewModel = { list, counts, status, stale, lastUpdatedAt, target, page, pageSize, openKey, onTarget: (value) => write({ bloco: value }), onPage: (value) => write({ pagina: value }), onPageSize: (value) => { setPageSize(value); write({ pagina: 1 }); }, onToggle: (id) => setOpenKey((current) => current === id ? null : id), onRetry: () => void refresh(), renderDetail };
  return <ApresentacoesView model={model} />;
}
