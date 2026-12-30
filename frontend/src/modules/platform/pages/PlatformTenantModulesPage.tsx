if (typeof window !== "undefined" && import.meta.env?.MODE) void import("./platform-modules.css");
import { Save } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";

import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction, type StatePanelTone } from "../../../components/patterns";
import { Alert, Badge, Button, Card, Checkbox, Modal, Skeleton } from "../../../components/ui";
import { usePermissions } from "../../../providers/PermissionProvider";
import { ApiError } from "../../../services/api/client";
import { getPlatformTenantById, listPlatformTenantModules, updatePlatformTenantModules } from "../platform.service";
import type { PlatformModule, PlatformTenant } from "../platform.types";
import { usePlatformTenantDetail } from "../usePlatformTenantDetail";

const TITLE = "Módulos da Organização";

// A chave por organização recomeça a tela na troca: resposta atrasada de uma organização nunca aparece em outra.
export function PlatformTenantModulesPage() {
  const { tenantId = "" } = useParams();
  return <TenantModulesScreen key={tenantId} tenantId={tenantId} />;
}

function ModulesState({ tone, title, detail, onRetry }: { readonly tone: StatePanelTone; readonly title: string; readonly detail: string; readonly onRetry?: () => void }) {
  return (
    <section className="page-stack">
      <PageHeader kicker="Plataforma" title={TITLE} />
      <StatePanel tone={tone} title={title} detail={detail} actions={onRetry ? <StatePanelAction label="Tentar de novo" onClick={onRetry} /> : undefined} />
    </section>
  );
}

