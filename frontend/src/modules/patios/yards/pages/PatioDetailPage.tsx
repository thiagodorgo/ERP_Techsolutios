import { ArrowLeft, Ban, Car, CircleCheck, MapPin, Pencil, Plus } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { DetailProp, KpiStatCard, kpiRowClass, PageHeader, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { OccupancyMap } from "../../processes/components/OccupancyMap";
import { ProcessPickerModal } from "../../processes/components/ProcessPickerModal";
import { SpotPickerModal } from "../../processes/components/SpotPickerModal";
import { VacateSpotModal } from "../../processes/components/VacateSpotModal";
import { VehicleDossieModal } from "../../processes/components/VehicleDossieModal";
import { clearDossieParam, DOSSIE_PARAM, setDossieParam } from "../../processes/dossieDeepLink";
import { listProcessesByYard } from "../../processes/processes.service";
import type { ProcessListItem } from "../../processes/processes.types";
import { PayoutRulePanel } from "../components/PayoutRulePanel";
import { YardTaxProfilePanel } from "../components/YardTaxProfilePanel";
import { YardAreaFormModal } from "../components/YardAreaFormModal";
import { YardFormModal } from "../components/YardFormModal";
import { YardPriceSheetPanel } from "../components/YardPriceSheetPanel";
import { YardSpotFormModal } from "../components/YardSpotFormModal";
import { timezoneLabel } from "../components/aparencias/patiosAparencias.shared";
import { payoutRuleAccess } from "../usePayoutRules";
import { linkLabel, useYardLinkOptions } from "../useYardLinkOptions";
import { formatDocumentBr, formatPhoneBr, formatZipCodeBr, getYardActiveLabel, getYardActiveTone } from "../yards.adapter";
import { getYard, getYardOccupancy, listYardAreas, listYardSpots } from "../yards.service";
import type { YardAreaItem, YardItem, YardOccupancy, YardSpotItem, YardSpotStatus } from "../yards.types";

const backLinkStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, color: "var(--tela-info)", fontSize: 13, fontWeight: 700, marginBottom: 14, textDecoration: "none" };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)", fontSize: "var(--text-sm)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const rowStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 4px", borderBottom: "1px solid var(--border-subtle)", flexWrap: "wrap" };

type AreaNode = { readonly area: YardAreaItem; readonly depth: number };

// Estado da lista de vagas da área selecionada (§7: carregando, erro e vazio são estados distintos). "Carregando" vale
// enquanto a área selecionada ainda não teve a carga concluída (inclusive no 1º quadro, antes de o efeito disparar) e
// numa nova tentativa sem vagas na tela; um refresh com vagas já na tela mantém o mapa visível.
export type SpotsViewState = "loading" | "error" | "empty" | "ready";

export function spotsViewState(input: {
  readonly selectedAreaId: string | null;
  readonly loadedAreaId: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly count: number;
}): SpotsViewState {
  if (input.selectedAreaId !== input.loadedAreaId) return "loading";
  if (input.loading && input.count === 0) return "loading";
  if (input.error) return "error";
  return input.count === 0 ? "empty" : "ready";
}

export function PatioSpotsState({
  loading,
  error,
  isEmpty,
  onRetry,
  children,
}: {
  readonly loading: boolean;
  readonly error: string | null;
  readonly isEmpty: boolean;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}) {
  if (loading) return <Skeleton lines={5} />;
  if (error) {
    return (
      <StatePanel
        embedded
        tone="error"
        title="Não foi possível carregar as vagas"
        detail={error}
        actions={<StatePanelAction label="Tentar de novo" onClick={onRetry} />}
      />
    );
  }
  if (isEmpty) {
    return (
      <StatePanel
        embedded
        tone="empty"
        title="Nenhuma vaga cadastrada"
        detail="Cadastre a primeira vaga desta área. A situação começa como Livre; o bloqueio operacional (Livre⇄Bloqueada) é feito no botão Editar de cada vaga."
      />
    );
  }
  return <>{children}</>;
}

// Ω5P PR-08a — ação de movimentação de vaga a partir do mapa (impound:allocate). O backend garante a atomicidade
// (I1) e o estado válido (409/422).
type SpotAction =
  | { readonly kind: "allocate"; readonly spot: YardSpotItem }
  | { readonly kind: "move"; readonly spot: YardSpotItem; readonly processId: string }
  | { readonly kind: "vacate"; readonly spot: YardSpotItem; readonly processId: string }
  | null;

