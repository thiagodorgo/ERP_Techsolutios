import { StatePanel, StatePanelAction } from "../../../components/patterns";
import { RefreshCw } from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";

import { Alert, Button, Card, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useExternalLookupLimits } from "../../registry/parties/external-lookup/useExternalLookupLimits";
import type { ExternalLookupApiContext, ExternalLookupLimitItem, ExternalLookupLimitPage } from "../../registry/parties/external-lookup/external-lookup.types";
import { ExternalLookupLimitModal } from "./ExternalLookupLimitModal";

export type ExternalLookupLimitFilter = "all" | "used" | "inProgress";

export function isLimitRowToggleKey(event: Pick<KeyboardEvent, "key">): boolean {
  return event.key === "Enter" || event.key === " ";
}

export function ExternalLookupLimitsView({ page, loading, isRefreshing, error, openId, filter, onFilter, onToggle, onEdit, onRetry, onLoadMore }: {
  readonly page: ExternalLookupLimitPage | null;
  readonly loading: boolean;
  readonly isRefreshing: boolean;
  readonly error: string | null;
  readonly openId: string | null;
  readonly filter: ExternalLookupLimitFilter;
  readonly onFilter: (filter: ExternalLookupLimitFilter) => void;
  readonly onToggle: (userId: string) => void;
  readonly onEdit: (item: ExternalLookupLimitItem) => void;
  readonly onRetry: () => void;
  readonly onLoadMore: () => void;
}) {
  const items = page?.items ?? [];
  const filtered = items.filter((item) => filter === "all" || (filter === "used" ? item.usedToday > 0 : item.unsettledToday > 0));
  const suffix = page?.nextCursor ? " nesta página" : "";

  if (loading && !page) return <Card title="Tetos diários de consulta externa"><Skeleton lines={5} /></Card>;
  if (error && !page) return <Card title="Tetos diários de consulta externa"><StatePanel tone="error" title="Não foi possível carregar" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />} /></Card>;

  return (
    <Card title="Tetos diários de consulta externa" action={isRefreshing ? <span className="external-lookup-refreshing"><RefreshCw size={14} aria-hidden /> Atualizando</span> : null}>
      <p className="external-lookup-intro">Acompanhe o uso de hoje e ajuste o teto individual.</p>
      {page ? <p className="external-lookup-business-date">Dia de negócio: <strong>{page.businessDate.replace(/^(\d{4})-(\d{2})-(\d{2}).*$/, "$3/$2/$1")}</strong> · renovação: <strong>{new Date(page.resetsAt).toLocaleString("pt-BR")}</strong></p> : null}
      <div className="external-lookup-metrics" aria-label="Indicadores de tetos">
        <button type="button" className={filter === "all" ? "is-active" : ""} onClick={() => onFilter("all")}><strong>{items.length}</strong><span>Usuários com teto{suffix}</span></button>
        <button type="button" className={filter === "used" ? "is-active" : ""} onClick={() => onFilter("used")}><strong>{items.reduce((sum, item) => sum + item.usedToday, 0)}</strong><span>Uso hoje{suffix}</span></button>
        <button type="button" className={filter === "inProgress" ? "is-active" : ""} onClick={() => onFilter("inProgress")}><strong>{items.reduce((sum, item) => sum + item.unsettledToday, 0)}</strong><span>Em andamento{suffix}</span></button>
      </div>
      {filter !== "all" ? <Button type="button" variant="ghost" size="sm" onClick={() => onFilter("all")}>Remover filtro</Button> : null}
      {error ? <><Alert title="A lista visível foi mantida" tone="warning">{error}</Alert><Button type="button" variant="secondary" onClick={onRetry}>Tentar novamente</Button></> : null}
      {!loading && items.length === 0 ? <StatePanel tone="empty" title="Nenhum teto configurado" detail="A lista mostra somente pessoas que já têm um teto diário configurado." /> : null}
      {items.length > 0 && filtered.length === 0 ? <StatePanel tone="empty" title="Nenhum resultado neste filtro" detail="Remova o filtro para voltar à lista completa desta página." /> : null}
      <div className="external-lookup-limit-list">
        {filtered.map((item) => {
          const open = item.userId === openId;
          return <article key={item.userId} className="external-lookup-limit-item">
            <button type="button" className="external-lookup-limit-row" aria-expanded={open} onClick={() => onToggle(item.userId)} onKeyDown={(event) => { if (isLimitRowToggleKey(event)) { event.preventDefault(); onToggle(item.userId); } }}>
              <span title={item.name}>{item.name}</span><span>Teto <strong>{item.dailyLimit}</strong></span><span>Uso <strong>{item.usedToday}</strong></span><span>Em andamento <strong>{item.unsettledToday}</strong></span><span>Saldo <strong>{item.remainingToday}</strong></span>
            </button>
            {open ? <div className="external-lookup-limit-detail"><span>Atualizado em {new Date(item.updatedAt).toLocaleString("pt-BR")}</span><Button type="button" size="sm" onClick={() => onEdit(item)}>Alterar teto</Button></div> : null}
          </article>;
        })}
      </div>
      {page?.nextCursor ? <Button type="button" variant="secondary" onClick={onLoadMore} disabled={isRefreshing}>Carregar mais</Button> : null}
    </Card>
  );
}

export function ExternalLookupLimitsSection({ context }: { readonly context: ExternalLookupApiContext }) {
  const { can } = usePermissions();
  const canUpdate = can("tenant_settings:update");
  const state = useExternalLookupLimits(canUpdate, context);
  const [filter, setFilter] = useState<ExternalLookupLimitFilter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ExternalLookupLimitItem | null>(null);
  useAutoRefresh(state.refresh, { enabled: canUpdate && Boolean(context.tenantId) });
  const selected = useMemo(() => editing && state.page?.items.find((item) => item.userId === editing.userId) || editing, [editing, state.page]);
  if (!canUpdate) return null;
  return <>
    <ExternalLookupLimitsView page={state.page} loading={state.loading} isRefreshing={state.isRefreshing} error={state.error} openId={openId} filter={filter} onFilter={setFilter} onToggle={(userId) => setOpenId((current) => current === userId ? null : userId)} onEdit={setEditing} onRetry={() => void state.retry()} onLoadMore={() => void state.loadMore()} />
    <ExternalLookupLimitModal item={selected} open={Boolean(selected)} onClose={() => setEditing(null)} onSaved={() => setOpenId(null)} save={state.save} />
  </>;
}
