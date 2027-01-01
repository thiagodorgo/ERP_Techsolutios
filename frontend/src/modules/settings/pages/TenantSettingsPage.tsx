import { useState } from "react";
import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Badge, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { TenantSettingsGroups } from "../components/TenantSettingsGroups";
import { ExternalLookupLimitsSection } from "../components/ExternalLookupLimitsSection";
import { useTenantSettings } from "../useTenantSettings";
import { TenantSettingRow } from "../components/TenantSettingRow";

// Configurações da Organização (Ω2-e) — DATA-BACKED por parâmetros key-value reais
// (`GET /api/v1/tenant-settings`). Os parâmetros são agrupados por `category` (apresentação só
// decora com título/ícone). Página gated por `tenant_settings:read`; edição por
// `tenant_settings:update` (o botão Salvar some para quem só lê). D-007: nada é fabricado.

export function TenantSettingsPage() {
  const { items, loading, error, forbidden, lastUpdatedAt, refresh, context } = useTenantSettings();
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) && !forbidden });
  const { can } = usePermissions();

  const [drafts, setDrafts] = useState<ReadonlySet<string>>(new Set());
  const canUpdate = can("tenant_settings:update");
  const onDirtyChange = (key: string, dirty: boolean) => setDrafts((current) => { const next = new Set(current); if (dirty) next.add(key); else next.delete(key); return next; });
  const retry = () => void refresh(items.length > 0);

  const header = (
    <PageHeader
      kicker="Administrador"
      title="Configurações"
      subtitle="Parâmetros da organização — valores reais, agrupados por categoria."
      actions={canUpdate ? undefined : <Badge tone="info">Somente leitura</Badge>}
    />
  );

  if (forbidden && drafts.size === 0) {
    return (
      <section className="page-stack tenant-settings-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar os parâmetros da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack tenant-settings-page">
      {header}

      {forbidden ? <div role="alert">Acesso recusado na atualização. Seu texto foi mantido; confira seu acesso antes de salvar.</div> : null}
      {error && !forbidden && items.length > 0 ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={retry} /> : null}

      {loading && items.length === 0 ? <Skeleton lines={6} /> : null}

      {!loading && error && items.length === 0 ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar os parâmetros"
          detail={error}
          actions={<StatePanelAction label="Tentar de novo" onClick={retry} />}
        />
      ) : null}

      {!loading && !error && items.length === 0 ? (
        <StatePanel
          tone="empty"
          title="Nenhum parâmetro configurado"
          detail="Os parâmetros da organização aparecem aqui assim que forem provisionados. A tela atualiza automaticamente."
        />
      ) : null}

      {items.length > 0 ? (
        <TenantSettingsGroups key={`parametros-${context.tenantId}`} items={items} canUpdate={canUpdate} context={context} forbidden={forbidden} onDirtyChange={onDirtyChange} onSaved={() => void refresh(true)} />
      ) : null}

      {canUpdate && !forbidden ? <ExternalLookupLimitsSection key={`tetos-${context.tenantId}`} context={context} /> : null}
      {canUpdate && !forbidden && !loading && !error && !items.some(item => item.key === "field_operations.work_hours") ? (
        <TenantSettingRow key={`expediente-${context.tenantId}`} canUpdate context={context} onDirtyChange={onDirtyChange} onSaved={() => void refresh(true)} item={{
          key: "field_operations.work_hours", value: "null", category: "field_operations", updatedAt: null,
          description: "Expediente ainda não cadastrado. As alterações só valem após salvar.",
        }} />
      ) : null}
    </section>
  );
}

export default TenantSettingsPage;
