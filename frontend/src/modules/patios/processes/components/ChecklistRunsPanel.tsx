import { CheckCircle2, ClipboardList, Clock, History, RefreshCw, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";

import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { KpiStatCard } from "../../../../components/patterns/KpiStatCard";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import { Alert, Button, Card, Chip, EmptyState, Modal, Select, Skeleton } from "../../../../components/ui";
import { formatDateTime, getChecklistRunStatusLabel, getChecklistRunStatusTone } from "../processes.adapter";
import type { ChecklistRunSummaryItem, InspectionVersionItem } from "../processes.types";
import { WebCollectionSeal } from "../../../checklists/components/WebCollectionSeal";
import {
  ActionCard,
  changedLaudoFields,
  correctionReasonError,
  CorrectionReasonField,
  INSPECTION_LAUDO_FIELDS,
  InspectionLaudoGrid,
  inspectionVersionAct,
  laudoText,
  previousInspectionVersion,
  visibleInspectionVersions,
  type CorrectionSubmitResult,
} from "./InspectionSection";

// Ω-VID PR-08 — aba "Checklist do Guincho" do dossiê. Componente PURO (presentational): recebe os runs já adaptados
// + estados. O guincheiro PREENCHE no mobile; aqui é SÓ LEITURA (D-decisão do dono: "na web só visualização").
// Consome o AUTO-link criado na criação do processo (PR-05) via GET /impound-processes/:id/checklist-runs (guarda
// DUPLA impound:read + checklist_runs:read no backend). §allowlist: NUNCA renderiza templateId/relatedEntityId cru
// (UUID) — o resumo é ESTREITO por desenho (P-IMPOUND-CHK-VISIBILITY); identifica pela versão do formulário + estado.
const legendStyle: CSSProperties = { fontSize: 11, color: "var(--tela-texto-3)" };
const primaryStyle: CSSProperties = { fontSize: 14, color: "var(--text-strong)", fontWeight: 600 };
const numCell: CSSProperties = { whiteSpace: "nowrap" };

// B-SAN3-11 (ciclo 2, D-C2-4) — os links de versão usam o idioma de link da casa (`.pat-link`: cor, peso, hover e foco
// visível) e NÃO navegam: o clique procura a linha-alvo DENTRO da própria tabela (escopo pelo `ref`, nunca o documento —
// a impressão monta uma segunda cópia do painel), centraliza-a (fora do cabeçalho fixo do modal), dá-lhe o foco e a
// realça por ~1,6 s, sem tocar a URL nem o histórico. Sem alvo, nada é prevenido e o `href` nativo vale.
const highlightStyle: CSSProperties = { outline: "2px solid var(--tela-info)", outlineOffset: -2 };
const HIGHLIGHT_MS = 1600;

type VersionRowEvent = { preventDefault(): void };
type VersionRowTarget = { scrollIntoView(options?: ScrollIntoViewOptions): void; focus(options?: FocusOptions): void };
type VersionRowScope = { querySelector(selectors: string): unknown };

function isVersionRowTarget(value: unknown): value is VersionRowTarget {
  const candidate = value as Partial<VersionRowTarget> | null | undefined;
  return typeof candidate?.scrollIntoView === "function" && typeof candidate?.focus === "function";
}

export function focusVersionRow(event: VersionRowEvent, scope: VersionRowScope | null, targetId: string): string | null {
  const target = scope?.querySelector(`[id="${targetId.replace(/["\\]/g, "\\$&")}"]`);
  if (!isVersionRowTarget(target)) return null;
  event.preventDefault();
  target.scrollIntoView({ block: "center" });
  target.focus({ preventScroll: true });
  return targetId;
}

export function ChecklistRunsPanel({
  runs,
  loading,
  error,
  denied,
  onRetry,
  idPrefix = "vistoria",
}: {
  readonly runs: readonly ChecklistRunSummaryItem[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly denied: boolean;
  readonly onRetry: () => void;
  /** Prefixo dos ids das linhas (`<prefixo>-<id>`): ids únicos no DOM quando o painel aparece duas vezes (impressão). */
  readonly idPrefix?: string;
}) {
  const hasRuns = runs.length > 0;
  const tableRef = useRef<HTMLTableElement>(null);
  const [highlightedRowId, setHighlightedRowId] = useState<string | null>(null);

  useEffect(() => {
    if (highlightedRowId === null) return;
    const timer = setTimeout(() => setHighlightedRowId(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlightedRowId]);

  const goToVersionRow = (event: ReactMouseEvent<HTMLAnchorElement>, targetId: string) => {
    const focused = focusVersionRow(event, tableRef.current, targetId);
    if (focused !== null) setHighlightedRowId(focused);
  };

  return (
    <Card title="Checklist do guincho">
      {denied ? (
        <EmptyState
          title="Sem acesso aos checklists do guincho"
          detail="Você não tem permissão para consultar os checklists preenchidos em campo neste processo de custódia."
        />
      ) : loading && !hasRuns ? (
        <Skeleton lines={4} />
      ) : error && !hasRuns ? (
        <Alert title="Não foi possível carregar os checklists" tone="warning">
          {error}{" "}
          <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
            Tentar novamente
          </Button>
        </Alert>
      ) : !hasRuns ? (
        <EmptyState
          title="Nenhum checklist do guincho vinculado"
          detail="Quando o despacho gera a ordem de serviço com um checklist, o vínculo aparece aqui automaticamente. O guincheiro preenche em campo pelo aplicativo; esta tela apenas acompanha o preenchimento."
        />
      ) : (
        <>
          {/* Ω-VID PR-08 (junta, BAIXA) — falha de auto-refresh em segundo plano NÃO apaga a tabela já carregada:
              aviso inline não-destrutivo acima dela (os runs seguem visíveis), em vez de trocar tudo por um Alert. */}
          {error ? (
            <Alert title="Atualização em segundo plano falhou" tone="warning">
              {error}{" "}
              <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
                Tentar novamente
              </Button>
            </Alert>
          ) : null}
          <p style={{ ...legendStyle, marginBottom: 10 }}>
            Preenchido em campo pelo guincheiro (aplicativo). Esta é a visão de acompanhamento — somente leitura.{" "}
            Vistoria reaberta gera uma nova versão; a anterior fica preservada e marcada como substituída.
          </p>
          <div className="ui-table-wrap">
            <table className="ui-table" ref={tableRef}>
              <thead>
                <tr>
                  <th>Checklist</th>
                  <th>Situação</th>
                  <th style={numCell}>Iniciado</th>
                  <th style={numCell}>Concluído</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => {
                  const isSuperseded = run.supersededByRunId !== null;
                  const isReopenedCurrent = !isSuperseded && run.reopenedFromRunId !== null;
                  const currentInList = isSuperseded ? (runs.find((r) => r.id === run.currentRunId) ?? null) : null;
                  const previousInList = isReopenedCurrent ? (runs.find((r) => r.id === run.reopenedFromRunId) ?? null) : null;
                  const rowId = `${idPrefix}-${run.id}`;
                  return (
                    <tr key={run.id} id={rowId} tabIndex={-1} style={highlightedRowId === rowId ? highlightStyle : undefined}>
                      <td>
                        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                          {/* Ω-VID PR-08 (junta, MÉDIA) — identidade real da linha pelo NOME do formulário; fallback ao
                              rótulo genérico só quando o backend não resolve o nome. */}
                          <span style={primaryStyle}>{run.templateName ?? "Checklist do guincho"}</span>
                          <small style={legendStyle}>{`Formulário v${run.templateVersion}`}</small>
                          {run.collectionJustification ? <WebCollectionSeal justification={run.collectionJustification} /> : null}
                          {isSuperseded && currentInList && (
                            <small style={legendStyle}>
                              {`Versão vigente: ${currentInList.templateName ?? "Checklist do guincho"} · Formulário v${currentInList.templateVersion} · iniciada em ${formatDateTime(currentInList.startedAt)}`}{" "}
                              <a
                                className="pat-link"
                                href={`#${idPrefix}-${run.currentRunId}`}
                                onClick={(event) => goToVersionRow(event, `${idPrefix}-${run.currentRunId}`)}
                              >
                                Ver versão vigente
                              </a>
                            </small>
                          )}
                          {isSuperseded && !currentInList && (
                            <small style={legendStyle}>A versão vigente desta vistoria não está vinculada a este dossiê.</small>
                          )}
                          {isReopenedCurrent && (
                            <small style={legendStyle}>
                              Versão atual — substitui uma vistoria anterior.{" "}
                              {previousInList && (
                                <a
                                  className="pat-link"
                                  href={`#${idPrefix}-${run.reopenedFromRunId}`}
                                  onClick={(event) => goToVersionRow(event, `${idPrefix}-${run.reopenedFromRunId}`)}
                                >
                                  Ver versão anterior
                                </a>
                              )}
                            </small>
                          )}
                        </div>
                      </td>
                      <td>
                        {isSuperseded ? (
                          <>
                            <Chip tone="default">Versão substituída</Chip>
                            <br />
                            <small style={legendStyle}>{`Situação na época: ${getChecklistRunStatusLabel(run.status)}`}</small>
                          </>
                        ) : (
                          <Chip tone={getChecklistRunStatusTone(run.status)}>{getChecklistRunStatusLabel(run.status)}</Chip>
                        )}
                      </td>
                      <td style={numCell}>{formatDateTime(run.startedAt)}</td>
                      <td style={numCell}>{run.completedAt ? formatDateTime(run.completedAt) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

export default ChecklistRunsPanel;

// ─────────────── B-LEG-M02-10 fatia 10d — correção de vistoria no dossiê (as 3 aparências) ───────────────
// Referência aprovada: `screen-refs/vistoria-correcao-3opcoes.reference.html` (D-CLAUDE-APROVA-MAQUETES-LOTE2-1112), as 3
// opções como aparências por usuário (`vistoria-correcao`, padrão A). Regra do dono (Q5=A, Q6=A): a GESTÃO reabre pelo
// dossiê web; o guincheiro recebe a tarefa no aplicativo e nunca reabre. "Reabrir para correção" aparece só com
// `checklist_runs:reopen` e o servidor confere de novo. Padrão D-PADRAO-BLOCOS-CLICAVEIS: indicador clicável que filtra a
// lista (filtro visível, sai com um clique), linha de uma altura sem botão, detalhe embaixo, um aberto por vez.
// O que o servidor NÃO entrega e por isso não aparece (EMENDA 10d-AP): o motivo e o autor da reabertura na lista do
// dossiê, o rótulo do autor da versão da recepção, o andamento "N de M itens" e o painel semanal "Correções no pátio".

type ChipTone = "default" | "success" | "warning" | "danger" | "info" | "pending" | "audit";

const REOPENABLE_STATUSES: readonly ChecklistRunSummaryItem["status"][] = ["completed", "completed_with_divergence", "pending_acknowledgement"];

export function runDisplayName(run: ChecklistRunSummaryItem): string {
  return run.templateName ?? "Checklist do guincho";
}

/** O número da versão na cadeia de reaberturas (1 = a original), contado pelo que o dossiê tem vinculado. */
export function runChainVersion(run: ChecklistRunSummaryItem, runs: readonly ChecklistRunSummaryItem[]): number {
  let version = 1;
  let cursor: ChecklistRunSummaryItem | undefined = run;
  const seen = new Set<string>();
  while (cursor?.reopenedFromRunId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    version += 1;
    cursor = runs.find((item) => item.id === cursor?.reopenedFromRunId);
  }
  return version;
}

/** A versão reaberta que o guincheiro ainda não concluiu. */
export function isAwaitingCorrection(item: ChecklistRunSummaryItem): boolean {
  return item.supersededByRunId === null && item.reopenedFromRunId !== null && item.status === "in_progress";
}

const NO_LEGACY_RUNS: ReadonlySet<string> = new Set();

/** Só a vigente concluída reabre (a regra do servidor: concluída, concluída com avarias ou aguardando ciência). */
export function isReopenableRun(item: ChecklistRunSummaryItem, legacyRunIds: ReadonlySet<string> = NO_LEGACY_RUNS): boolean {
  if (item.historical || legacyRunIds.has(item.id)) return false; // vistoria do sistema antigo: o servidor recusa a reabertura
  return item.supersededByRunId === null && REOPENABLE_STATUSES.includes(item.status);
}

export function daysAgoText(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const days = Math.floor((now.getTime() - then.getTime()) / 86_400_000);
  if (days <= 0) return "hoje";
  return days === 1 ? "há 1 dia" : `há ${days} dias`;
}

function dateOnly(iso: string): string {
  return formatDateTime(iso).slice(0, 10);
}

/** Uma versão (da recepção ou de um checklist do guincho) como linha das listas B e C. */
export type VistoriaRow = {
  readonly key: string;
  readonly kind: "inspection" | "checklist";
  readonly name: string;
  readonly version: number;
  readonly current: boolean;
  readonly correction: boolean;
  readonly awaiting: boolean;
  readonly when: string;
  readonly act: string;
  readonly reason: string | null;
  readonly statusLabel: string;
  readonly statusTone: ChipTone;
  /** A raia da linha das versões: a recepção, ou a cadeia de um checklist (a versão original). */
  readonly laneKey: string;
  readonly previousKey: string | null;
  readonly currentKey: string | null;
  readonly inspection: InspectionVersionItem | null;
  readonly run: ChecklistRunSummaryItem | null;
};

function chainRoot(run: ChecklistRunSummaryItem, runs: readonly ChecklistRunSummaryItem[]): string {
  let cursor = run;
  const seen = new Set<string>();
  while (cursor.reopenedFromRunId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    const previous = runs.find((item) => item.id === cursor.reopenedFromRunId);
    if (!previous) break;
    cursor = previous;
  }
  return cursor.id;
}

export function buildVistoriaRows(chain: readonly InspectionVersionItem[], runs: readonly ChecklistRunSummaryItem[]): readonly VistoriaRow[] {
  const versions = visibleInspectionVersions(chain);
  const currentInspection = chain.at(-1) ?? null;
  const inspectionRows: VistoriaRow[] = [...versions].reverse().map((version) => {
    const current = version.id === currentInspection?.id;
    const previous = previousInspectionVersion(chain, version);
    return {
      key: `recepcao-${version.version}`,
      kind: "inspection",
      name: "Vistoria de recepção",
      version: version.version,
      current,
      correction: version.version > 1,
      awaiting: false,
      when: version.createdAt,
      act: inspectionVersionAct(version),
      reason: version.reason,
      statusLabel: current ? (version.version > 1 ? "Corrigida" : "Concluída") : "Versão substituída",
      statusTone: current ? "success" : "default",
      laneKey: "recepcao",
      previousKey: previous ? `recepcao-${previous.version}` : null,
      currentKey: current || !currentInspection ? null : `recepcao-${currentInspection.version}`,
      inspection: version,
      run: null,
    };
  });
  const runRows: VistoriaRow[] = runs.map((run) => {
    const current = run.supersededByRunId === null;
    const correction = run.reopenedFromRunId !== null;
    const awaiting = isAwaitingCorrection(run);
    const previousInList = run.reopenedFromRunId ? runs.some((item) => item.id === run.reopenedFromRunId) : false;
    const currentInList = run.currentRunId ? runs.some((item) => item.id === run.currentRunId) : false;
    return {
      key: `checklist-${run.id}`,
      kind: "checklist",
      name: runDisplayName(run),
      version: runChainVersion(run, runs),
      current,
      correction,
      awaiting,
      when: correction ? run.startedAt : (run.completedAt ?? run.startedAt),
      act: correction ? "Reaberta para correção" : run.collectionJustification ? "Feita pela web" : "Preenchida pelo guincheiro",
      reason: null,
      statusLabel: !current ? "Versão substituída" : awaiting ? "Aguardando o guincheiro" : getChecklistRunStatusLabel(run.status),
      statusTone: !current ? "default" : awaiting ? "warning" : getChecklistRunStatusTone(run.status),
      laneKey: `checklist-${chainRoot(run, runs)}`,
      previousKey: previousInList ? `checklist-${run.reopenedFromRunId}` : null,
      currentKey: !current && currentInList ? `checklist-${run.currentRunId}` : null,
      inspection: null,
      run,
    };
  });
  return [...inspectionRows, ...runRows];
}

export type VistoriaFilter = "vigentes" | "correcoes" | "aguardando" | "anteriores";

const FILTER_NAMES: Readonly<Record<VistoriaFilter, string>> = {
  vigentes: "vistorias vigentes",
  correcoes: "correções concluídas",
  aguardando: "aguardando o guincheiro",
  anteriores: "versões anteriores",
};

export function passesVistoriaFilter(row: VistoriaRow, filter: VistoriaFilter | null): boolean {
  if (!filter) return true;
  if (filter === "vigentes") return row.current;
  if (filter === "correcoes") return row.correction && !row.awaiting;
  if (filter === "aguardando") return row.awaiting;
  return !row.current;
}

export type VistoriaIndicator = {
  readonly key: VistoriaFilter;
  readonly icon: LucideIcon;
  readonly color: string;
  readonly bg: string;
  readonly value: number;
  readonly label: string;
  readonly hint: string;
};

/** Os 4 indicadores das opções B e C, contados das duas listas que o servidor já entrega (nada calculado de fora). */
export function vistoriaIndicators(rows: readonly VistoriaRow[], now: Date = new Date()): readonly VistoriaIndicator[] {
  const current = rows.filter((row) => row.current);
  const currentChecklists = current.filter((row) => row.kind === "checklist").length;
  const hasInspection = current.some((row) => row.kind === "inspection");
  const done = rows.filter((row) => passesVistoriaFilter(row, "correcoes"));
  const last = [...done].sort((a, b) => b.when.localeCompare(a.when))[0] ?? null;
  const awaiting = rows.filter((row) => row.awaiting);
  const oldest = [...awaiting].sort((a, b) => a.when.localeCompare(b.when))[0] ?? null;
  const previous = rows.filter((row) => !row.current).length;
  const checklistsText = `${currentChecklists} ${currentChecklists === 1 ? "checklist" : "checklists"}`;
  return [
    { key: "vigentes", icon: ClipboardList, color: "var(--color-status-info)", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))", value: current.length, label: "Vistorias vigentes", hint: hasInspection ? `recepção e ${checklistsText}` : checklistsText },
    { key: "correcoes", icon: CheckCircle2, color: "var(--color-status-success)", bg: "color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))", value: done.length, label: "Correções concluídas", hint: last ? `última em ${dateOnly(last.when)}` : "nenhuma ainda" },
    { key: "aguardando", icon: Clock, color: "var(--color-status-warning)", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", value: awaiting.length, label: "Aguardando o guincheiro", hint: oldest ? `pedida ${daysAgoText(oldest.when, now)}` : "nenhuma em aberto" },
    { key: "anteriores", icon: History, color: "var(--color-status-draft)", bg: "color-mix(in srgb, var(--color-status-draft) 12%, var(--surface-panel))", value: previous, label: previous === 1 ? "Versão anterior" : "Versões anteriores", hint: "preservadas, só consulta" },
  ];
}

const tableFrame: CSSProperties = { border: "1px solid var(--border-subtle)", borderRadius: 12, overflow: "hidden", background: "var(--surface-panel)" };
const panelStack: CSSProperties = { display: "flex", flexDirection: "column", gap: 14 };
const smallLegend: CSSProperties = { fontSize: 12, color: "var(--color-status-draft)" };

function FilterChip({ filter, onClear }: { readonly filter: VistoriaFilter | null; readonly onClear: () => void }) {
  if (!filter) return null;
  return (
    <div className="pat-filtro-chip-bar">
      <span className="pat-filtro-chip" data-filtro-ativo={filter}>
        {`Filtro: ${FILTER_NAMES[filter]}`}
        <button type="button" aria-label="Limpar filtro" onClick={onClear}>
          <X size={11} aria-hidden />
        </button>
      </span>
    </div>
  );
}

/** Quem preencheu a versão: a justificativa gravada é a prova de que foi pela web. */
function filledBy(run: ChecklistRunSummaryItem | null): string {
  return run?.collectionJustification ? "Pela web" : "Guincheiro (aplicativo)";
}

function Prop({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

// A linha `.pat-ab-row` tem `line-height: 40px` (uma altura só); o selo dentro dela volta à altura de selo, como o
// `.pat-pill` já faz em app.css (`.pat-ab-row td .pat-pill { line-height: 1.2 }`).
const cellChipWrap: CSSProperties = { display: "inline-block", lineHeight: 1.2, verticalAlign: "middle", maxWidth: "100%" };

function CellChip({ tone, children }: { readonly tone: ChipTone; readonly children: ReactNode }) {
  return (
    <span style={cellChipWrap}>
      <Chip tone={tone}>{children}</Chip>
    </span>
  );
}

function versionChip(row: { readonly current: boolean; readonly version: number }) {
  return <CellChip tone={row.current ? "info" : "default"}>{`v${row.version}${row.current ? " · vigente" : ""}`}</CellChip>;
}

/** Data e hora curtas para a coluna "Quando" (o ano vai no detalhe): `05/12 14:12`. */
function shortDateTime(iso: string | null): string {
  const full = formatDateTime(iso);
  return full === "—" ? full : `${full.slice(0, 5)} ${full.slice(-5)}`;
}

/** Estados §7 comuns: sem acesso, carregando, erro e vazio. Devolve null quando há o que mostrar. */
function vistoriasStateFor({
  denied,
  loading,
  error,
  empty,
  onRetry,
}: {
  readonly denied: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly empty: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (denied) {
    return (
      <StatePanel
        tone="forbidden"
        title="Sem acesso às vistorias"
        detail="O seu perfil não tem permissão para consultar as vistorias deste processo de custódia. Peça acesso ao administrador da organização."
      />
    );
  }
  if (loading && empty) return <Skeleton lines={6} />;
  if (error && empty) {
    return (
      <StatePanel
        tone="error"
        title="Não foi possível carregar as vistorias"
        detail="A conexão falhou ao buscar as vistorias deste processo. O restante do dossiê continua disponível."
        actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />}
      />
    );
  }
  if (empty) {
    return (
      <StatePanel
        tone="empty"
        title="Nenhuma vistoria concluída ainda"
        detail="A correção só existe para vistoria concluída. Quando o pátio concluir a vistoria de recepção ou o guincheiro concluir um checklist no aplicativo, as versões aparecem aqui."
      />
    );
  }
  return null;
}

const LOCK_TITLE = "Atualize o dossiê antes de corrigir: a tela está com dados desatualizados.";

// ─────────────── Opção A — aba "Checklist do Guincho": ação no cabeçalho do cartão ───────────────

export type ChecklistCorrectionPanelProps = {
  readonly runs: readonly ChecklistRunSummaryItem[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly denied: boolean;
  readonly loadedAt: string | null;
  readonly canReopen: boolean;
  readonly legacyRunIds?: ReadonlySet<string>;
  readonly locked: boolean;
  readonly focusRunId?: string | null;
  readonly onRetry: () => void;
  readonly onReopen: (runId: string | null) => void;
  readonly now?: Date;
};

type RunFilter = "todas" | "aguardando" | "anteriores";

export function ChecklistCorrectionPanel({ runs, loading, error, denied, loadedAt, canReopen, legacyRunIds = NO_LEGACY_RUNS, locked, focusRunId = null, onRetry, onReopen, now = new Date() }: ChecklistCorrectionPanelProps) {
  const [filter, setFilter] = useState<RunFilter | null>(null);
  const [expanded, setExpanded] = useState<string | null>(focusRunId);

  useEffect(() => {
    if (focusRunId) {
      setFilter(null);
      setExpanded(focusRunId);
    }
  }, [focusRunId]);

  const hasRuns = runs.length > 0;
  if (denied) {
    return (
      <Card title="Checklist do guincho">
        <EmptyState
          title="Sem acesso aos checklists do guincho"
          detail="Você não tem permissão para consultar os checklists preenchidos em campo neste processo de custódia."
        />
      </Card>
    );
  }
  if (loading && !hasRuns) return <Skeleton lines={6} />;
  if (error && !hasRuns) {
    return (
      <StatePanel
        tone="error"
        title="Não foi possível carregar os checklists"
        detail="A conexão falhou ao buscar os checklists do guincho. O restante do dossiê continua disponível."
        actions={<StatePanelAction label="Tentar novamente" onClick={onRetry} />}
      />
    );
  }
  if (!hasRuns) {
    return (
      <Card title="Checklist do guincho">
        <EmptyState
          title="Nenhum checklist do guincho vinculado"
          detail="Quando o despacho gera a ordem de serviço com um checklist, o vínculo aparece aqui automaticamente. O guincheiro preenche em campo pelo aplicativo."
        />
      </Card>
    );
  }

  const awaiting = runs.filter(isAwaitingCorrection);
  const superseded = runs.filter((run) => run.supersededByRunId !== null);
  const reopenable = runs.filter((run) => isReopenableRun(run, legacyRunIds));
  const firstAwaiting = awaiting[0] ?? null;
  const listed = runs.filter((run) => (filter === "aguardando" ? isAwaitingCorrection(run) : filter === "anteriores" ? run.supersededByRunId !== null : true));
  const byId = (id: string | null) => (id ? (runs.find((run) => run.id === id) ?? null) : null);

  const indicators: readonly { key: RunFilter; icon: LucideIcon; color: string; bg: string; value: number; label: string; hint: string }[] = [
    { key: "todas", icon: ClipboardList, color: "var(--color-status-info)", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))", value: runs.length, label: runs.length === 1 ? "Versão" : "Versões", hint: "todas as versões dos checklists" },
    { key: "aguardando", icon: Clock, color: "var(--color-status-warning)", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", value: awaiting.length, label: "Aguardando o guincheiro", hint: firstAwaiting ? `pedida ${daysAgoText(firstAwaiting.startedAt, now)}` : "nenhuma em aberto" },
    { key: "anteriores", icon: History, color: "var(--color-status-draft)", bg: "color-mix(in srgb, var(--color-status-draft) 12%, var(--surface-panel))", value: superseded.length, label: superseded.length === 1 ? "Versão anterior" : "Versões anteriores", hint: "preservadas, só consulta" },
  ];

  const columns: readonly DenseColumn<ChecklistRunSummaryItem>[] = [
    { key: "nome", header: "Checklist", width: "32%", render: (run) => <b>{runDisplayName(run)}</b> },
    { key: "versao", header: "Versão", width: "13%", render: (run) => versionChip({ current: run.supersededByRunId === null, version: runChainVersion(run, runs) }) },
    {
      key: "situacao",
      header: "Situação",
      width: "21%",
      render: (run) =>
        run.supersededByRunId !== null ? (
          <CellChip tone="default">Versão substituída</CellChip>
        ) : isAwaitingCorrection(run) ? (
          <CellChip tone="warning">Aguardando o guincheiro</CellChip>
        ) : (
          <CellChip tone={getChecklistRunStatusTone(run.status)}>{getChecklistRunStatusLabel(run.status)}</CellChip>
        ),
    },
    { key: "inicio", header: "Iniciado", tabular: true, render: (run) => formatDateTime(run.startedAt) },
    { key: "fim", header: "Concluído", tabular: true, render: (run) => (run.completedAt ? formatDateTime(run.completedAt) : "—") },
  ];

  const renderDetail = (run: ChecklistRunSummaryItem) => {
    const previous = byId(run.reopenedFromRunId);
    const vigente = run.supersededByRunId !== null ? byId(run.currentRunId) : null;
    return (
      <div className="pat-ab-detail-content">
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col">
            <Prop label="Formulário">{`v${run.templateVersion} · versão ${runChainVersion(run, runs)}`}</Prop>
            <Prop label="Iniciado em">{formatDateTime(run.startedAt)}</Prop>
            <Prop label="Concluído em">{run.completedAt ? formatDateTime(run.completedAt) : "ainda não concluído"}</Prop>
          </div>
          <div className="pat-ab-detail-col">
            {run.supersededByRunId !== null ? (
              <>
                <Prop label="Situação na época">{getChecklistRunStatusLabel(run.status)}</Prop>
                <Prop label="Substituída por">{vigente ? `v${runChainVersion(vigente, runs)}, iniciada em ${formatDateTime(vigente.startedAt)}` : "versão não vinculada a este dossiê"}</Prop>
              </>
            ) : (
              <Prop label="Situação">{isAwaitingCorrection(run) ? "Aguardando o guincheiro" : getChecklistRunStatusLabel(run.status)}</Prop>
            )}
            {run.collectionJustification ? <WebCollectionSeal justification={run.collectionJustification} /> : null}
            {run.reopenedFromRunId ? (
              <>
                <Prop label="Reaberta em">{formatDateTime(run.startedAt)}</Prop>
                <Prop label="Quem preenche">{filledBy(run)}</Prop>
              </>
            ) : null}
          </div>
        </div>
        <div className="pat-ab-detail-actions">
          {previous ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setExpanded(previous.id)}>
              <History size={14} aria-hidden /> {`Ver versão anterior (v${runChainVersion(previous, runs)})`}
            </Button>
          ) : null}
          {vigente ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setExpanded(vigente.id)}>
              <ClipboardList size={14} aria-hidden /> {`Ver versão vigente (v${runChainVersion(vigente, runs)})`}
            </Button>
          ) : null}
          {canReopen && isReopenableRun(run, legacyRunIds) ? (
            <Button type="button" size="sm" onClick={() => onReopen(run.id)} disabled={locked} title={locked ? LOCK_TITLE : undefined}>
              <RefreshCw size={14} aria-hidden /> Reabrir para correção
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  // Dossiê só com vistoria antiga: não há gesto a oferecer.
  const headerAction = canReopen && !runs.every((run) => run.historical || legacyRunIds.has(run.id)) ? (
    <Button
      type="button"
      size="sm"
      onClick={() => onReopen(null)}
      disabled={locked || reopenable.length === 0}
      title={locked ? LOCK_TITLE : reopenable.length === 0 ? "Nenhum checklist concluído para reabrir: os que existem já estão em correção." : undefined}
    >
      <RefreshCw size={14} aria-hidden /> Reabrir para correção
    </Button>
  ) : undefined;

  return (
    <div style={panelStack} data-painel="checklist-correcao">
      {error ? <StaleDataBanner lastUpdatedAt={loadedAt} onRetry={onRetry} /> : null}
      {!canReopen ? (
        <Alert title="Só consulta">Você pode consultar os checklists e as versões anteriores. Reabrir um checklist concluído é da gestão do pátio.</Alert>
      ) : null}
      {firstAwaiting ? (
        <Alert title={`Correção pedida em ${formatDateTime(firstAwaiting.startedAt)}.`} tone="warning">
          O guincheiro recebeu a tarefa no aplicativo e ainda não concluiu.{" "}
          {firstAwaiting.reopenedFromRunId && byId(firstAwaiting.reopenedFromRunId) ? (
            <button type="button" className="pat-link" onClick={() => setExpanded(firstAwaiting.reopenedFromRunId)}>
              Ver versão anterior
            </button>
          ) : null}
        </Alert>
      ) : null}
      <div className="pat-kpi-row" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))", marginBottom: 0 }} role="group" aria-label="Filtrar a lista de checklists">
        {indicators.map((item) => (
          <KpiStatCard
            key={item.key}
            icon={item.icon}
            iconColor={item.color}
            iconBg={item.bg}
            value={item.value}
            label={item.label}
            hint={item.hint}
            pressed={(filter ?? "todas") === item.key}
            ariaLabel={`${item.label}: ${item.value} — filtrar a lista`}
            onClick={() => setFilter(item.key === "todas" || filter === item.key ? null : item.key)}
          />
        ))}
      </div>
      <ActionCard title="Checklist do guincho" action={headerAction}>
        <p style={{ ...smallLegend, margin: "0 0 10px" }}>
          Preenchido em campo pelo guincheiro (aplicativo). A gestão do pátio pode reabrir um checklist concluído: a versão atual fica preservada como substituída, e
          o guincheiro recebe a tarefa de corrigir no aplicativo. Clique numa linha para ver as propriedades e as versões.
        </p>
        <div style={tableFrame}>
          <FilterChip filter={filter === "aguardando" ? "aguardando" : filter === "anteriores" ? "anteriores" : null} onClear={() => setFilter(null)} />
          {listed.length === 0 ? (
            <StatePanel tone="empty" embedded title="Nenhum checklist neste filtro" detail="Tire o filtro para ver todas as versões." />
          ) : (
            <DenseTable
              columns={columns}
              rows={listed}
              keyForRow={(run) => run.id}
              sort={null}
              onSort={() => undefined}
              expandedKey={expanded}
              onRowClick={(run) => setExpanded((open) => (open === run.id ? null : run.id))}
              renderDetail={renderDetail}
              cellTitle={(run, key) => (key === "nome" ? runDisplayName(run) : undefined)}
              detailColumnWidth={32}
            />
          )}
        </div>
      </ActionCard>
    </div>
  );
}

// ─────────────── Diálogo "Reabrir checklist para correção" (as 3 aparências) ───────────────

function newClientActionId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return `reabrir-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * A chave da ação (`client_action_id`) nasce UMA vez por diálogo aberto: reenviar depois de um timeout, ou clicar duas
 * vezes, devolve a MESMA nova versão (idempotência durável do servidor, contrato da 10a) — nunca uma segunda.
 */
export function ChecklistReopenDialog({
  runs,
  initialRunId,
  onClose,
  onSubmit,
  legacyRunIds = NO_LEGACY_RUNS,
}: {
  readonly legacyRunIds?: ReadonlySet<string>;
  readonly runs: readonly ChecklistRunSummaryItem[];
  readonly initialRunId: string | null;
  readonly onClose: () => void;
  readonly onSubmit: (runId: string, reason: string, clientActionId: string) => Promise<CorrectionSubmitResult>;
}) {
  const reopenable = runs.filter((run) => isReopenableRun(run, legacyRunIds));
  const [runId, setRunId] = useState<string>(initialRunId ?? reopenable[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clientActionId] = useState(newClientActionId);
  const target = runs.find((run) => run.id === runId) ?? null;

  const submit = async () => {
    const reasonError = correctionReasonError(reason);
    if (reasonError) {
      setError(reasonError);
      return;
    }
    if (!target) return;
    setBusy(true);
    setError(null);
    const result = await onSubmit(target.id, reason.trim(), clientActionId);
    setBusy(false);
    if (!result.ok) setError(result.message);
  };

  return (
    <Modal title="Reabrir checklist para correção" open onClose={onClose}>
      {reopenable.length > 1 ? (
        <Select label="Checklist" value={runId} onChange={(event) => setRunId(event.target.value)}>
          {reopenable.map((run) => (
            <option key={run.id} value={run.id}>
              {`${runDisplayName(run)} · versão ${runChainVersion(run, runs)}`}
            </option>
          ))}
        </Select>
      ) : null}
      {target ? (
        <p style={{ fontSize: 13, color: "var(--text-primary)", margin: "8px 0" }}>
          <b>{runDisplayName(target)}</b>
          {` · versão ${runChainVersion(target, runs)}, concluída em ${formatDateTime(target.completedAt)}.`}
        </p>
      ) : null}
      <p style={{ fontSize: 13, color: "var(--text-primary)", margin: "0 0 10px", lineHeight: 1.5 }}>
        A versão atual fica preservada e passa a aparecer como substituída. Uma nova versão é criada, e o guincheiro recebe a tarefa de corrigir no aplicativo. Reabrir não
        muda cobrança nem valores.
      </p>
      <CorrectionReasonField id="motivo-reabertura-checklist" value={reason} onChange={setReason} placeholder="Ex.: a avaria do para-choque não foi marcada" />
      {error ? (
        <div role="alert" style={{ marginTop: 10 }}>
          <Alert title="Não foi possível reabrir" tone="danger">
            {error}
          </Alert>
        </div>
      ) : null}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
        <Button type="button" variant="secondary" onClick={onClose}>
          Voltar
        </Button>
        <Button type="button" onClick={() => void submit()} disabled={busy || !target}>
          {busy ? "Reabrindo…" : "Reabrir para correção"}
        </Button>
      </div>
    </Modal>
  );
}

// ─────────────── Opções B e C — aba "Vistorias e correções" ───────────────

export type VistoriasCorrecoesPanelProps = {
  readonly appearance: "B" | "C";
  readonly chain: readonly InspectionVersionItem[];
  readonly runs: readonly ChecklistRunSummaryItem[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly denied: boolean;
  readonly loadedAt: string | null;
  readonly canReopen: boolean;
  readonly legacyRunIds?: ReadonlySet<string>;
  readonly canCorrect: boolean;
  readonly locked: boolean;
  readonly focusKey?: string | null;
  readonly onRetry: () => void;
  readonly onReopen: (runId: string) => void;
  readonly onCorrect: () => void;
  readonly now?: Date;
};

function rowActions(
  row: VistoriaRow,
  { canReopen, legacyRunIds, canCorrect, locked, onReopen, onCorrect, onOpen }: { legacyRunIds: ReadonlySet<string>; canReopen: boolean; canCorrect: boolean; locked: boolean; onReopen: (runId: string) => void; onCorrect: () => void; onOpen: (key: string) => void },
  rows: readonly VistoriaRow[],
): ReactNode {
  const previous = row.previousKey ? (rows.find((item) => item.key === row.previousKey) ?? null) : null;
  const vigente = row.currentKey ? (rows.find((item) => item.key === row.currentKey) ?? null) : null;
  return (
    <div className="pat-ab-detail-actions">
      {row.kind === "inspection" && row.current && canCorrect ? (
        <Button type="button" size="sm" onClick={onCorrect} disabled={locked} title={locked ? LOCK_TITLE : undefined}>
          {row.correction ? "Corrigir de novo" : "Corrigir vistoria"}
        </Button>
      ) : null}
      {row.run && canReopen && isReopenableRun(row.run, legacyRunIds) ? (
        <Button type="button" size="sm" onClick={() => onReopen(row.run?.id ?? "")} disabled={locked} title={locked ? LOCK_TITLE : undefined}>
          <RefreshCw size={14} aria-hidden /> Reabrir para correção
        </Button>
      ) : null}
      {previous ? (
        <Button type="button" size="sm" variant="secondary" onClick={() => onOpen(previous.key)}>
          <History size={14} aria-hidden /> {`Ver versão ${previous.version}`}
        </Button>
      ) : null}
      {vigente ? (
        <Button type="button" size="sm" variant="secondary" onClick={() => onOpen(vigente.key)}>
          <ClipboardList size={14} aria-hidden /> {`Ver versão vigente (v${vigente.version})`}
        </Button>
      ) : null}
    </div>
  );
}

/** Opção B: a comparação embaixo da linha — campo a campo na recepção; dados da versão no checklist. */
function ComparisonDetail({ row, chain, rows, actions }: { readonly row: VistoriaRow; readonly chain: readonly InspectionVersionItem[]; readonly rows: readonly VistoriaRow[]; readonly actions: ReactNode }) {
  const [all, setAll] = useState(false);
  let body: ReactNode = null;
  if (row.inspection) {
    const previous = previousInspectionVersion(chain, row.inspection);
    if (previous) {
      const changed = new Set(changedLaudoFields(row.inspection, previous));
      const fields = INSPECTION_LAUDO_FIELDS.filter((field) => all || changed.has(field.key));
      body = (
        <>
          <table className="ui-table" aria-label={`Comparação da versão ${previous.version} com a versão ${row.version}`}>
            <thead>
              <tr>
                <th style={{ width: "22%" }}>Campo</th>
                <th>{`Versão ${previous.version} · ${previous.stateLabel.toLowerCase()}`}</th>
                <th>{`Versão ${row.version}${row.current ? " · vigente" : ""}`}</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((field) => {
                const isChanged = changed.has(field.key);
                return (
                  <tr key={field.key} data-mudou={isChanged ? "sim" : "nao"}>
                    <td>{field.label}</td>
                    <td style={isChanged ? { color: "var(--color-status-warning)", textDecoration: "line-through" } : undefined}>{laudoText(previous.laudo, field.key)}</td>
                    <td style={isChanged ? { color: "var(--color-status-success)", fontWeight: 700 } : undefined}>{laudoText(row.inspection?.laudo ?? previous.laudo, field.key)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <button type="button" className="pat-link" onClick={() => setAll((value) => !value)}>
            {all ? "Mostrar só o que mudou" : `Mostrar os ${INSPECTION_LAUDO_FIELDS.length} campos`}
          </button>
        </>
      );
    } else {
      body = <InspectionLaudoGrid version={row.inspection} previous={null} />;
    }
  } else if (row.run) {
    const run = row.run;
    const previous = row.previousKey ? (rows.find((item) => item.key === row.previousKey) ?? null) : null;
    body = (
      <>
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col">
            <Prop label="Formulário">{`v${run.templateVersion}`}</Prop>
            <Prop label={row.correction ? "Reaberta em" : "Concluída em"}>{formatDateTime(row.correction ? run.startedAt : run.completedAt)}</Prop>
          </div>
          <div className="pat-ab-detail-col">
            <Prop label={row.correction ? "Quem preenche" : "Preenchida por"}>{filledBy(run)}</Prop>
            <Prop label="Situação">{row.statusLabel}</Prop>
            {run?.collectionJustification ? <WebCollectionSeal justification={run.collectionJustification} /> : null}
          </div>
        </div>
        {previous?.run ? (
          <p style={{ ...smallLegend, margin: 0 }}>{`Versão anterior: v${previous.version}, concluída em ${formatDateTime(previous.run.completedAt)}. As respostas dela ficam intactas.`}</p>
        ) : null}
        {row.awaiting ? <p style={{ ...smallLegend, margin: 0 }}>A comparação item a item aparece quando o guincheiro concluir a nova versão.</p> : null}
      </>
    );
  }
  return (
    <div className="pat-ab-detail-content" data-comparacao={row.key}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <strong style={{ fontSize: 14, color: "var(--text-strong)" }}>{`${row.name} · versão ${row.version}`}</strong>
        <Chip tone={row.statusTone}>{row.statusLabel}</Chip>
      </div>
      {row.reason ? (
        <Alert title={`Corrigida em ${formatDateTime(row.when)}.`}>{`Motivo: “${row.reason}”`}</Alert>
      ) : null}
      {body}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ ...smallLegend, marginRight: "auto" }}>A versão anterior nunca é apagada nem editada.</span>
        {actions}
      </div>
    </div>
  );
}

/** Opção C: as propriedades e as ações da versão, embaixo da linha. */
function PropertiesDetail({ row, chain, rows, actions }: { readonly row: VistoriaRow; readonly chain: readonly InspectionVersionItem[]; readonly rows: readonly VistoriaRow[]; readonly actions: ReactNode }) {
  let left: ReactNode = null;
  let right: ReactNode = null;
  if (row.inspection) {
    const version = row.inspection;
    const previous = previousInspectionVersion(chain, version);
    const changed = changedLaudoFields(version, previous);
    left = (
      <>
        <Prop label="Versão">{`${version.version} · ${version.stateLabel}`}</Prop>
        <Prop label={version.version > 1 ? "Corrigida em" : "Concluída em"}>{formatDateTime(version.createdAt)}</Prop>
        {version.reason ? <Prop label="Motivo">{version.reason}</Prop> : null}
      </>
    );
    right =
      previous && changed.length > 0 ? (
        INSPECTION_LAUDO_FIELDS.filter((field) => changed.includes(field.key)).map((field) => (
          <Prop key={field.key} label={field.label}>
            <s style={{ color: "var(--color-status-warning)" }}>{laudoText(previous.laudo, field.key)}</s> → <b style={{ color: "var(--color-status-success)" }}>{laudoText(version.laudo, field.key)}</b>
          </Prop>
        ))
      ) : (
        <>
          <Prop label="Hodômetro (km)">{laudoText(version.laudo, "odometerKm")}</Prop>
          <Prop label="Lataria">{laudoText(version.laudo, "bodyworkState")}</Prop>
        </>
      );
  } else if (row.run) {
    const run = row.run;
    const previous = row.previousKey ? (rows.find((item) => item.key === row.previousKey) ?? null) : null;
    const vigente = row.currentKey ? (rows.find((item) => item.key === row.currentKey) ?? null) : null;
    left = (
      <>
        <Prop label="Formulário">{`v${run.templateVersion} · versão ${row.version}`}</Prop>
        <Prop label={row.correction ? "Reaberta em" : "Concluída em"}>{formatDateTime(row.correction ? run.startedAt : run.completedAt)}</Prop>
        <Prop label={row.correction ? "Quem preenche" : "Preenchida por"}>{filledBy(run)}</Prop>
      </>
    );
    right = (
      <>
        <Prop label="Situação">{run.supersededByRunId === null ? row.statusLabel : `Substituída · na época: ${getChecklistRunStatusLabel(run.status)}`}</Prop>
        {previous?.run ? <Prop label="Versão anterior">{`v${previous.version}, concluída em ${formatDateTime(previous.run.completedAt)}`}</Prop> : null}
        {vigente?.run ? <Prop label="Substituída por">{`v${vigente.version} em ${formatDateTime(vigente.run.startedAt)}`}</Prop> : null}
        {run.collectionJustification ? <WebCollectionSeal justification={run.collectionJustification} /> : null}
      </>
    );
  }
  return (
    <div className="pat-ab-detail-content" data-detalhe={row.key}>
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">{left}</div>
        <div className="pat-ab-detail-col">{right}</div>
      </div>
      {actions}
    </div>
  );
}

const LANE_X0 = 190;
const LANE_X1 = 1080;

/** Opção B: a linha das versões — uma raia por vistoria, um ponto por versão (clicável), "hoje" tracejado. */
export function VersionLanes({ rows, selectedKey, onSelect, now }: { readonly rows: readonly VistoriaRow[]; readonly selectedKey: string | null; readonly onSelect: (key: string) => void; readonly now: Date }) {
  const lanes: { key: string; label: string; rows: VistoriaRow[] }[] = [];
  for (const row of [...rows].sort((a, b) => a.when.localeCompare(b.when))) {
    let lane = lanes.find((item) => item.key === row.laneKey);
    if (!lane) {
      lane = { key: row.laneKey, label: row.name, rows: [] };
      lanes.push(lane);
    }
    lane.rows.push(row);
  }
  lanes.sort((a, b) => (a.key === "recepcao" ? -1 : b.key === "recepcao" ? 1 : 0));
  const times = rows.map((row) => new Date(row.when).getTime()).filter((value) => !Number.isNaN(value));
  if (lanes.length === 0 || times.length === 0) return null;
  const dayMs = 86_400_000;
  const start = Math.floor(Math.min(...times) / dayMs) * dayMs;
  const end = Math.max(Math.ceil((now.getTime() + 1) / dayMs) * dayMs, start + dayMs);
  const span = end - start;
  const x = (iso: string) => LANE_X0 + ((new Date(iso).getTime() - start) / span) * (LANE_X1 - LANE_X0);
  const xNow = LANE_X0 + ((Math.min(now.getTime(), end) - start) / span) * (LANE_X1 - LANE_X0);
  const days = Math.round(span / dayMs);
  const step = Math.max(1, Math.ceil(days / 10));
  const height = 30 + lanes.length * 32 + 20;
  const ticks: number[] = [];
  for (let day = 0; day <= days; day += step) ticks.push(day);

  const onKey = (event: ReactKeyboardEvent<SVGGElement>, key: string) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(key);
    }
  };

  return (
    <section className="ui-card" aria-label="Linha das versões">
      <header className="ui-card__header">
        <h2>Linha das versões</h2>
        <span style={smallLegend}>clique numa versão para comparar com a anterior</span>
      </header>
      <svg viewBox={`0 0 1090 ${height}`} width="100%" preserveAspectRatio="xMinYMid meet" role="group" aria-label="Versões de cada vistoria ao longo do tempo">
        {ticks.map((day) => {
          const xx = LANE_X0 + ((day * dayMs) / span) * (LANE_X1 - LANE_X0);
          return (
            <g key={day}>
              <line x1={xx} x2={xx} y1={8} y2={height - 18} style={{ stroke: "var(--color-neutral-50)" }} />
              {xx < LANE_X1 - 20 ? (
                <text x={xx + 4} y={height - 4} fontSize={10.5} style={{ fill: "var(--color-chart-neutral)" }}>
                  {dateOnly(new Date(start + day * dayMs).toISOString()).slice(0, 5)}
                </text>
              ) : null}
            </g>
          );
        })}
        <line x1={xNow} x2={xNow} y1={6} y2={height - 18} strokeDasharray="3 3" style={{ stroke: "var(--color-status-info)" }} />
        <text x={xNow + 4} y={12} fontSize={10.5} fontWeight={700} style={{ fill: "var(--color-status-info)" }}>
          hoje
        </text>
        {lanes.map((lane, index) => {
          const y = 30 + index * 32;
          return (
            <g key={lane.key}>
              <text x={0} y={y + 4} fontSize={12} fontWeight={700} style={{ fill: "var(--text-primary)" }}>
                {lane.label.length > 26 ? `${lane.label.slice(0, 25)}…` : lane.label}
              </text>
              <line x1={LANE_X0} x2={LANE_X1} y1={y} y2={y} style={{ stroke: "var(--border-subtle)" }} />
              {lane.rows.slice(1).map((row, i) => (
                <line key={`l-${row.key}`} x1={x(lane.rows[i].when)} x2={x(row.when)} y1={y} y2={y} strokeWidth={2} style={{ stroke: "var(--color-chart-neutral)" }} />
              ))}
              {lane.rows.map((row) => {
                const cx = x(row.when);
                const color = row.awaiting ? "var(--color-status-warning)" : row.correction ? "var(--color-status-success)" : "var(--color-status-draft)";
                const selected = selectedKey === row.key;
                return (
                  <g key={row.key}>
                    {row.awaiting ? (
                      <>
                        <line x1={cx} x2={xNow} y1={y} y2={y} strokeWidth={2} strokeDasharray="5 4" style={{ stroke: "var(--color-status-warning)" }} />
                        <text x={(cx + xNow) / 2} y={y - 8} fontSize={10.5} fontWeight={700} textAnchor="middle" style={{ fill: "var(--color-status-warning)" }}>
                          {`aguardando o guincheiro ${daysAgoText(row.when, now)}`}
                        </text>
                      </>
                    ) : null}
                    <g
                      role="button"
                      tabIndex={0}
                      aria-pressed={selected}
                      aria-label={`${row.name}, versão ${row.version}${row.current ? " (vigente)" : ""}: abrir na comparação`}
                      onClick={() => onSelect(row.key)}
                      onKeyDown={(event) => onKey(event, row.key)}
                      style={{ cursor: "pointer" }}
                    >
                      <circle cx={cx} cy={y} r={selected ? 10 : 8} strokeWidth={selected ? 3 : 2} style={{ fill: row.awaiting ? "var(--surface-panel)" : color, stroke: selected ? "var(--color-status-info)" : color }} />
                      <text x={cx} y={y + 3.5} fontSize={9.5} fontWeight={800} textAnchor="middle" style={{ fill: row.awaiting ? "var(--color-status-warning)" : "var(--surface-panel)" }}>
                        {row.version}
                      </text>
                    </g>
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", ...smallLegend, marginTop: 6 }}>
        <span>● Original (cinza)</span>
        <span style={{ color: "var(--color-status-success)" }}>● Correção concluída</span>
        <span style={{ color: "var(--color-status-warning)" }}>○ Aguardando o guincheiro</span>
        <span>O número é a versão</span>
      </div>
    </section>
  );
}

/** Opção C: a correção em andamento como passos (TimelineRow), do status e das datas que o servidor já entrega. */
function CorrectionSteps({ row, now }: { readonly row: VistoriaRow; readonly now: Date }) {
  const steps: { color: string; done: boolean; title: string; detail: string }[] = [
    { color: "var(--color-status-success)", done: true, title: "Reaberta para correção pela gestão", detail: formatDateTime(row.when) },
    { color: "var(--color-status-success)", done: true, title: "Tarefa entregue no aplicativo", detail: "quem preenche: o guincheiro" },
    { color: "var(--color-status-warning)", done: false, title: "Guincheiro corrigindo", detail: `pedida ${daysAgoText(row.when, now)}` },
    { color: "var(--color-neutral-200)", done: false, title: "Nova versão vira a vigente", detail: "quando o guincheiro concluir" },
  ];
  return (
    <section className="ui-card" aria-label="Correção em andamento">
      <header className="ui-card__header">
        <h2>Correção em andamento</h2>
        <span style={smallLegend}>{row.name}</span>
      </header>
      <div className="erp-timeline">
        {steps.map((step) => (
          <article key={step.title} className="erp-timeline-row">
            <span style={{ borderColor: step.color, background: step.done ? step.color : undefined }} />
            <div>
              <strong>{step.title}</strong>
              <p>{step.detail}</p>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

export function VistoriasCorrecoesPanel({
  appearance,
  chain,
  runs,
  loading,
  error,
  denied,
  loadedAt,
  canReopen,
  legacyRunIds = NO_LEGACY_RUNS,
  canCorrect,
  locked,
  focusKey = null,
  onRetry,
  onReopen,
  onCorrect,
  now = new Date(),
}: VistoriasCorrecoesPanelProps) {
  const rows = buildVistoriaRows(chain, runs);
  const [filter, setFilter] = useState<VistoriaFilter | null>(null);
  const [expanded, setExpanded] = useState<string | null>(focusKey ?? (appearance === "B" ? (rows[0]?.key ?? null) : null));

  useEffect(() => {
    if (focusKey) {
      setFilter(null);
      setExpanded(focusKey);
    }
  }, [focusKey]);

  const state = vistoriasStateFor({ denied, loading, error, empty: rows.length === 0, onRetry });
  if (state) return <div data-painel="vistorias-correcoes">{state}</div>;

  const listed = rows.filter((row) => passesVistoriaFilter(row, filter));
  const indicators = vistoriaIndicators(rows, now);
  const awaiting = rows.find((row) => row.awaiting) ?? null;
  const open = (key: string) => {
    setFilter(null);
    setExpanded(key);
  };
  const actionsFor = (row: VistoriaRow) => rowActions(row, { canReopen, legacyRunIds, canCorrect, locked, onReopen, onCorrect, onOpen: open }, rows);
  const toggleFilter = (key: VistoriaFilter) => setFilter((current) => (current === key ? null : key));

  const wide = appearance === "B";
  const baseColumns: DenseColumn<VistoriaRow>[] = [
    { key: "nome", header: "Vistoria", width: wide ? "28%" : "18%", render: (row) => <b>{row.name}</b> },
    { key: "versao", header: "Versão", width: wide ? "13%" : "11%", render: (row) => versionChip(row) },
    { key: "situacao", header: "Situação", width: wide ? "22%" : "23%", render: (row) => <CellChip tone={row.statusTone}>{row.statusLabel}</CellChip> },
    { key: "quando", header: "Quando", tabular: true, width: wide ? "13%" : "11%", render: (row) => shortDateTime(row.when) },
    { key: "ato", header: "O que foi feito", width: wide ? undefined : "16%", render: (row) => row.act },
  ];
  const columns: DenseColumn<VistoriaRow>[] =
    appearance === "C" ? [...baseColumns, { key: "motivo", header: "Motivo", render: (row) => row.reason ?? "—" }] : baseColumns;

  const table = (
    <div style={tableFrame}>
      <FilterChip filter={filter} onClear={() => setFilter(null)} />
      {listed.length === 0 ? (
        <StatePanel tone="empty" embedded title="Nenhuma versão neste filtro" detail="Tire o filtro para ver todas as versões." />
      ) : (
        <DenseTable
          columns={columns}
          rows={listed}
          keyForRow={(row) => row.key}
          sort={null}
          onSort={() => undefined}
          expandedKey={expanded}
          onRowClick={(row) => setExpanded((current) => (current === row.key ? null : row.key))}
          renderDetail={(row) =>
            appearance === "B" ? (
              <ComparisonDetail row={row} chain={chain} rows={rows} actions={actionsFor(row)} />
            ) : (
              <PropertiesDetail row={row} chain={chain} rows={rows} actions={actionsFor(row)} />
            )
          }
          cellTitle={(row, key) =>
            key === "nome" ? row.name : key === "motivo" ? (row.reason ?? undefined) : key === "ato" ? row.act : key === "quando" ? formatDateTime(row.when) : undefined
          }
          detailColumnWidth={32}
        />
      )}
    </div>
  );

  return (
    <div style={panelStack} data-painel="vistorias-correcoes" data-opcao={appearance}>
      {error ? <StaleDataBanner lastUpdatedAt={loadedAt} onRetry={onRetry} /> : null}
      {!canReopen && !canCorrect ? (
        <Alert title="Só consulta">Você pode consultar as vistorias e as versões anteriores. Reabrir um checklist do guincho é da gestão do pátio, e corrigir a vistoria de recepção é de quem faz a vistoria no pátio.</Alert>
      ) : null}
      {appearance === "B" ? (
        <div className="pat-kpi-row pat-kpi-row--4" style={{ marginBottom: 0 }} role="group" aria-label="Filtrar a lista de versões">
          {indicators.map((item) => (
            <KpiStatCard
              key={item.key}
              icon={item.icon}
              iconColor={item.color}
              iconBg={item.bg}
              value={item.value}
              label={item.label}
              hint={item.hint}
              pressed={filter === item.key}
              ariaLabel={`${item.label}: ${item.value} — filtrar a lista`}
              onClick={() => toggleFilter(item.key)}
            />
          ))}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 10 }} role="group" aria-label="Filtrar a lista de versões">
          {indicators.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                className="pat-kpi pat-kpi--clickable"
                style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 10, padding: "10px 12px", textAlign: "left" }}
                aria-pressed={filter === item.key}
                aria-label={`${item.label}: ${item.value} — filtrar a lista`}
                onClick={() => toggleFilter(item.key)}
              >
                <span className="pat-kpi__tile" style={{ background: item.bg, color: item.color }} aria-hidden="true">
                  <Icon size={16} />
                </span>
                <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                  <b style={{ fontSize: 20, fontWeight: 800, color: "var(--text-strong)", lineHeight: 1.1 }}>{item.value}</b>
                  <span style={{ fontSize: 12, color: "var(--text-primary)", fontWeight: 600 }}>{item.label}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {appearance === "B" ? <VersionLanes rows={rows} selectedKey={expanded} onSelect={open} now={now} /> : null}
      {appearance === "C" && awaiting ? (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 300px", gap: 14, alignItems: "start" }}>
          {table}
          <aside>
            <CorrectionSteps row={awaiting} now={now} />
          </aside>
        </div>
      ) : (
        table
      )}
    </div>
  );
}
