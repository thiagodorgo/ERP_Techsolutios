import { useCallback, useEffect, useMemo, useState } from "react";

import { PageHeader, StatePanel } from "../../../../components/patterns";
import { DENSE_LIST_FETCH_LIMIT } from "../../../../components/dense-list";
import { Alert, Button, Checkbox, Modal, Select } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { usePatiosDashboardSummary } from "../../dashboard/usePatiosDashboardSummary";
import { readsWholeCompany } from "../../../fleet/guincheiros/guincheiros.service";
import { PatiosViewB } from "../components/aparencias/PatiosViewB";
import type { PatiosViewProps } from "../components/aparencias/patiosAparencias.shared";
import { YardFormModal } from "../components/YardFormModal";
import { YardGroupModal } from "../components/YardGroupModal";
import { useYardGroups } from "../useYardGroups";
import type { YardGroup, YardItem, YardsFilters, YardsApiContext } from "../yards.types";
import { useYards } from "../useYards";
import { assignYardGroupToMany, getYard, listYardsFromApi } from "../yards.service";
import { readAllPages } from "../../../../services/api/read-all-pages";

// Funções puras da tela (TELAS PR-D), agora no módulo compartilhado das aparências; seguem exportadas daqui.
export { computeYardKpis, occupancyTone, shouldShowInvite } from "../components/aparencias/patiosAparencias.shared";

// TELAS PADRONIZADAS PR-D — Pátios no padrão do protótipo do dono (sc_patios).
// Fontes REAIS: /api/v1/yards (useYards) para o cadastro + /patios/dashboard/summary (usePatiosDashboardSummary,
// sob impound:read) para a OCUPAÇÃO por pátio, veículos em custódia e fila de liberações — é UMA requisição e o
// app já a consome no Painel (achado da junta do PR-D: a degradação "não há ocupação na lista" era FALSA).
// Sem impound:read (ou com o resumo indisponível) a coluna degrada honestamente para CAPACIDADE PREVISTA.
//
// B-CONFIGURACOES-USUARIO (F7) — a tela tem um só desenho: o analítico (antiga aparência B), com o que só as
// antigas A e C tinham. Esta página é o CONTÊINER: busca o cadastro, o resumo e a auto-atualização uma vez.
const STABLE_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
// B-LEG-M01-10 (A3/N2) — filtro "Sem dado fiscal" do SERVIDOR (GET /yards?missing_fiscal=true): pedido UMA vez na
// abertura (a contagem do bloco nunca afirma 0 sem dado), de novo depois de salvar e a cada auto-atualização.
const MISSING_FISCAL_FILTERS: YardsFilters = { ...STABLE_FILTERS, missingFiscal: true };
const MISSING_COMPLETE_FILTERS: YardsFilters = { ...STABLE_FILTERS, missingComplete: true };

export function PatiosPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const scope = JSON.stringify([session?.user.id, activeContext?.tenantId, activeContext?.branchId]);
  return <PatiosContent key={scope} />;
}