// Ordena as áreas como árvore (Quadra→Corredor→Fileira) via parentId, calculando a profundidade para indentação.
function toTree(areas: readonly YardAreaItem[]): AreaNode[] {
  const childrenByParent = new Map<string, YardAreaItem[]>();
  for (const area of areas) {
    const key = area.parentId ?? "__root__";
    const list = childrenByParent.get(key) ?? [];
    list.push(area);
    childrenByParent.set(key, list);
  }
  const ordered: AreaNode[] = [];
  const visited = new Set<string>();
  const walk = (parentKey: string, depth: number) => {
    const children = [...(childrenByParent.get(parentKey) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
    for (const area of children) {
      if (visited.has(area.id)) continue;
      visited.add(area.id);
      ordered.push({ area, depth });
      walk(area.id, depth + 1);
    }
  };
  walk("__root__", 0);
  // Órfãos (parent fora da janela) entram no topo para não sumirem.
  for (const area of areas) {
    if (!visited.has(area.id)) {
      visited.add(area.id);
      ordered.push({ area, depth: 0 });
    }
  }
  return ordered;
}

export function PatioDetailPage() {
  const { yardId } = useParams<{ yardId: string }>();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();

  const canCreate = can("yard:create");
  const canUpdate = can("yard:update");
  const canAllocate = can("impound:allocate");
  // B-LEG-M01-10 (achado 4) — a planilha de custos segue as permissões do módulo dono (price_tables:*).
  const canReadSheet = can("price_tables:read");
  const canCreateSheet = can("price_tables:create");
  const canUpdateSheet = can("price_tables:update");
  const payoutAccess = payoutRuleAccess(permissions);

  const [yard, setYard] = useState<YardItem | null>(null);
  const [areas, setAreas] = useState<YardAreaItem[]>([]);
  const [occupancy, setOccupancy] = useState<YardOccupancy | null>(null);
  const [spots, setSpots] = useState<YardSpotItem[]>([]);
  const [processIndex, setProcessIndex] = useState<Map<string, ProcessListItem>>(new Map());
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [spotFilter, setSpotFilter] = useState<YardSpotStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [spotsLoading, setSpotsLoading] = useState(false);
  const [spotsError, setSpotsError] = useState<string | null>(null);
  const [spotsAreaId, setSpotsAreaId] = useState<string | null>(null);
  const spotsRequestRef = useRef(0);

  const [yardModalOpen, setYardModalOpen] = useState(false);
  const [areaModal, setAreaModal] = useState<{ open: boolean; area: YardAreaItem | null }>({ open: false, area: null });
  const [spotModal, setSpotModal] = useState<{ open: boolean; spot: YardSpotItem | null }>({ open: false, spot: null });
  const [spotAction, setSpotAction] = useState<SpotAction>(null);

  // Ω-VID PR-07 — dossiê do veículo num modal grande, aberto ao clicar na vaga ocupada. Deep-link ?dossie=<processId>
  // é a FONTE DA VERDADE do estado {open,processId}: abrir empurra o param (o botão-voltar fecha o modal); fechar o
  // remove (replace, sem lixo no histórico); montar com ?dossie= já preenchido (refresh/link) abre automaticamente.
  const [searchParams, setSearchParams] = useSearchParams();
  const dossieProcessId = searchParams.get(DOSSIE_PARAM);
  // B-GRV-TELA-TROCA-DE-REGISTRO (F1c) — com janela ou aviso à vista sobre a ficha, ela não troca de veículo (Voltar, Avançar,
  // link): título, dados e gravação seguem no veículo em que a pessoa digitou. Solta a trava, abre a do endereço, do zero.
  const [heldDossie, setHeldDossie] = useState<string | null>(null);
  const shownDossie = heldDossie ?? dossieProcessId;

  const openDossie = useCallback(
    (processId: string) => setSearchParams(setDossieParam(searchParams, processId)),
    [searchParams, setSearchParams],
  );

  const closeDossie = useCallback(() => {
    setHeldDossie(null);
    setSearchParams(clearDossieParam(searchParams), { replace: true });
  }, [searchParams, setSearchParams]);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const loadYard = useCallback(async () => {
    if (!yardId || !activeContext) return;
    setLoading(true);
    setError(null);
    setNotFound(false);
    try {
      const [yardData, areaData, occ, processes] = await Promise.all([
        getYard(context, yardId),
        listYardAreas(context, yardId).catch(() => []),
        getYardOccupancy(context, yardId).catch(() => null),
        listProcessesByYard(context, yardId).catch(() => [] as ProcessListItem[]),
      ]);
      setYard(yardData);
      setNotFound(!yardData);
      setAreas(areaData);
      setOccupancy(occ);
      setProcessIndex(new Map(processes.map((process) => [process.id, process])));
      setSelectedAreaId((current) => (current && areaData.some((area) => area.id === current) ? current : areaData[0]?.id ?? null));
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err ? (err as { status?: number }).status : undefined;
      if (status === 404) setNotFound(true);
      else setError("Não foi possível carregar o pátio.");
    } finally {
      setLoading(false);
    }
  }, [yardId, activeContext, context]);

  const loadSpots = useCallback(async () => {
    const requestId = ++spotsRequestRef.current;
    if (!selectedAreaId || !activeContext) {
      setSpots([]);
      setSpotsError(null);
      setSpotsLoading(false);
      setSpotsAreaId(selectedAreaId);
      return;
    }
    setSpotsLoading(true);
    setSpotsError(null);
    try {
      const data = await listYardSpots(context, selectedAreaId);
      if (spotsRequestRef.current === requestId) setSpots(data);
    } catch {
      if (spotsRequestRef.current === requestId) {
        setSpots([]);
        setSpotsError("Tente novamente para consultar as vagas desta área.");
      }
    } finally {
      if (spotsRequestRef.current === requestId) {
        setSpotsLoading(false);
        setSpotsAreaId(selectedAreaId);
      }
    }
  }, [selectedAreaId, activeContext, context]);

  useEffect(() => {
    void loadYard();
  }, [loadYard]);

  useEffect(() => {
    void loadSpots();
  }, [loadSpots]);

  useAutoRefresh(loadYard, { enabled: Boolean(yardId && activeContext) });

  const links = useYardLinkOptions(context, Boolean(yardId && activeContext));
  const tree = useMemo(() => toTree(areas), [areas]);
  const selectedArea = useMemo(() => areas.find((area) => area.id === selectedAreaId) ?? null, [areas, selectedAreaId]);
  const visibleSpots = spotFilter ? spots.filter((spot) => spot.status === spotFilter) : spots;
  const spotsView = spotsViewState({
    selectedAreaId,
    loadedAreaId: spotsAreaId,
    loading: spotsLoading,
    error: spotsError,
    count: spots.length,
  });

  // §allowlist: currentProcessId nunca é renderizado cru — o join resolve a PLACA a partir da lista de processos.
  const resolveProcess = useCallback((processId: string) => processIndex.get(processId), [processIndex]);
  const occupiedProcessIds = useMemo(
    () => new Set((occupancy?.items ?? []).map((item) => item.currentProcessId).filter((id): id is string => Boolean(id))),
    [occupancy],
  );

  function reloadAfterAction() {
    setSpotAction(null);
    void loadSpots();
    void loadYard();
  }

  return (
    <section className="page-stack work-orders-page">
      <Link to="/patios/patios" style={backLinkStyle}>
        <ArrowLeft size={16} aria-hidden /> Voltar aos pátios
      </Link>

      {loading && !yard ? <Skeleton lines={6} /> : null}

      {error ? (
        <Alert title="Não foi possível carregar o pátio" tone="warning">
          {error}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={() => void loadYard()}>
            Tentar novamente
          </Button>
        </Alert>
      ) : null}

      {!loading && !error && notFound ? (
        <StatePanel tone="not-found" title="Pátio não encontrado" detail="O pátio pode ter sido removido ou o endereço está incorreto. Volte à lista de pátios." />
      ) : null}

      {yard ? (
        <>
          {/* V4 — cabeçalho padrão do sistema (PageHeader): título e subtítulo à esquerda, ações à direita. */}
          <PageHeader
            kicker="PÁTIOS"
            title={
              <>
                {yard.name} <Chip tone={getYardActiveTone(yard.active)}>{getYardActiveLabel(yard.active)}</Chip>
              </>
            }
            subtitle={`${yard.address} · Fuso horário: ${timezoneLabel(yard.timezone)}`}
            actions={
              canUpdate ? (
                <button type="button" className="pat-btn pat-btn--primary" onClick={() => setYardModalOpen(true)}>
                  <Pencil size={15} aria-hidden="true" /> Editar pátio
                </button>
              ) : null
            }
          />

          {occupancy ? (
            <div className={kpiRowClass(4)} aria-label="Ocupação do pátio">
              <KpiStatCard
                icon={MapPin}
                iconBg="var(--tela-info-fundo)"
                iconColor="var(--tela-info)"
                label="Vagas"
                value={occupancy.summary.total}
                onClick={selectedArea ? () => setSpotFilter(null) : undefined}
                pressed={spotFilter === null}
              />
              <KpiStatCard
                icon={CircleCheck}
                iconBg="var(--tela-ok-fundo)"
                iconColor="var(--tela-ok-marca)"
                label="Livres"
                value={occupancy.summary.free}
                onClick={selectedArea ? () => setSpotFilter((current) => current === "FREE" ? null : "FREE") : undefined}
                pressed={spotFilter === "FREE"}
              />
              <KpiStatCard
                icon={Car}
                iconBg="var(--tela-aviso-fundo)"
                iconColor="var(--tela-aviso-marca)"
                label="Ocupadas"
                value={occupancy.summary.occupied}
                onClick={selectedArea ? () => setSpotFilter((current) => current === "OCCUPIED" ? null : "OCCUPIED") : undefined}
                pressed={spotFilter === "OCCUPIED"}
              />
              <KpiStatCard
                icon={Ban}
                iconBg="var(--tela-perigo-fundo)"
                iconColor="var(--tela-perigo-marca)"
                label="Bloqueadas"
                value={occupancy.summary.blocked}
                onClick={selectedArea ? () => setSpotFilter((current) => current === "BLOCKED" ? null : "BLOCKED") : undefined}
                pressed={spotFilter === "BLOCKED"}
              />
            </div>
          ) : (
            <p style={mutedStyle}>Resumo de ocupação indisponível no momento.</p>
          )}

          <Card title="Dados do pátio">
            <div className="patio-dados-grid">
              <DetailProp label="CPF/CNPJ">{yard.document ? formatDocumentBr(yard.document) : "—"}</DetailProp>
              <DetailProp label="Razão social">{yard.legalName ?? "—"}</DetailProp>
              <DetailProp label="Nome fantasia">{yard.tradeName ?? "—"}</DetailProp>
              <DetailProp label="Código IBGE">{yard.cityIbgeCode ?? "—"}</DetailProp>
              <DetailProp label="Logradouro">{yard.street ?? "—"}</DetailProp>
              <DetailProp label="Número">{yard.addressNumber ?? "—"}</DetailProp>
              <DetailProp label="Complemento">{yard.addressComplement ?? "—"}</DetailProp>
              <DetailProp label="Bairro">{yard.addressNeighborhood ?? "—"}</DetailProp>
              <DetailProp label="Cidade">{yard.addressCity ?? "—"}</DetailProp>
              <DetailProp label="UF">{yard.addressState ?? "—"}</DetailProp>
              <DetailProp label="CEP">{yard.zipCode ? formatZipCodeBr(yard.zipCode) : "—"}</DetailProp>
              <DetailProp label="Telefone">{yard.phone ? formatPhoneBr(yard.phone) : "—"}</DetailProp>
              <DetailProp label="E-mail">{yard.email ?? "—"}</DetailProp>
              <DetailProp label="Responsável">{yard.managerName ?? "—"}</DetailProp>
              <DetailProp label="CPF do responsável">{yard.managerDocument ? formatDocumentBr(yard.managerDocument) : "—"}</DetailProp>
              <DetailProp label="Delegacia de referência">{linkLabel(yard.policeStationId, links.policeStations)}</DetailProp>
              <DetailProp label="Caixa (conta financeira)">{linkLabel(yard.financialAccountId, links.financialAccounts)}</DetailProp>
              <DetailProp label="Banco">{yard.bankCode ?? "—"}</DetailProp>
              <DetailProp label="Agência">{[yard.bankAgency, yard.bankAgencyDigit].filter(Boolean).join("-") || "—"}</DetailProp>
              <DetailProp label="Conta">{[yard.bankAccount, yard.bankAccountDigit].filter(Boolean).join("-") || "—"}</DetailProp>
              <DetailProp label="Tipo de conta">{yard.bankAccountType === "CONTA_POUPANCA" ? "Conta poupança" : yard.bankAccountType === "CONTA_CORRENTE" ? "Conta corrente" : "—"}</DetailProp>
              <DetailProp label="Coordenadas">{yard.latitude != null && yard.longitude != null ? `${yard.latitude}, ${yard.longitude}` : "—"}</DetailProp>
            </div>
          </Card>

          {payoutAccess.canReadRules ? (
            <YardTaxProfilePanel key={`fiscal:${yard.id}`} yardId={yard.id} timezone={yard.timezone} context={context} canReadRules canManageRules={payoutAccess.canManageRules} />
          ) : null}

          <YardPriceSheetPanel key={yard.id} yardId={yard.id} context={context} canRead={canReadSheet} canCreate={canCreateSheet} canUpdate={canUpdateSheet} />

          {payoutAccess.canReadRules ? (
            <PayoutRulePanel key={yard.id} yardId={yard.id} timezone={yard.timezone} context={context} canReadRules canManageRules={payoutAccess.canManageRules} />
          ) : null}

          <Card
            title="Áreas"
            action={
              canCreate ? (
                <Button type="button" size="sm" onClick={() => setAreaModal({ open: true, area: null })}>
                  <Plus size={14} aria-hidden /> Nova área
                </Button>
              ) : (
                <span style={countStyle}>{tree.length} área(s)</span>
              )
            }
          >
            {tree.length === 0 ? (
              <StatePanel embedded tone="empty" title="Nenhuma área cadastrada" detail="Cadastre a primeira área (quadra, corredor ou fileira) para organizar as vagas do pátio." />
            ) : (
              <div>
                {areas.some((area) => area.duplicateTopName) ? (
                  <div role="status">
                    <Alert title="Há áreas com o mesmo nome" tone="warning">
                      Renomeie uma das áreas marcadas como "Nome repetido" para não confundir as vagas.
                    </Alert>
                  </div>
                ) : null}
                {tree.map(({ area, depth }) => (
                  <div key={area.id} style={{ ...rowStyle, paddingLeft: 4 + depth * 20 }}>
                    <button
                      type="button"
                      onClick={() => setSelectedAreaId(area.id)}
                      aria-pressed={area.id === selectedAreaId}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        background: "none",
                        border: "none",
                        cursor: "pointer",
                        textAlign: "left",
                        fontWeight: area.id === selectedAreaId ? 800 : 600,
                        color: area.id === selectedAreaId ? "var(--tela-info)" : "var(--text-strong)",
                      }}
                    >
                      <Chip tone="default">{area.kindLabel}</Chip>
                      <span>{area.name}</span>
                      <span style={mutedStyle}>· {area.vehicleClassLabel}</span>
                      {area.covered ? <span style={mutedStyle}>· Coberta</span> : null}
                      {area.duplicateTopName ? <Chip tone="warning">Nome repetido</Chip> : null}
                    </button>
                    {canUpdate ? (
                      <Button type="button" size="sm" variant="ghost" aria-label={`Editar a área ${area.name}`} onClick={() => setAreaModal({ open: true, area })}>
                        <Pencil size={13} aria-hidden /> Editar
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {selectedArea ? (
            <Card
              title={`Vagas · ${selectedArea.name}`}
              action={
                canCreate ? (
                  <Button type="button" size="sm" onClick={() => setSpotModal({ open: true, spot: null })}>
                    <Plus size={14} aria-hidden /> Nova vaga
                  </Button>
                ) : (
                  <span style={countStyle}>{spots.length} vaga(s)</span>
                )
              }
            >
              <PatioSpotsState
                loading={spotsView === "loading"}
                error={spotsView === "error" ? spotsError : null}
                isEmpty={spotsView === "empty"}
                onRetry={() => void loadSpots()}
              >
                <>
                  {canUpdate ? (
                    <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
                      <span style={mutedStyle}>Use o botão Editar de cada vaga para ajustar a configuração ou bloquear/desbloquear (Livre⇄Bloqueada).</span>
                    </div>
                  ) : null}
                  {visibleSpots.length ? (
                    <OccupancyMap
                      spots={visibleSpots}
                      resolveProcess={resolveProcess}
                      canAllocate={canAllocate}
                      canEdit={canUpdate}
                      onAllocate={(spot) => setSpotAction({ kind: "allocate", spot })}
                      onMove={(spot, processId) => setSpotAction({ kind: "move", spot, processId })}
                      onVacate={(spot, processId) => setSpotAction({ kind: "vacate", spot, processId })}
                      onEdit={(spot) => setSpotModal({ open: true, spot })}
                      onOpenDossie={openDossie}
                    />
                  ) : (
                    <StatePanel
                      embedded
                      tone="empty"
                      title="Nenhuma vaga nesta situação"
                      detail="A área selecionada não tem vagas na situação escolhida."
                      actions={<StatePanelAction label="Mostrar todas as vagas" onClick={() => setSpotFilter(null)} />}
                    />
                  )}
                </>
              </PatioSpotsState>
            </Card>
          ) : null}
        </>
      ) : null}

      {yardModalOpen && yard ? (
        <YardFormModal
          key={yard.id}
          yard={yard}
          context={context}
          onClose={() => setYardModalOpen(false)}
          onSaved={() => {
            setYardModalOpen(false);
            void loadYard();
          }}
        />
      ) : null}

      {areaModal.open && yardId ? (
        <YardAreaFormModal
          key={areaModal.area?.id ?? "new-area"}
          yardId={yardId}
          area={areaModal.area}
          areas={areas}
          context={context}
          onClose={() => setAreaModal({ open: false, area: null })}
          onSaved={() => {
            setAreaModal({ open: false, area: null });
            void loadYard();
          }}
        />
      ) : null}

      {spotModal.open && selectedArea ? (
        <YardSpotFormModal
          key={spotModal.spot?.id ?? "new-spot"}
          areaId={selectedArea.id}
          spot={spotModal.spot}
          context={context}
          onClose={() => setSpotModal({ open: false, spot: null })}
          onSaved={() => {
            setSpotModal({ open: false, spot: null });
            void loadSpots();
            void loadYard();
          }}
        />
      ) : null}

      {spotAction?.kind === "allocate" ? (
        <ProcessPickerModal
          key={spotAction.spot.id}
          spotId={spotAction.spot.id}
          spotCode={spotAction.spot.code}
          context={context}
          excludeProcessIds={occupiedProcessIds}
          onClose={() => setSpotAction(null)}
          onDone={reloadAfterAction}
        />
      ) : null}

      {spotAction?.kind === "move" ? (
        <SpotPickerModal
          key={`${spotAction.processId}:${spotAction.spot.id}`}
          processId={spotAction.processId}
          mode="move"
          fromSpotId={spotAction.spot.id}
          currentYardId={processIndex.get(spotAction.processId)?.status === "IN_REMOVAL" ? null : yardId}
          context={context}
          onClose={() => setSpotAction(null)}
          onDone={reloadAfterAction}
        />
      ) : null}

      {spotAction?.kind === "vacate" ? (
        <VacateSpotModal
          key={`${spotAction.processId}:${spotAction.spot.id}`}
          processId={spotAction.processId}
          spotId={spotAction.spot.id}
          spotCode={spotAction.spot.code}
          context={context}
          onClose={() => setSpotAction(null)}
          onDone={reloadAfterAction}
        />
      ) : null}

      {/* Ω-VID PR-07 — dossiê do veículo (modal grande com abas), aberto pela vaga ocupada e por ?dossie= (deep-link).
          A presença do param dirige a abertura (refresh/link compartilhado reabrem o modal no processo certo). */}
      {shownDossie ? (
        <VehicleDossieModal key={shownDossie} processId={shownDossie} otherRequested={shownDossie !== dossieProcessId} onHoldChange={setHeldDossie} onClose={closeDossie} />
      ) : null}
    </section>
  );
}

export default PatioDetailPage;
