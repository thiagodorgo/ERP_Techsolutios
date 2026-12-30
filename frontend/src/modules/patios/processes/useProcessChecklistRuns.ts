import { useCallback, useEffect, useMemo, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { ChecklistRunContractError, InspectionVersionContractError } from "./processes.adapter";
import { listInspectionVersions, listProcessChecklistRuns } from "./processes.service";
import type { ChecklistRunSummaryItem, InspectionVersionsData } from "./processes.types";

// Ω-VID PR-08 — hook da aba "Checklist do Guincho" do dossiê. Carrega GET /impound-processes/:id/checklist-runs
// (guarda DUPLA no backend: impound:read + checklist_runs:read). O guincheiro preenche no mobile; o dossiê só LÊ.
// Auto-atualiza em segundo plano (o guincheiro pode concluir/adicionar avaria enquanto o operador olha o dossiê).
// `denied` cobre tanto a falta local de checklist_runs:read quanto o 403 do backend (autoridade final).
export function useProcessChecklistRuns(processId: string | undefined, enabled = true) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const canRead = can("checklist_runs:read");

  const [runs, setRuns] = useState<ChecklistRunSummaryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const readingKey = `${activeContext?.tenantId ?? ""}/${activeContext?.branchId ?? ""}/${processId ?? ""}`;
  const [readFor, setReadFor] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  // B-LEG-M02-10 fatia 10d — hora da última leitura boa: com erro em segundo plano e lista na tela, a faixa de dados
  // desatualizados diz desde quando (§7) e as ações de correção ficam travadas até atualizar.
  const [loadedAt, setLoadedAt] = useState<string | null>(null);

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

  const active = Boolean(enabled && processId && activeContext && canRead);

  const reload = useCallback(
    async (background = false) => {
      if (!active || !processId) return;
      if (!background) setLoading(true);
      setError(null);
      try {
        const next = await listProcessChecklistRuns(context, processId);
        setRuns(next);
        setNotFound(false);
        setReadFor(readingKey);
        setDenied(false);
        setLoadedAt(new Date().toISOString());
      } catch (err) {
        if (err instanceof ApiError && (err.status === 403 || err.status === 401)) {
          setDenied(true);
        } else if (err instanceof ApiError && err.status === 404) {
          // processo inexistente/desatualizado → lista vazia honesta (o painel mostra o EmptyState de vínculo)
          setRuns([]);
          setNotFound(true);
          setReadFor(readingKey);
        } else if (err instanceof ChecklistRunContractError) {
          // B-SAN3-11 ciclo 3 (C2c2-F2) — resposta RECUSADA pelo contrato não é dado confiável: as linhas anteriores não podem
          // continuar aparentando ser atuais. Limpa e mostra o erro destrutivo. Só aqui: a falha operacional (5xx/rede, ramo
          // abaixo) preserva a última lista válida com o aviso de 2º plano — o discriminador é a classe, nunca a mensagem.
          setRuns([]);
          setError("Não foi possível carregar os checklists do guincho.");
        } else {
          setError("Não foi possível carregar os checklists do guincho.");
        }
      } finally {
        setLoading(false);
        setLoaded(true);
      }
    },
    [active, processId, context, readingKey],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  useAutoRefresh(reload, { enabled: active });

  return {
    runs, loading, error, denied: denied || !canRead, loaded, loadedAt, reload,
    read: readFor === readingKey && !loading && !error,
    notFound: readFor === readingKey && notFound,
  };
}

// B-LEG-M02-10 fatia 10d — versões da vistoria de recepção (GET /impound-processes/:id/inspection/versions, `impound:read`,
// a mesma guarda do dossiê). Molde: o hook acima. `denied` cobre o 403/401 do backend (autoridade final); resposta
// recusada pelo contrato limpa o que havia (dado não confiável não fica aparentando ser atual); falha operacional preserva
// a última leitura boa com a faixa de desatualizado. Sem auto-atualização: a versão só muda por correção, e a correção
// feita aqui recarrega na hora.
export function useInspectionVersions(processId: string | undefined, enabled = true) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();

  const [data, setData] = useState<InspectionVersionsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);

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

  const active = Boolean(enabled && processId && activeContext);

  const reload = useCallback(async () => {
    if (!active || !processId) return;
    setLoading(true);
    setError(null);
    try {
      const next = await listInspectionVersions(context, processId);
      setData(next);
      setDenied(false);
      setLoadedAt(new Date().toISOString());
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 401)) {
        setDenied(true);
      } else if (err instanceof InspectionVersionContractError) {
        setData(null);
        setError("Não foi possível carregar as versões da vistoria.");
      } else {
        setError("Não foi possível carregar as versões da vistoria.");
      }
    } finally {
      setLoading(false);
    }
  }, [active, processId, context]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, loading, error, denied, loadedAt, reload };
}