function PatiosContent() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, denied, stale, lastUpdatedAt, refresh } = useYards(STABLE_FILTERS);
  const { summary, denied: summaryDenied } = usePatiosDashboardSummary();
  // B-CADASTROS-COMPLETOS (F4) — grupos de pátios: a janela (criar/renomear) e o filtro "Sem grupo" consomem a
  // MESMA lista, carregada UMA vez. Modo mock/erro → lista vazia honesta (useYardGroups).
  const { groups, loading: groupsLoading, error: groupsError, refresh: refreshGroups } = useYardGroups();

  const [editing, setEditing] = useState<YardItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [semGrupoOpen, setSemGrupoOpen] = useState(false);
  const [wholeCompany, setWholeCompany] = useState<{ tenantId: string; token: string; value: boolean } | null>(null);
  const [missingOnly, setMissingOnly] = useState(false);
  // B-CADSEM (F16) — "Falta completar": pedido só no clique (GET /yards?missing_complete=true); só filtra com resposta.
  const [complete, setComplete] = useState<{ items: YardItem[] | null; busy: boolean; error: boolean }>({ items: null, busy: false, error: false });
  // B-LEG-M01-10 (A3) — contagem e itens de "Sem dado fiscal" vêm do FILTRO DO SERVIDOR (?missing_fiscal=true).
  const [missingFiscal, setMissingFiscal] = useState<{ items: YardItem[]; total: number; error: boolean }>({ items: [], total: 0, error: false });

  useEffect(() => {
    if (!denied) return;
    setEditing(null); setModalOpen(false); setGroupsOpen(false); setSemGrupoOpen(false); setMissingOnly(false);
    setComplete({ items: null, busy: false, error: false });
    setMissingFiscal({ items: [], total: 0, error: true });
  }, [denied]);

  const canCreate = can("yard:create");
  const canUpdate = can("yard:update");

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

  // O mesmo alcance efetivo lido em /me pelas demais telas; resposta antiga de outra sessão não libera ações.
  useEffect(() => {
    if (!activeContext || !session?.accessToken || !(canCreate || canUpdate)) return;
    let alive = true;
    const tenantId = activeContext.tenantId;
    const token = session.accessToken;
    void readsWholeCompany(context).then((value) => {
      if (alive) setWholeCompany({ tenantId, token, value });
    });
    return () => { alive = false; };
  }, [activeContext, canCreate, canUpdate, context, session?.accessToken]);
  const reachesAll = Boolean(wholeCompany && activeContext && session?.accessToken && wholeCompany.tenantId === activeContext.tenantId && wholeCompany.token === session.accessToken && wholeCompany.value);

  // B-LEG-M01-10 (N2/V8) — a contagem de "Sem dado fiscal" é carregada NA ABERTURA (não só no clique). Falha da
  // consulta (o serviço devolve `source: "fallback"`) é ERRO declarado: o bloco mostra "—" e a lista filtrada mostra
  // "Tentar de novo" — nunca 0 e "Nenhum pátio encontrado" como se fosse fato.
  const reloadMissingFiscal = useCallback(async () => {
    try {
      const data = await readAllPages((page) => listYardsFromApi(context, { ...MISSING_FISCAL_FILTERS, ...page }));
      if (data.source === "fallback") setMissingFiscal({ items: [], total: 0, error: true });
      else setMissingFiscal({ items: data.items, total: data.pagination.total, error: false });
    } catch {
      setMissingFiscal({ items: [], total: 0, error: true });
    }
  }, [context]);

  useEffect(() => {
    void reloadMissingFiscal();
  }, [reloadMissingFiscal]);

  const loadMissingComplete = useCallback(async () => {
    setComplete((current) => ({ ...current, busy: true, error: false }));
    const data = await readAllPages((page) => listYardsFromApi(context, { ...MISSING_COMPLETE_FILTERS, ...page })).catch(() => null);
    if (!data || data.source === "fallback") setComplete({ items: null, busy: false, error: true });
    else setComplete({ items: data.items, busy: false, error: false });
  }, [context]);
  const completingOn = complete.items !== null;
  const clearComplete = useCallback(() => setComplete({ items: null, busy: false, error: false }), []);
  // Outra organização ou sessão: o filtro antigo não vale mais.
  useEffect(() => clearComplete(), [clearComplete, context]);

  // A contagem fiscal entra na auto-atualização junto com o cadastro.
  const refreshAll = useCallback(
    async (background?: boolean) => {
      await Promise.all([refresh(background), reloadMissingFiscal(), completingOn ? loadMissingComplete() : undefined]);
    },
    [completingOn, loadMissingComplete, refresh, reloadMissingFiscal],
  );
  useAutoRefresh(refreshAll, { enabled: Boolean(activeContext) });

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  async function openEdit(yard: YardItem) {
    // B-LEG-M01-10 (A2) — carrega o pátio COMPLETO (GET do detalhe) antes de editar: o item da lista não
    // traz fiscais/bancários e o formulário os zeraria. Em falha, abre com o item da lista — o diff de
    // campos (buildYardUpdatePatch) impede a perda de dado de qualquer forma.
    let full: YardItem | null = null;
    try {
      full = await getYard(context, yard.id);
    } catch {
      full = null;
    }
    setEditing(full ?? yard);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const serverTotal = missingOnly ? (missingFiscal.total || missingFiscal.items.length) : pagination.total || items.length;
  const partialWindow = missingOnly ? missingFiscal.total > missingFiscal.items.length : pagination.total > items.length;
  // B-CADASTROS-COMPLETOS (F4) — "Sem grupo" = pátio SEM grupo na janela carregada (o servidor passa `yard_group_id`
  // nulo/ausente no item da lista). Seleção múltipla → um PATCH por pátio (assignYardGroupToMany).
  const semGrupoItems = useMemo(() => items.filter((yard) => !yard.yardGroupId), [items]);

  const viewProps: PatiosViewProps = {
    items,
    missingFiscalItems: missingFiscal.items,
    missingFiscalTotal: missingFiscal.total,
    missingFiscalError: missingFiscal.error,
    onRetryMissingFiscal: () => void reloadMissingFiscal(),
    missingOnly,
    onToggleMissingOnly: () => {
      clearComplete();
      setMissingOnly((value) => !value);
    },
    completing: complete.items === null ? null : { items: complete.items, onClear: clearComplete },
    serverTotal,
    partialWindow,
    loading,
    error: stale ? null : error,
    stale,
    lastUpdatedAt,
    onRetry: () => void refresh(),
    summary,
    summaryDenied,
    canCreate,
    canUpdate,
    onCreate: openCreate,
    onEdit: openEdit,
    apiContext: context,
  };

  if (denied) return <><PageHeader kicker="PÁTIOS" title="Pátios" /><StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o catálogo de pátios." /></>;

  return (
    <>
      <div style={{ display: "flex", gap: "var(--space-8)", marginBottom: "var(--space-12)", alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          className="pat-btn"
          aria-pressed={completingOn}
          disabled={complete.busy}
          onClick={() => {
            if (completingOn) return clearComplete();
            setMissingOnly(false);
            void loadMissingComplete();
          }}
        >
          {complete.busy && !completingOn ? "Buscando…" : `Falta completar${complete.items ? ` (${complete.items.length})` : ""}`}
        </button>
        {complete.error ? (
          <span role="alert" className="form-error">
            Não foi possível buscar os cadastros incompletos. Clique de novo para tentar.
          </span>
        ) : null}
        {reachesAll && (canCreate || canUpdate) ? (
          <>
            {canCreate || canUpdate ? (
              <button type="button" className="pat-btn" onClick={() => setGroupsOpen(true)}>
                Grupos
              </button>
            ) : null}
            {canUpdate ? (
              <button
                type="button"
                className="pat-btn"
                aria-pressed={semGrupoOpen}
                onClick={() => setSemGrupoOpen(true)}
                disabled={semGrupoItems.length === 0}
              >
                Sem grupo{` (${semGrupoItems.length})`}
              </button>
            ) : null}
          </>
        ) : null}
      </div>

      <PatiosViewB {...viewProps} />

      {modalOpen ? (
        <YardFormModal
          key={editing?.id ?? "new"}
          yard={editing}
          context={context}
          groups={groups}
          groupsLoading={groupsLoading}
          groupsError={groupsError}
          onClose={closeModal}
          onSaved={() => {
            closeModal();
            void refresh();
            void reloadMissingFiscal();
            if (completingOn) void loadMissingComplete();
          }}
        />
      ) : null}

      {reachesAll && (canCreate || canUpdate) && groupsOpen ? (
        <YardGroupModal
          context={context}
          groups={groups}
          onClose={() => setGroupsOpen(false)}
          onChanged={() => {
            void refreshGroups();
            void refresh();
          }}
        />
      ) : null}

      {reachesAll && canUpdate && semGrupoOpen ? (
        <PatiosSemGrupoWindow
          context={context}
          yards={semGrupoItems}
          groups={groups}
          onClose={() => setSemGrupoOpen(false)}
          onChanged={() => {
            void refresh();
            void reloadMissingFiscal();
          }}
        />
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F4) — janela "Sem grupo": seleção múltipla dos pátios sem grupo e UM PATCH por
// pátio com o grupo escolhido. Falha individual vira frase em PT-BR ao lado do pátio e a seleção NÃO se
// perde: quem avançou sai da lista, quem falhou continua marcado para tentar de novo.
// ------------------------------------------------------------------------------------------------
function PatiosSemGrupoWindow({
  context,
  yards,
  groups,
  onClose,
  onChanged,
}: {
  readonly context: YardsApiContext;
  readonly yards: readonly YardItem[];
  readonly groups: readonly YardGroup[];
  readonly onClose: () => void;
  readonly onChanged: () => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [targetGroup, setTargetGroup] = useState("");
  const [saving, setSaving] = useState(false);
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState<string | null>(null);

  const activeGroups = useMemo(() => groups.filter((group) => group.active), [groups]);

  function toggle(yardId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(yardId)) next.delete(yardId);
      else next.add(yardId);
      return next;
    });
  }

  async function aplicar() {
    const ids = yards.filter((yard) => selected.has(yard.id)).map((yard) => yard.id);
    if (!targetGroup || ids.length === 0 || saving) return;
    setSaving(true);
    setError(null);
    setFailures({});
    try {
      const result = await assignYardGroupToMany(context, ids, targetGroup);
      // Seleção não se perde: só os que avançaram saem da seleção; os que falharam continuam marcados.
      const failed = new Set(result.failures.map((failure) => failure.yardId));
      setSelected((current) => {
        const next = new Set<string>();
        for (const yardId of current) if (failed.has(yardId)) next.add(yardId);
        return next;
      });
      setFailures(Object.fromEntries(result.failures.map((failure) => [failure.yardId, failure.message])));
      if (result.failures.length === 0) setTargetGroup("");
      else setError("Alguns pátios não puderam ser movidos; os que falharam continuam marcados.");
      onChanged();
    } catch {
      setError("Não foi possível mover os pátios de grupo.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="Pátios sem grupo" open onClose={onClose} size="md">
      {error ? (
        <Alert title="Atenção" tone="warning">
          {error}
        </Alert>
      ) : null}

      {yards.length === 0 ? (
        <p style={{ color: "var(--text-secondary)" }}>Nenhum pátio sem grupo na lista.</p>
      ) : (
        <>
          <ul className="pat-filtro-chip-bar" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "var(--space-8)", marginBottom: "var(--space-12)" }}>
            {yards.map((yard) => (
              <li key={yard.id} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <Checkbox
                  label={yard.name}
                  checked={selected.has(yard.id)}
                  disabled={saving}
                  onChange={() => toggle(yard.id)}
                />
                {failures[yard.id] ? (
                  <small className="form-error" role="alert">
                    {failures[yard.id]}
                  </small>
                ) : null}
              </li>
            ))}
          </ul>

          <div style={{ display: "flex", gap: "var(--space-8)", alignItems: "flex-end" }}>
            <div style={{ flex: 1 }}>
              <Select
                id="yard-group-assign-target"
                label="Mover selecionados para o grupo"
                value={targetGroup}
                disabled={saving}
                onChange={(event) => setTargetGroup(event.target.value)}
              >
                <option value="">Selecione…</option>
                {activeGroups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </Select>
            </div>
            <Button type="button" disabled={saving || !targetGroup || selected.size === 0} onClick={() => void aplicar()}>
              {saving ? "Aplicando…" : "Aplicar grupo"}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

export default PatiosPage;