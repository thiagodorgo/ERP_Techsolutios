import { Archive, Copy, ExternalLink, Eye, FileClock, FilePenLine, Lock, Plus, RotateCcw, Send, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { normalizeText } from "../../../components/command-palette/logic";
import { usePaletteSource } from "../../../components/command-palette/sources";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Button, Card, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { buildChecklistApiContext } from "../checklist.api-context";
import {
  addComponentToDraft,
  buildChecklistInputFromDraft,
  createEmptyChecklistDraft,
  defaultComponentForType,
  hasChecklistPendingChanges,
} from "../checklist.builder";
import { checklistStatusLabel, checklistTypeLabel, resolveChecklistComponentTypeLabel } from "../checklist.constants";
import {
  checklistEditorPath,
  checklistPublishBlockers,
  createEditorDraftFromChecklist,
  CHECKLIST_RUNS_PATH,
  reactivateLockReason,
  resolveWriteError,
} from "../checklist-editor.model";
import { applicabilityErrorMessage, APPLICABILITY_ROLE_LABELS } from "../components/ApplicabilitySection";
import {
  createTenantChecklist,
  getTenantChecklist,
  listApplicabilityRules,
  listTenantChecklistComponents,
  listTenantChecklists,
  publishTenantChecklist,
  updateTenantChecklist,
} from "../checklist.service";
import { resolveChecklistComponentTile } from "../checklist-tiles";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { readAllPages } from "../../../services/api/read-all-pages";
import { CHECKLIST_PREVIEW_HANDOFF_KEY, CHECKLIST_TOAST_HANDOFF_KEY } from "./ChecklistEditorPage";
import { isChecklistRefusal } from "./ChecklistRunsPage";
import { ChecklistToast, useChecklistToast } from "../components/ChecklistToast";
import type {
  ApplicabilityRule,
  CreateTenantChecklistInput,
  TenantChecklist,
  TenantChecklistBuilderDraft,
  TenantChecklistComponentCatalogItem,
  TenantChecklistStatus,
  TenantChecklistType,
} from "../types";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";

// CHECKLIST P1 PR-02a — a LISTA de "Modelos de Checklist" recriada sobre o protótipo do dono
// (Modelos de Checklist.dc.html, bloco scList): header com kicker ADMINISTRAÇÃO, busca 230px,
// filtro de situação, 4 KPI mini-cards contados do payload REAL (D-007), tabela nova com tile do
// primeiro componente, pills de situação e ações-ícone com toast.
//
// CHECKLIST P1 PR-02b — a ponte do builder antigo abaixo da lista MORREU: abrir um modelo (clique
// na linha, ação "Editar/Ver modelo" e "Novo modelo" instantâneo) navega para a sub-rota do EDITOR
// (`/administrator/checklists/:checklistId`), sob o mesmo gate `tenant_checklists:read`.

type ChecklistFilter = TenantChecklistStatus | "all" | "pending_changes";

/**
 * B-SAN3-22 (E3-07/E3b-09, CE-29 da lista) — Inativar/Reativar a partir da LISTA. A listagem não traz `activeRuns`,
 * então o gesto vai direto (sem leitura prévia), com o `updatedAt` da linha; o servidor decide:
 *  · 409 `template_has_active_runs` (Reativar com vistoria em andamento) → relê o detalhe e avisa com N;
 *  · 409 `template_changed_since_read` → relê, atualiza a linha e pede para tentar de novo;
 *  · releitura que falha → aviso de "não confirmado".
 * Pura nas dependências (o smoke a exercita com respostas fabricadas).
 */
export async function toggleChecklistStatusFromList(
  checklist: TenantChecklist,
  deps: {
    readonly update: (id: string, input: { status: TenantChecklistStatus; expectedUpdatedAt: string }) => Promise<TenantChecklist>;
    readonly readDetail: (id: string) => Promise<TenantChecklist>;
  },
): Promise<{ readonly row: TenantChecklist | null; readonly message: string; readonly tone: "ok" | "warn" }> {
  const nextStatus: TenantChecklistStatus = checklist.status === "inactive" ? "draft" : "inactive";
  try {
    const saved = await deps.update(checklist.id, { status: nextStatus, expectedUpdatedAt: checklist.updatedAt });
    return {
      row: saved,
      message:
        nextStatus === "inactive"
          ? "Checklist inativado — não entra em novas ordens."
          : "Checklist reativado como rascunho. Publique para enviar ao aplicativo.",
      tone: "ok",
    };
  } catch (error) {
    const outcome = await resolveWriteError(error, () => deps.readDetail(checklist.id));
    if (outcome.kind === "other") {
      return { row: null, message: error instanceof Error ? error.message : "Falha ao alterar a situação do checklist.", tone: "warn" };
    }
    if (outcome.kind === "unknown") return { row: null, message: outcome.message, tone: "warn" };
    if (outcome.kind === "conflict") {
      return {
        row: outcome.latest,
        message: "Outra pessoa alterou este checklist depois que a lista foi carregada. A linha foi atualizada — confira e tente de novo.",
        tone: "warn",
      };
    }
    return {
      row: outcome.latest,
      message: nextStatus === "draft" ? reactivateLockReason(outcome.lock) || outcome.message : outcome.message,
      tone: "warn",
    };
  }
}

/** KPIs contados do payload REAL da lista — zeros honestos, nunca fabricação (D-007). */
export function computeChecklistKpis(checklists: readonly TenantChecklist[]) {
  return {
    publicados: checklists.filter((checklist) => checklist.status === "published").length,
    rascunhos: checklists.filter((checklist) => checklist.status === "draft").length,
    alteracoesNaoPublicadas: checklists.filter((checklist) => hasChecklistPendingChanges(checklist)).length,
    inativos: checklists.filter((checklist) => checklist.status === "inactive").length,
  };
}

const KPI_CARDS = [
  { key: "rascunhos", filter: "draft", label: "Rascunhos", hint: "ainda fora do aplicativo", icon: FilePenLine, color: "var(--text-secondary)", bg: "var(--surface-panel-muted)" },
  { key: "publicados", filter: "published", label: "Publicados", hint: "em uso no aplicativo", icon: Send, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" },
  { key: "alteracoesNaoPublicadas", filter: "pending_changes", label: "Alterados", hint: "falta publicar de novo", icon: FileClock, color: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" },
  { key: "inativos", filter: "inactive", label: "Inativos", hint: "fora das novas OS", icon: Archive, color: "var(--text-muted)", bg: "var(--surface-panel-muted)" },
] as const satisfies readonly { key: keyof ReturnType<typeof computeChecklistKpis>; filter: ChecklistFilter; label: string; hint: string; icon: typeof Send; color: string; bg: string }[];

const FILTER_LABELS: Readonly<Record<string, string>> = Object.fromEntries(KPI_CARDS.map((card) => [card.filter, card.label]));

const TYPE_ORDER: readonly TenantChecklistType[] = ["towing_collection", "towing_delivery", "technical_evidence", "custom"];

const STATUS_PILL: Record<TenantChecklistStatus, { readonly bg: string; readonly fg: string }> = {
  draft: { bg: "var(--surface-panel-muted)", fg: "var(--text-secondary)" },
  published: { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  inactive: { bg: "var(--ps-superficie-2)", fg: "var(--ps-texto-mudo)" },
  archived: { bg: "var(--ps-superficie-2)", fg: "var(--text-muted)" },
};

/** "hoje" quando for hoje; senão dd/mm/aaaa (pt-BR), como no protótipo. */
export function formatChecklistUpdatedAt(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return sameDay ? "hoje" : date.toLocaleDateString("pt-BR");
}

/**
 * Esconde-fino das ações de LINHA, como função pura.
 * A junta do PR-02a mostrou que os smokes SSR não provam isto: sem efeitos, a lista nunca carrega
 * e os `doesNotMatch` passam vazios. Decidir aqui torna a regra auditável por teste de unidade —
 * lembrando que a autoridade final é sempre o backend (§2.4); a UI só deixa de oferecer.
 */
export function rowActionVisibility(input: {
  readonly canUpdate: boolean;
  readonly canCreate: boolean;
  readonly canReadRuns: boolean;
}): { readonly open: "edit" | "view"; readonly toggleStatus: boolean; readonly duplicate: boolean; readonly runs: boolean } {
  return {
    open: input.canUpdate ? "edit" : "view",
    toggleStatus: input.canUpdate,
    duplicate: input.canCreate,
    // Leitura de execuções tem gate PRÓPRIO — não herda o de escrita.
    runs: input.canReadRuns,
  };
}

/** "Onde vale" da linha aberta: etapas e pátios das regras ATIVAS do checklist — só o que o servidor devolveu. */
export function summarizeApplicability(
  rules: readonly ApplicabilityRule[],
  checklistId: string,
  yardNames: ReadonlyMap<string, string>,
): { readonly stages: string; readonly yards: string } | null {
  const active = rules.filter((rule) => rule.templateId === checklistId && rule.isActive);
  if (active.length === 0) return null;
  const stages = [...new Set(active.map((rule) => APPLICABILITY_ROLE_LABELS[rule.role] ?? "Vistoria"))].join(" · ");
  const yardIds = [...new Set(active.map((rule) => rule.yardId ?? null))];
  if (yardIds.includes(null)) return { stages, yards: "Todos" };
  const names = yardIds.map((id) => yardNames.get(id as string));
  return { stages, yards: names.every(Boolean) ? names.join(" · ") : `${yardIds.length} ${yardIds.length === 1 ? "pátio específico" : "pátios específicos"}` };
}

/** O que a situação significa para quem está no campo (sem inventar número). */
export function checklistFieldNote(checklist: TenantChecklist): string {
  if (checklist.status === "inactive") return "Fora das novas OS. Quem já começou a vistoria termina normalmente.";
  if (checklist.status !== "published") return "Ainda não chega ao aplicativo. Publique para a equipe usar.";
  return hasChecklistPendingChanges(checklist)
    ? `A equipe usa a versão v${checklist.version}. Sua alteração só chega ao aplicativo quando você publicar.`
    : `A equipe usa a versão v${checklist.version}.`;
}

/** Resumo da linha: rótulos PT-BR (mapa local) dos 3 primeiros tipos + " · +N" quando houver mais. */
export function summarizeChecklistComponents(
  components: readonly { readonly type: string; readonly label: string }[],
): string {
  const names = components
    .slice(0, 3)
    .map((component) => resolveChecklistComponentTypeLabel(component.type, component.label))
    .join(" · ");
  return components.length > 3 ? `${names} · +${components.length - 3}` : names;
}

export function TenantChecklistsPage({
  // Costura de teste (SSR não executa efeitos, então o smoke jamais veria o estado carregado):
  // com `initialChecklists`, o primeiro render nasce carregado com esse payload e o markup real
  // das linhas/ações fica auditável. Em produção a prop não é passada — comportamento intocado.
  initialChecklists,
  initialExpandedId,
  initialRules,
  tabs = null,
}: {
  readonly initialChecklists?: readonly TenantChecklist[];
  readonly initialExpandedId?: string;
  readonly initialRules?: readonly ApplicabilityRule[];
  /** As abas da tela Checklists, logo abaixo do cabeçalho. */
  readonly tabs?: ReactNode;
} = {}) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  // RBAC (§2.4 — a UI só molda; o backend é a autoridade): esconde-fino de TODO botão de escrita
  // dos papéis somente-leitura (o backend já responde 403; a tela não oferece o que não pode).
  const canCreate = can("tenant_checklists:create");
  const canUpdate = can("tenant_checklists:update");
  const canPublish = can("tenant_checklists:publish");
  const canWrite = canCreate || canUpdate || canPublish;
  // "Ver execuções" é LEITURA — gate próprio (junta PR-02a), não o canWrite.
  const canReadRuns = can("checklist_runs:read");
  const navigate = useNavigate();
  const location = useLocation();
  const apiContext = useMemo(() => buildChecklistApiContext(activeContext, session?.accessToken), [activeContext, session?.accessToken]);
  const { toast, showToast } = useChecklistToast();
  const [checklists, setChecklists] = useState<TenantChecklist[]>(() => [...(initialChecklists ?? [])]);
  const [components, setComponents] = useState<TenantChecklistComponentCatalogItem[]>([]);
  // Junta PR-02a (MÉDIA): iniciar em `false` fazia o primeiro frame comitado ser o vazio-hero
  // ("Nenhum modelo ainda — crie o primeiro"), afirmando ausência de dados que existem, ~30ms
  // antes do skeleton. O protótipo nunca mostra o vazio pré-fetch (stLoading é estado próprio).
  const [loading, setLoading] = useState(initialChecklists === undefined);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ChecklistFilter>("all");
  const [typeFilter, setTypeFilter] = useState<TenantChecklistType | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(initialExpandedId ?? null);
  // Item escolhido na busca da barra lateral: a lista mostra só ele, aberto, até "Limpar filtro".
  const [focusId, setFocusId] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  // "Onde vale": regras e nomes de pátio são lidos quando a primeira linha abre; `null` = ainda não lido.
  const [rules, setRules] = useState<readonly ApplicabilityRule[] | null>(initialRules ?? null);
  const [rulesFailed, setRulesFailed] = useState(false);
  const [yardsFailed, setYardsFailed] = useState(false);
  const [yardNames, setYardNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Só a resposta do último pedido vale; uma gravação também descarta a lista pedida antes dela.
  const request = useRef(0);

  const organization = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const shownOrganization = useRef(organization);

  useEffect(() => {
    // Junta PR-02a (BAIXA): ao TROCAR de organização, zera o que está na tela antes do fetch —
    // senão a lista da organização anterior persiste visível durante a troca (§7).
    const changedOrganization = shownOrganization.current !== organization;
    if (changedOrganization) {
      shownOrganization.current = organization;
      setChecklists([]);
      setExpandedId(null);
      setLoadedAt(null);
      setRefused(false);
      setRules(null);
      setRulesFailed(false);
      setYardNames(new Map());
      setYardsFailed(false);
    }
    // Só a mesma organização recarrega por trás da lista; outra mostra o esqueleto, nunca o "nenhum modelo".
    void loadChecklists(!changedOrganization && checklists.length > 0 && !loading);
    return () => {
      request.current += 1;
    };
  }, [apiContext]);
  useAutoRefresh((background) => loadChecklists(background), { enabled: Boolean(apiContext) && !refused && !saving });

  useEffect(() => {
    // PR-02b: "Salvar e sair" no editor confirma a gravação AQUI — o toast não sobrevive à troca
    // de rota, então a mensagem viaja no state e é consumida uma única vez.
    const handoff = (location.state as Record<string, unknown> | null)?.[CHECKLIST_TOAST_HANDOFF_KEY];
    if (typeof handoff !== "string" || handoff.length === 0) return;

    showToast(handoff, "ok");
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.key]);

  const kpis = useMemo(() => computeChecklistKpis(checklists), [checklists]);
  const wantsRules = expandedId !== null;
  useEffect(() => {
    if (!wantsRules || !apiContext || initialRules !== undefined) return;
    let current = true;
    setRulesFailed(false);
    listApplicabilityRules(apiContext).then(
      (next) => {
        if (current) setRules(next);
      },
      () => {
        if (current) setRulesFailed(true);
      },
    );
    if (can("yard:read")) {
      setYardsFailed(false);
      readAllPages((page) => listYardsFromApi(apiContext, page)).then(
        (data) => {
          if (current) setYardsFailed(data.source === "fallback");
          if (current && data.source !== "fallback") setYardNames(new Map(data.items.map((yard) => [yard.id, yard.name])));
        },
        () => undefined,
      );
    }
    return () => {
      current = false;
    };
  }, [wantsRules, apiContext]);

  const filteredChecklists = useMemo(
    () =>
      checklists.filter((checklist) => {
        const matchesStatus =
          statusFilter === "all" ||
          (statusFilter === "pending_changes" ? hasChecklistPendingChanges(checklist) : checklist.status === statusFilter);
        return matchesStatus && (!typeFilter || checklist.type === typeFilter) && (!focusId || checklist.id === focusId);
      }),
    [checklists, statusFilter, typeFilter, focusId],
  );

  const paletteSource = useCallback(
    (query: string) =>
      checklists
        .filter((checklist) => normalizeText(checklist.name).includes(normalizeText(query)))
        .map((checklist) => ({
          id: checklist.id,
          label: checklist.name,
          open: () => {
            setStatusFilter("all");
            setTypeFilter(null);
            setFocusId(checklist.id);
            setExpandedId(checklist.id);
          },
        })),
    [checklists],
  );
  usePaletteSource(refused ? null : paletteSource);

  async function loadChecklists(background = false) {
    if (!apiContext) {
      setLoading(false);
      setLoadError("Selecione uma organização ativa para carregar os checklists.");
      return;
    }

    const mine = ++request.current;
    if (!background) {
      setLoading(true);
      setLoadError(null);
    }

    try {
      const [nextChecklists, nextComponents] = await Promise.all([
        listTenantChecklists(apiContext),
        listTenantChecklistComponents(apiContext),
      ]);
      if (request.current !== mine) return;
      setChecklists(nextChecklists);
      setComponents(nextComponents);
      setLoadedAt(new Date().toISOString());
      setLoadError(null);
      setRefused(false);
    } catch (error) {
      if (request.current !== mine) return;
      // Recusa do servidor: nada do que estava na tela fica. Queda de rede ou erro 5xx: sem dados → card de
      // erro; com dados → faixa de dados desatualizados, sem esconder o que já veio.
      if (isChecklistRefusal(error)) {
        setChecklists([]);
        setExpandedId(null);
        setStatusFilter("all");
        setTypeFilter(null);
        setLoadError(null);
        setRefused(true);
      } else {
        setLoadError("A conexão com o servidor falhou. Verifique sua internet e tente novamente — nenhum checklist foi alterado.");
      }
    } finally {
      if (request.current === mine) setLoading(false);
    }
  }

  /** PR-02b: abrir um modelo é NAVEGAR para o editor (rota própria, deep-linkável). */
  function openChecklist(checklist: TenantChecklist, state?: Record<string, unknown>) {
    navigate(checklistEditorPath(checklist.id), state ? { state } : undefined);
  }

  // "Novo modelo" instantâneo do protótipo: cria o rascunho "Novo modelo" (Guincho — Coleta) via
  // POST existente e ABRE o editor no modelo recém-criado. O contrato do backend exige ≥1
  // componente no create, então o rascunho nasce com os componentes padrão do tipo.
  async function handleCreateModel() {
    if (!apiContext) return;

    setSaving(true);

    try {
      const draft = applyTypeDefaults({ ...createEmptyChecklistDraft("towing_collection"), name: "Novo checklist" });
      const saved = await createTenantChecklist(apiContext, buildChecklistInputFromDraft(draft));
      request.current += 1;
      setChecklists((current) => [saved, ...current]);
      openChecklist(saved);
    } catch (item) {
      showToast(item instanceof Error ? item.message : "Falha ao criar o checklist.", "warn");
    } finally {
      setSaving(false);
    }
  }

  // "Duplicar": rascunho novo "Cópia de …", com os mesmos campos, pela criação que já existe; abre no editor.
  async function handleDuplicate(checklist: TenantChecklist) {
    if (!apiContext) return;

    setSaving(true);
    try {
      const saved = await createTenantChecklist(apiContext, buildDuplicateInput(checklist, checklists));
      request.current += 1;
      setChecklists((current) => [saved, ...current]);
      openChecklist(saved);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Falha ao duplicar o checklist.", "warn");
    } finally {
      setSaving(false);
    }
  }

  // Junta PR-02a (ALTA): o protótipo não desenhou nenhuma ação de Inativar/Reativar, e sem ela a
  // tela perdia o ÚNICO caminho de tirar de circulação um modelo criado por engano pelo "Novo
  // modelo" instantâneo — lixo irremovível pela UI. A capacidade existe no backend e volta aqui
  // (o redesign não pode custar capacidade real); o lugar definitivo dela é o editor, no PR-02c.
  async function handleToggleStatus(checklist: TenantChecklist) {
    if (!apiContext) return;
    const context = apiContext;

    setSaving(true);
    try {
      const result = await toggleChecklistStatusFromList(checklist, {
        update: (id, input) => updateTenantChecklist(context, id, input),
        readDetail: (id) => getTenantChecklist(context, id),
      });
      const row = result.row;
      if (row) {
        request.current += 1;
        setChecklists((current) => upsertChecklist(current, row));
      }
      showToast(result.message, result.tone);
    } finally {
      setSaving(false);
    }
  }

  // Publicar pela linha aberta: os mesmos impedimentos do editor, o `updatedAt` da linha como trava de versão e o
  // servidor como autoridade. Conflito ou recusa relê a linha; o que precisa de ajuste se resolve no editor.
  async function handlePublish(checklist: TenantChecklist) {
    if (!apiContext) return;
    const context = apiContext;
    const blockers = checklistPublishBlockers(createEditorDraftFromChecklist(checklist));
    if (blockers.length > 0) {
      showToast(blockers[0], "warn");
      return;
    }

    setSaving(true);
    try {
      const published = await publishTenantChecklist(context, checklist.id, checklist.updatedAt);
      request.current += 1;
      setChecklists((current) => upsertChecklist(current, published));
      showToast("Checklist publicado — já está disponível no aplicativo para as próximas ordens.", "ok");
    } catch (error) {
      const reason = applicabilityErrorMessage(error);
      if (reason) {
        showToast(reason, "warn");
        return;
      }
      const outcome = await resolveWriteError(error, () => getTenantChecklist(context, checklist.id));
      if (outcome.kind === "other") {
        showToast(error instanceof Error ? error.message : "Falha ao publicar o checklist.", "warn");
      } else if (outcome.kind === "unknown") {
        showToast(outcome.message, "warn");
      } else {
        request.current += 1;
        setChecklists((current) => upsertChecklist(current, outcome.latest));
        showToast(
          outcome.kind === "conflict"
            ? "Outra pessoa alterou este checklist depois que a lista foi carregada. A linha foi atualizada — confira e tente de novo."
            : outcome.message,
          "warn",
        );
      }
    } finally {
      setSaving(false);
    }
  }

  function applyTypeDefaults(draft: TenantChecklistBuilderDraft): TenantChecklistBuilderDraft {
    if (draft.components.length > 0) {
      return draft;
    }

    const defaultsByType = {
      towing_collection: ["vehicle_selector", "photo_upload"],
      towing_delivery: ["comparison", "acknowledgement"],
      technical_evidence: ["before_after"],
      custom: [],
    } as const;

    return defaultsByType[draft.type].reduce<TenantChecklistBuilderDraft>((currentDraft, componentType) => {
      const component = defaultComponentForType(componentType, components);
      return component ? addComponentToDraft(currentDraft, component) : currentDraft;
    }, draft);
  }

  const columns: DenseColumn<TenantChecklist>[] = [
    {
      key: "name",
      header: "Checklist",
      sortable: true,
      sortValue: (checklist) => checklist.name,
      render: (checklist) => <strong>{checklist.name}</strong>,
    },
    { key: "type", header: "Tipo", sortable: true, width: 160, sortValue: (checklist) => checklistTypeLabel[checklist.type], render: (checklist) => checklistTypeLabel[checklist.type] },
    { key: "components", header: "Campos", sortable: true, align: "right", tabular: true, width: 80, sortValue: (checklist) => checklist.components.length, render: (checklist) => checklist.components.length },
    { key: "version", header: "Versão", sortable: true, align: "right", tabular: true, width: 80, sortValue: (checklist) => (checklist.publishedAt ? checklist.version : 0), render: (checklist) => (checklist.publishedAt ? `v${checklist.version}` : "—") },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: 190,
      sortValue: (checklist) => checklistStatusLabel[checklist.status],
      render: (checklist) => (
        <span className="ckl-pills">
          <StatusPill sm label={checklistStatusLabel[checklist.status]} {...STATUS_PILL[checklist.status]} />
          {hasChecklistPendingChanges(checklist) ? <StatusPill sm label="Alterado" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" /> : null}
        </span>
      ),
    },
    { key: "updated", header: "Atualizado", sortable: true, tabular: true, width: 100, sortValue: (checklist) => Date.parse(checklist.updatedAt) || 0, render: (checklist) => formatChecklistUpdatedAt(checklist.updatedAt) },
  ];
  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 1100px)");
  const dense = useDenseList<TenantChecklist>({ items: filteredChecklists, columns, filter: keepAll });

  const hasData = checklists.length > 0;
  const showSkeleton = loading && !hasData;
  const showErrorCard = !loading && loadError !== null && !hasData;
  const countByType = (type: TenantChecklistType) => checklists.filter((checklist) => checklist.type === type).length;
  const toggleStatusFilter = (filter: ChecklistFilter) => {
    setFocusId(null);
    setStatusFilter((current) => (current === filter ? "all" : filter));
    setExpandedId(null);
  };
  const toggleType = (type: TenantChecklistType) => {
    setFocusId(null);
    setTypeFilter((current) => (current === type ? null : type));
    setExpandedId(null);
  };
  const filterLabel =
    [
      statusFilter === "all" ? null : FILTER_LABELS[statusFilter],
      typeFilter ? checklistTypeLabel[typeFilter] : null,
      focusId ? (checklists.find((checklist) => checklist.id === focusId)?.name ?? null) : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;

  const header = (
    <>
      <PageHeader
        kicker="Operação"
        title="Checklists"
        subtitle="Monte os checklists que a equipe preenche no aplicativo."
        actions={
          !refused && canCreate ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={() => void handleCreateModel()} disabled={saving || !apiContext}>
              <Plus size={15} aria-hidden="true" />
              Novo
            </button>
          ) : undefined
        }
      />
      {tabs}
    </>
  );

  return (
    <div className="page-stack ckb-page">
      {header}

      {refused ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso à montagem de checklists. Peça ao administrador da organização." />
      ) : null}

      {!refused && showSkeleton ? <ChecklistListSkeleton /> : null}

      {!refused && showErrorCard ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar os checklists"
          detail={loadError}
          actions={<StatePanelAction label="Tentar de novo" onClick={() => void loadChecklists()} />}
        />
      ) : null}

      {!refused && !showSkeleton && !showErrorCard ? (
        <>
          {loadError && hasData ? <StaleDataBanner lastUpdatedAt={loadedAt} onRetry={() => void loadChecklists()} /> : null}

          {!canWrite ? (
            <div className="ckb-readonly-banner">
              <div className="ckb-readonly-tile" aria-hidden="true">
                <Lock size={16} />
              </div>
              <div>
                <div className="ckb-readonly-title">Você está no modo somente leitura</div>
                <div className="ckb-readonly-sub">Seu perfil permite consultar os checklists, mas não criar, editar ou publicar.</div>
              </div>
            </div>
          ) : null}

          {hasData ? (
            <>
              <div className="pat-kpi-row pat-kpi-row--4">
                {KPI_CARDS.map((card) => (
                  <KpiStatCard
                    key={card.key}
                    icon={card.icon}
                    iconBg={card.bg}
                    iconColor={card.color}
                    value={kpis[card.key].toLocaleString("pt-BR")}
                    label={card.label}
                    hint={card.hint}
                    pressed={statusFilter === card.filter}
                    border={statusFilter === card.filter ? "var(--color-status-info)" : undefined}
                    onClick={() => toggleStatusFilter(card.filter)}
                  />
                ))}
              </div>

              <Card title="Por tipo">
                <ProportionBars
                  ariaLabel="Checklists por tipo"
                  pressedKey={typeFilter ? checklistTypeLabel[typeFilter] : null}
                  onSelect={(key) => toggleType(TYPE_ORDER.find((type) => checklistTypeLabel[type] === key)!)}
                  items={TYPE_ORDER.filter((type) => countByType(type) > 0).map((type) => ({
                    key: checklistTypeLabel[type],
                    label: checklistTypeLabel[type],
                    value: countByType(type),
                    displayValue: countByType(type).toLocaleString("pt-BR"),
                    color: "var(--color-status-info)",
                  }))}
                />
              </Card>

              <FilterChip
                label={filterLabel}
                onClear={() => {
                  setStatusFilter("all");
                  setTypeFilter(null);
                  setFocusId(null);
                  setExpandedId(null);
                }}
              />

              <Card title="Meus checklists">
                {filteredChecklists.length === 0 ? (
                  <StatePanel tone="empty" embedded title="Nenhum checklist encontrado" detail="Limpe o filtro para ver todos." />
                ) : (
                  <>
                    <DenseTable
                      rows={dense.visibleItems}
                      keyForRow={(checklist) => checklist.id}
                      columns={tight ? columns.filter((column) => !["type", "components", "version", "updated"].includes(column.key)) : columns}
                      sort={dense.sort}
                      onSort={dense.toggleSort}
                      cellTitle={(checklist, key) => (key === "name" ? checklist.name : undefined)}
                      onRowClick={(checklist) => setExpandedId((current) => (current === checklist.id ? null : checklist.id))}
                      expandedKey={expandedId}
                      renderDetail={renderChecklistDetail}
                    />
                    <DenseListPagination
                      page={dense.page}
                      pageSize={dense.pageSize}
                      pageSizeOptions={dense.pageSizeOptions}
                      total={dense.total}
                      totalPages={dense.totalPages}
                      pageStart={dense.pageStart}
                      pageEnd={dense.pageEnd}
                      onPageChange={dense.setPage}
                      onPageSizeChange={dense.setPageSize}
                    />
                  </>
                )}
              </Card>
            </>
          ) : (
            <StatePanel
              tone="empty"
              title="Nenhum checklist ainda — crie o primeiro"
              detail="Um checklist define o que o guincheiro precisa fotografar, marcar e assinar em campo. Comece por uma vistoria de coleta: leva menos de 5 minutos."
              actions={
                canCreate ? <StatePanelAction label="Criar primeiro checklist" onClick={() => void handleCreateModel()} /> : undefined
              }
            />
          )}
        </>
      ) : null}

      <ChecklistToast toast={toast} />
    </div>
  );

  function renderChecklistDetail(checklist: TenantChecklist) {
    const rowActions = rowActionVisibility({ canUpdate, canCreate, canReadRuns });
    const where = rules ? summarizeApplicability(rules, checklist.id, yardNames) : null;
    const canPublishRow = canPublish && checklist.status !== "inactive" && (checklist.status !== "published" || hasChecklistPendingChanges(checklist));
    const filled = orderedComponents(checklist);
    return (
      <div className="pat-ab-detail-content">
        <div className="pat-ab-detail-grid ckl-detail-grid">
          <div className="pat-ab-detail-col">
            <h3 className="ckl-detail-title">O que se preenche</h3>
            {filled.length === 0 ? <span>Nenhum campo ainda.</span> : null}
            <ul className="ckl-detail-list">
              {filled.slice(0, 6).map((component) => (
                <li key={component.componentKey}>{component.label}</li>
              ))}
            </ul>
            {filled.length > 6 ? <span className="ckl-detail-more">{`e mais ${filled.length - 6}`}</span> : null}
          </div>
          <div className="pat-ab-detail-col">
            <h3 className="ckl-detail-title">Onde vale</h3>
            <DetailProp label="Tipo">{checklistTypeLabel[checklist.type]}</DetailProp>
            {where ? (
              <>
                <DetailProp label="Etapas">{where.stages}</DetailProp>
                <DetailProp label="Pátios">{where.yards}{yardsFailed && where.yards !== "Todos" ? ". Não foi possível ler os nomes agora." : ""}</DetailProp>
              </>
            ) : (
              <span>
                {rules ? "Nenhuma regra ainda." : rulesFailed ? "Não foi possível ler agora." : "Carregando…"}
              </span>
            )}
          </div>
          <div className="pat-ab-detail-col">
            <h3 className="ckl-detail-title">No campo</h3>
            <p className="ckl-detail-note">{checklistFieldNote(checklist)}</p>
            {tight ? (
              <>
                <DetailProp label="Campos">{checklist.components.length}</DetailProp>
                <DetailProp label="Versão">{checklist.publishedAt ? `v${checklist.version}` : "—"}</DetailProp>
                <DetailProp label="Atualizado">{formatChecklistUpdatedAt(checklist.updatedAt)}</DetailProp>
              </>
            ) : null}
          </div>
        </div>
        <div className="pat-ab-detail-actions">
          {canPublishRow ? (
            <Button type="button" size="sm" disabled={saving} onClick={() => void handlePublish(checklist)}>
              <Send size={14} aria-hidden /> Publicar
            </Button>
          ) : null}
          {rowActions.open === "edit" ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => openChecklist(checklist)}>
              <Settings size={14} aria-hidden /> Editar
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="secondary" onClick={() => openChecklist(checklist, { [CHECKLIST_PREVIEW_HANDOFF_KEY]: true })}>
            <Eye size={14} aria-hidden /> Ver
          </Button>
          {rowActions.duplicate ? (
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => void handleDuplicate(checklist)}>
              <Copy size={14} aria-hidden /> Duplicar
            </Button>
          ) : null}
          {rowActions.toggleStatus ? (
            <Button type="button" size="sm" variant="ghost" className="ckl-danger" disabled={saving} onClick={() => void handleToggleStatus(checklist)}>
              {checklist.status === "inactive" ? <RotateCcw size={14} aria-hidden /> : <Archive size={14} aria-hidden />}{" "}
              {checklist.status === "inactive" ? "Reativar" : "Inativar"}
            </Button>
          ) : null}
          {/* Junta PR-02a (BAIXA): "Ver vistorias" é ação de LEITURA — gate próprio. */}
          {rowActions.runs ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => navigate(CHECKLIST_RUNS_PATH)}>
              <ExternalLink size={14} aria-hidden /> Ver vistorias
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
}

/** O corpo da cópia. O servidor recusa nome repetido entre os ativos, então a cópia seguinte é "Cópia 2 de …". */
export function buildDuplicateInput(checklist: TenantChecklist, existing: readonly TenantChecklist[]): CreateTenantChecklistInput {
  const taken = new Set(existing.filter((item) => item.status !== "inactive" && item.status !== "archived").map((item) => item.name));
  let name = `Cópia de ${checklist.name}`;
  for (let copy = 2; taken.has(name); copy += 1) name = `Cópia ${copy} de ${checklist.name}`;
  return {
    name,
    description: checklist.description ?? undefined,
    type: checklist.type,
    schema: checklist.schema,
    components: orderedComponents(checklist).map(({ componentKey, type, label, required, orderIndex, config, validationRules, visibilityRules }) => ({
      componentKey,
      type,
      label,
      required,
      orderIndex,
      config,
      validationRules,
      visibilityRules,
    })),
  };
}

function orderedComponents(checklist: TenantChecklist) {
  return [...checklist.components].sort((a, b) => a.orderIndex - b.orderIndex);
}

// Busca, situação e tipo já foram aplicados acima; a lista densa só ordena e pagina.
function keepAll(items: readonly TenantChecklist[]): TenantChecklist[] {
  return [...items];
}

function ChecklistListSkeleton() {
  return (
    <div className="ckb-skl-card" aria-busy="true">
      <Skeleton lines={5} />
    </div>
  );
}

function upsertChecklist(current: TenantChecklist[], checklist: TenantChecklist): TenantChecklist[] {
  const exists = current.some((item) => item.id === checklist.id);
  if (!exists) return [checklist, ...current];
  return current.map((item) => (item.id === checklist.id ? checklist : item));
}
