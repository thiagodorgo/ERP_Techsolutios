import { useCallback, useEffect, useMemo, useState } from "react";

import { DENSE_LIST_FETCH_LIMIT } from "../../../../components/dense-list";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useScreenAppearance } from "../../../appearance";
import { usePatiosDashboardSummary } from "../../dashboard/usePatiosDashboardSummary";
import { PatiosViewA } from "../components/aparencias/PatiosViewA";
import { PatiosViewB } from "../components/aparencias/PatiosViewB";
import { PatiosViewC } from "../components/aparencias/PatiosViewC";
import type { PatiosViewProps } from "../components/aparencias/patiosAparencias.shared";
import { YardFormModal } from "../components/YardFormModal";
import type { YardItem, YardsFilters } from "../yards.types";
import { useYards } from "../useYards";
import { getYard, listYardsFromApi } from "../yards.service";

// Funções puras da tela (TELAS PR-D), agora no módulo compartilhado das aparências; seguem exportadas daqui.
export { computeYardKpis, occupancyTone, shouldShowInvite } from "../components/aparencias/patiosAparencias.shared";

// TELAS PADRONIZADAS PR-D — Pátios no padrão do protótipo do dono (sc_patios).
// Fontes REAIS: /api/v1/yards (useYards) para o cadastro + /patios/dashboard/summary (usePatiosDashboardSummary,
// sob impound:read) para a OCUPAÇÃO por pátio, veículos em custódia e fila de liberações — é UMA requisição e o
// app já a consome no Painel (achado da junta do PR-D: a degradação "não há ocupação na lista" era FALSA).
// Sem impound:read (ou com o resumo indisponível) a coluna degrada honestamente para CAPACIDADE PREVISTA.
//
// B-APARENCIA-USUARIO — a tela sai com as 3 aparências aprovadas (D-TELAS-SAEM-COM-TRES; referência
// `screen-refs/patios-3opcoes.reference.html`): A · Padrão, B · Analítica (o padrão de Pátios, D-APARENCIA-RESPOSTAS
// (b)) e C · Mesa de pátio. Cada usuário escolhe a sua no menu do usuário (`useScreenAppearance("patios")`).
// Esta página é o CONTÊINER: chama UMA vez o cadastro, o resumo e a auto-atualização e passa os mesmos dados à
// aparência escolhida — trocar de aparência não repete requisição.
const STABLE_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
// B-LEG-M01-10 (A3/N2) — filtro "Sem dado fiscal" do SERVIDOR (GET /yards?missing_fiscal=true): pedido UMA vez na
// abertura (a contagem do bloco nunca afirma 0 sem dado), de novo depois de salvar e a cada auto-atualização.
const MISSING_FISCAL_FILTERS: YardsFilters = { ...STABLE_FILTERS, missingFiscal: true };

export function PatiosPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, refresh } = useYards(STABLE_FILTERS);
  const { summary, denied: summaryDenied } = usePatiosDashboardSummary();
  const { appearance } = useScreenAppearance("patios");

  const [editing, setEditing] = useState<YardItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [missingOnly, setMissingOnly] = useState(false);
  // B-LEG-M01-10 (A3) — contagem e itens de "Sem dado fiscal" vêm do FILTRO DO SERVIDOR (?missing_fiscal=true).
  const [missingFiscal, setMissingFiscal] = useState<{ items: YardItem[]; total: number; error: boolean }>({ items: [], total: 0, error: false });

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

  // B-LEG-M01-10 (N2/V8) — a contagem de "Sem dado fiscal" é carregada NA ABERTURA (não só no clique). Falha da
  // consulta (o serviço devolve `source: "fallback"`) é ERRO declarado: o bloco mostra "—" e a lista filtrada mostra
  // "Tentar de novo" — nunca 0 e "Nenhum pátio encontrado" como se fosse fato.
  const reloadMissingFiscal = useCallback(async () => {
    try {
      const data = await listYardsFromApi(context, MISSING_FISCAL_FILTERS);
      if (data.source === "fallback") setMissingFiscal({ items: [], total: 0, error: true });
      else setMissingFiscal({ items: data.items, total: data.pagination.total, error: false });
    } catch {
      setMissingFiscal({ items: [], total: 0, error: true });
    }
  }, [context]);

  useEffect(() => {
    void reloadMissingFiscal();
  }, [reloadMissingFiscal]);

  // A contagem fiscal entra na auto-atualização junto com o cadastro.
  const refreshAll = useCallback(
    async (background?: boolean) => {
      await Promise.all([refresh(background), reloadMissingFiscal()]);
    },
    [refresh, reloadMissingFiscal],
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

  const viewProps: PatiosViewProps = {
    items,
    missingFiscalItems: missingFiscal.items,
    missingFiscalTotal: missingFiscal.total,
    missingFiscalError: missingFiscal.error,
    onRetryMissingFiscal: () => void reloadMissingFiscal(),
    missingOnly,
    onToggleMissingOnly: () => setMissingOnly((value) => !value),
    serverTotal,
    partialWindow,
    loading,
    error,
    onRetry: () => void refresh(),
    summary,
    summaryDenied,
    canCreate,
    canUpdate,
    onCreate: openCreate,
    onEdit: openEdit,
    apiContext: context,
  };

  return (
    <>
      {appearance === "A" ? <PatiosViewA {...viewProps} /> : appearance === "C" ? <PatiosViewC {...viewProps} /> : <PatiosViewB {...viewProps} />}

      {modalOpen ? (
        <YardFormModal
          key={editing?.id ?? "new"}
          yard={editing}
          context={context}
          onClose={closeModal}
          onSaved={() => {
            closeModal();
            void refresh();
            void reloadMissingFiscal();
          }}
        />
      ) : null}
    </>
  );
}

export default PatiosPage;