function TenantModulesScreen({ tenantId }: { readonly tenantId: string }) {
  const { permissions } = usePermissions();
  const canManageModules = permissions.includes("platform:modules:manage");
  const [tenant, setTenant] = useState<PlatformTenant | null>(null);
  const [modules, setModules] = useState<PlatformModule[]>([]);
  const [openModule, setOpenModule] = useState<string | null>(null);
  const [enabledModules, setEnabledModules] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [savingError, setSavingError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const modulesInFlight = useRef(false);
  const canSaveModules = !saving;
  const canConfirmEmpty = confirmEmpty && !saving;
  const detailState = usePlatformTenantDetail(tenantId);
  const lastDetail = useRef(detailState.data.detail);
  if (detailState.data.detail) lastDetail.current = detailState.data.detail;

  useEffect(() => {
    setLoading(true);
    setError(null);
    setRefused(false);
    Promise.all([getPlatformTenantById(tenantId), listPlatformTenantModules(tenantId)])
      .then(([tenantData, moduleData]) => {
        setTenant(tenantData);
        setModules(moduleData);
        setEnabledModules(moduleData.filter((module) => module.status === "enabled").map((module) => module.key));
      })
      .catch((item: Error) => {
        setRefused(item instanceof ApiError && (item.status === 401 || item.status === 403));
        setError(item.message);
      })
      .finally(() => setLoading(false));
  }, [tenantId, attempt]);

  const groupedModules = useMemo(
    () => ({
      "Módulos disponíveis": modules.filter((module) => module.category === "MVP"),
      "Fase 2": modules.filter((module) => module.category === "Fase 2"),
      Enterprise: modules.filter((module) => module.category === "Enterprise"),
    }),
    [modules],
  );

  function applyServerModules(next: PlatformModule[]) {
    setModules(next);
    setEnabledModules(next.filter((module) => module.status === "enabled").map((module) => module.key));
  }

  async function saveModules() {
    if (modulesInFlight.current) return;
    modulesInFlight.current = true;
    setSaving(true);
    setSavingError(null);
    try {
      applyServerModules(await updatePlatformTenantModules(tenantId, enabledModules));
    } catch (item) {
      applyServerModules(modules);
      const refused = item instanceof ApiError && item.status >= 400 && item.status < 500;
      setSavingError(item instanceof ApiError && item.status === 409 && item.reason === "module_change_requires_subscription" ? "Os módulos são definidos pela assinatura. Altere o plano para mudar este conjunto." : refused ? "Não foi possível salvar os módulos. Nada foi alterado." : "Não foi possível confirmar se os módulos foram salvos. Recarregue a página para ver a situação atual.");
    } finally {
      modulesInFlight.current = false;
      setSaving(false);
      setConfirmEmpty(false);
    }
  }

  function requestSave() {
    if (!canSaveModules) return;
    if (enabledModules.length === 0) { setConfirmEmpty(true); return; }
    void saveModules();
  }

  function confirmEmptySave() {
    if (!canConfirmEmpty) return;
    void saveModules();
  }

  function closeConfirmEmpty() {
    if (saving) return;
    setConfirmEmpty(false);
  }

  function toggleModule(module: PlatformModule) {
    if (!canManageModules) return;
    if (!module.availableInPlan) return;
    setEnabledModules((current) =>
      current.includes(module.key) ? current.filter((key) => key !== module.key) : [...current, module.key],
    );
  }

  if (loading || detailState.loading) {
    return (
      <section className="page-stack">
        <PageHeader kicker="Plataforma" title={TITLE} />
        <Skeleton lines={8} />
      </section>
    );
  }
  const retry = () => {
    setAttempt((current) => current + 1);
    void detailState.refresh();
  };
  if (refused || detailState.data.forbidden) {
    return <ModulesState tone="forbidden" title="Sem acesso aos módulos" detail="Seu perfil não tem permissão para consultar os módulos desta organização." />;
  }
  if (error || !tenant) {
    return <ModulesState tone="error" title="Módulos não encontrados" detail={error ?? "Não foi possível carregar os módulos."} onRetry={retry} />;
  }

  // Falha na releitura do plano: o último plano confirmado continua à vista, com o aviso.
  const stale = !detailState.data.detail && !detailState.data.notFound && lastDetail.current !== null;
  const detail = detailState.data.detail ?? (stale ? lastDetail.current : null);
  const subscription = detail?.subscription;
  const planName = subscription === null ? null : subscription?.planName;
  if (subscription !== null && !planName) {
    return <ModulesState tone="error" title="Plano indisponível" detail="Não foi possível consultar o plano desta organização. Tente novamente." onRetry={retry} />;
  }

  return (
    <section className="page-stack">
      <PageHeader
        kicker="Plataforma"
        title={TITLE}
        subtitle={<>{tenant.name} · {subscription === null ? "Sem plano contratado" : <>Plano: {planName}</>}</>}
        actions={canManageModules ? <Button disabled={!canSaveModules} onClick={requestSave}>
          <Save size={16} />
          Salvar alterações
        </Button> : undefined}
      />

      {stale ? <StaleDataBanner lastUpdatedAt={null} onRetry={() => void detailState.refresh(true)} /> : null}

      <Modal title="Desligar todos os módulos desta organização?" open={confirmEmpty} onClose={closeConfirmEmpty}>
        <div>
          <Button variant="secondary" disabled={saving} onClick={closeConfirmEmpty}>Cancelar</Button>
          <Button variant="danger" disabled={!canConfirmEmpty} onClick={confirmEmptySave}>Desligar todos</Button>
        </div>
      </Modal>

      {!canManageModules ? <Alert title="Somente consulta">Seu perfil só consulta os módulos desta organização.</Alert> : null}
      {savingError ? <Alert title="Alteração não concluída" tone="warning">{savingError}</Alert> : null}

      {modules.length === 0 ? <StatePanel tone="empty" title="Nenhum módulo" detail="Ainda não há módulos para mostrar nesta organização." /> : null}

      {modules.length > 0 ? Object.entries(groupedModules).filter(([, items]) => items.length > 0).map(([category, items]) => (
        <Card key={category} title={category}>
          <div className="platform-module-grid">
            {items.map((module) => (
              <article key={module.key} className="platform-module-card">
                <header>
                  <button
                    type="button"
                    className="pat-link"
                    aria-expanded={openModule === module.key}
                    onClick={() => setOpenModule((current) => current === module.key ? null : module.key)}
                  >
                    <strong>{module.name}</strong>
                  </button>
                  <Badge tone={!module.availableInPlan ? "danger" : enabledModules.includes(module.key) ? "success" : "default"}>
                    {!module.availableInPlan ? "Bloqueado" : enabledModules.includes(module.key) ? "Ligado" : "Desligado"}
                  </Badge>
                </header>
                {openModule === module.key ? <p>{module.description || "Descrição indisponível."}</p> : null}
                {canManageModules ? (
                  <Checkbox
                    label={module.availableInPlan ? "Habilitar módulo" : "Bloqueado pelo plano"}
                    checked={module.availableInPlan && enabledModules.includes(module.key)}
                    disabled={!module.availableInPlan}
                    onChange={() => toggleModule(module)}
                  />
                ) : null}
              </article>
            ))}
          </div>
        </Card>
      )) : null}
    </section>
  );
}
