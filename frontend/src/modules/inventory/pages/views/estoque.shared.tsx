import { AlertTriangle, Archive, ArchiveRestore, ArrowLeftRight, CheckCircle2, Layers, Package, Pencil, Plus, ShoppingCart, X } from "lucide-react";
import { Fragment, useCallback, type CSSProperties, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { ClickableKpiCard } from "../../../../components/kpi";
import type { KpiDetail } from "../../../../components/kpi";
import { StaleDataBanner } from "../../../../components/patterns/StaleDataBanner";
import { Alert, Button, Card, Chip, EmptyState, SearchBar, Select, Skeleton } from "../../../../components/ui";
import {
  STOCK_MOVEMENT_TYPE_OPTIONS,
  formatMovementDateTime,
  formatQuantity,
  formatReorderPoint,
  formatSignedQuantity,
  formatValor,
  getAbcClassLabel,
  getMovementTypeLabel,
  getMovementTypeTone,
  getReorderChipLabel,
  getReorderChipTone,
  getReplenishmentLabel,
  getReplenishmentTone,
  isStockMovementType,
} from "../../inventory.adapter";
import type { InventoryKpiKey } from "../../inventory-kpi-detail";
import type { InventoryItem, InventoryStatusFilter, StockMovementType } from "../../inventory.types";

// -------------------------------------------------------------------------------------------------------------
// B-LEG-M13-08 (fatia 08b) — seções PURAS compartilhadas pelas 3 aparências do Estoque (A/B/C). O contêiner
// (`EstoquePage.tsx`) chama as rotas UMA vez e monta o `EstoqueViewModel`; aqui só existe composição e formato:
// nenhum fetch, nenhum estado próprio de negócio e NENHUM cálculo monetário (dinheiro = `formatValor` dos números
// do servidor; contagens/razões de quantidade são exibição). Sem permissão = ESCONDIDO (mesma predicada do
// servidor), nunca desabilitado. O ranking de consumo é clicável (botão de verdade por linha) e filtra a lista.
// -------------------------------------------------------------------------------------------------------------

export type EstoqueAba = "itens" | "movimentacoes" | "contagens";

/** Linha da tabela de itens — recorte do DTO já carregado pelo contêiner (nada é recalculado na view). */
export type EstoqueItemRow = Pick<
  InventoryItem,
  "id" | "sku" | "name" | "unit" | "saldo" | "minQuantity" | "maxQuantity" | "reorderPoint" | "needsReorder" | "belowMin" | "avgCost" | "abcClass" | "isActive"
>;

/** Linha de movimentação já rotulada pelo contêiner (item/OS viram texto; os IDs seguem para os links). */
export type EstoqueMovementRow = {
  readonly id: string;
  readonly createdAt: string;
  readonly type: StockMovementType;
  readonly itemLabel: string;
  readonly quantidadeSinalizada: number;
  readonly unitCost: number | null;
  readonly workOrderLabel: string | null;
  readonly reason: string | null;
  readonly itemId?: string;
  readonly workOrderId?: string;
  readonly unit?: string | null;
};

/** Linha do ranking de consumo — espelho do DTO do servidor (GET /inventory-items/consumption-ranking). */
export type EstoqueRankingRow = {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly abcClass: "A" | "B" | "C";
  readonly consumedQuantity: number;
  readonly consumedValue: number;
  readonly position: number;
};

export type EstoqueViewModel = {
  readonly aba: EstoqueAba;
  readonly q: string;
  readonly podeCriar: boolean;
  readonly podeMover: boolean;
  readonly podeEditar: boolean;
  readonly podeContar: boolean;
  readonly carregando: boolean;
  readonly erro: string | null;
  readonly desatualizado: boolean;
  readonly ultimaAtualizacao: string | null;
  readonly kpis: {
    readonly ativos: number;
    readonly abaixoMin: number;
    readonly repor: number;
    readonly movimentosPeriodo: number;
  };
  readonly itens: readonly EstoqueItemRow[];
  readonly movimentos: readonly EstoqueMovementRow[];
  /** null = indisponível (degrada honestamente); [] = janela sem consumo (vazio honesto). */
  readonly ranking: readonly EstoqueRankingRow[] | null;
  readonly rankingCarregando: boolean;
  /** Aba Contagem: o contêiner dono dos hooks de contagem cíclica entrega o nó pronto (padrão 08a). */
  readonly contagensNode: ReactNode;
  readonly abaixoMinOnly: boolean;
  readonly needsReorderOnly: boolean;
  readonly busyId: string | null;
  readonly onAba: (aba: EstoqueAba) => void;
  readonly onSearch: (q: string) => void;
  readonly onTentarNovamente: () => void;
  readonly onNovoItem: () => void;
  readonly onRegistrarMovimento: () => void;
  readonly onEditarItem: (itemId: string) => void;
  readonly onToggleAtivo: (itemId: string) => void;
  readonly onRecalcularAbc: () => void;
  readonly onToggleBelowMin: () => void;
  readonly onToggleNeedsReorder: () => void;
  /** Liga/desliga o filtro da lista pelo SKU da linha do ranking (toggle — o contêiner decide). */
  readonly onFiltrarRanking: (sku: string) => void;
  // ── Extensões opcionais: o contrato T-08B-03 não as usa; o contêiner real alimenta. ──
  /** O servidor recusou o ranking a quem não vê a empresa inteira. */
  readonly rankingNegado?: boolean;
  /** Ausente = segue `podeEditar`. */
  readonly podeRecalcularAbc?: boolean;
  readonly movimentosCarregando?: boolean;
  readonly itensTotal?: number;
  readonly movimentosTotal?: number;
  readonly sucesso?: string | null;
  readonly onDispensarSucesso?: () => void;
  readonly acaoErro?: string | null;
  readonly abcErro?: string | null;
  readonly kpiDetails?: Readonly<Record<InventoryKpiKey, KpiDetail>> | null;
};

// Tokens visuais herdados da tela aprovada (casca sc_estoque) — os mesmos nas 3 aparências.
const mono = "'JetBrains Mono', monospace";
const POSITIVE_QTY_COLOR = "var(--color-status-success)";
const NEGATIVE_QTY_COLOR = "var(--color-status-danger)";

const headerStyle: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  marginBottom: 16,
  paddingBottom: 16,
  borderBottom: "1px solid var(--surface-panel-muted)",
  flexWrap: "wrap",
  gap: 12,
};
const titleStyle: CSSProperties = { fontSize: 20, fontWeight: 800, letterSpacing: "-.3px" };
const subtitleStyle: CSSProperties = { fontSize: 13, color: "var(--color-status-draft)", marginTop: 3, fontWeight: 500 };
const headerActionsStyle: CSSProperties = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" };
const tabBarStyle: CSSProperties = { display: "flex", gap: 2, background: "var(--surface-panel-muted)", borderRadius: 10, padding: 4, marginBottom: 18, overflowX: "auto", flexWrap: "nowrap", width: "fit-content" };
const statGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, marginBottom: 16 };
const statCardStyle: CSSProperties = { background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 13, padding: 16 };
const statValueStyle: CSSProperties = { fontSize: 22, fontWeight: 800, color: "var(--text-strong)", letterSpacing: "-.4px", marginBottom: 2, fontVariantNumeric: "tabular-nums" };
const statLabelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: "var(--color-status-audit)" };
const chipRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap", justifyContent: "space-between", marginBottom: 14 };
const statusRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterGroupStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const filterFieldStyle: CSSProperties = { minWidth: 200 };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const alertSectionStyle: CSSProperties = { marginBottom: 14 };
const sectionStyle: CSSProperties = { marginBottom: 16 };
const successBannerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  marginBottom: 14,
  padding: "11px 14px",
  borderRadius: 12,
  background: "var(--ps-ok-fundo)",
  border: "1px solid var(--ps-ok-borda)",
  color: "var(--ps-ok)",
  fontSize: 13,
  fontWeight: 600,
};
const rankingListStyle: CSSProperties = { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 };
const rankingPosStyle: CSSProperties = { fontSize: 12, fontWeight: 800, color: "var(--color-status-draft)", width: 30, flexShrink: 0, fontVariantNumeric: "tabular-nums" };
const rankingMainStyle: CSSProperties = { flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13 };
const rankingNumStyle: CSSProperties = { fontSize: 12.5, fontWeight: 700, color: "var(--text-strong)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
const minibarTrackStyle: CSSProperties = { flexBasis: "100%", height: 4, borderRadius: 99, background: "var(--border-subtle)", overflow: "hidden" };
const minibarFillStyle: CSSProperties = { display: "block", height: "100%", borderRadius: 99, background: "var(--color-status-info)" };
const itemCardGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 12 };
const itemCardStyle: CSSProperties = { background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 13, padding: 14, display: "flex", flexDirection: "column", gap: 8 };
const clearButtonStyle: CSSProperties = { border: "none", background: "transparent", cursor: "pointer", color: "inherit", display: "inline-flex", padding: 2 };

function tabButtonStyle(active: boolean): CSSProperties {
  return {
    padding: "6px 14px",
    border: "none",
    borderRadius: 7,
    fontSize: 12.5,
    fontWeight: 700,
    cursor: "pointer",
    fontFamily: "inherit",
    whiteSpace: "nowrap",
    background: active ? "var(--color-status-info)" : "transparent",
    color: active ? "var(--text-inverse)" : "var(--color-status-draft)",
  };
}

function rankingButtonStyle(active: boolean): CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    gap: 10,
    width: "100%",
    padding: "8px 10px",
    borderRadius: 10,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: 13,
    textAlign: "left",
    border: active ? "1px solid var(--color-status-info)" : "1px solid var(--border-subtle)",
    background: active ? "color-mix(in srgb, var(--color-status-info) 10%, var(--surface-panel))" : "var(--surface-panel)",
    color: "var(--text-strong)",
  };
}

const STATUS_TABS: readonly { value: InventoryStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

// ── Ranking de consumo ────────────────────────────────────────────────────────────────────────────────────────

function linhaRankingAtiva(ranking: readonly EstoqueRankingRow[] | null, q: string): EstoqueRankingRow | null {
  if (!ranking) return null;
  const needle = q.trim().toLowerCase();
  if (!needle) return null;
  return ranking.find((row) => row.sku.toLowerCase() === needle) ?? null;
}

/** O filtro ativo só vira chip quando casa (SKU, sem ligar para maiúsculas) com uma linha do ranking. */
export function chipFiltroRanking(ranking: readonly EstoqueRankingRow[] | null, q: string): string | null {
  const linha = linhaRankingAtiva(ranking, q);
  return linha ? `${linha.sku} · ${linha.name}` : null;
}

/**
 * Ranking de consumo (12 meses) — bloco clicável: um <button> de verdade por linha (teclado/foco equivalentes
 * de graça) que filtra a lista de itens pelo SKU. Sem ranking (null) ou carregando, NÃO há botão de filtro nem
 * chip; dinheiro é só `formatValor` do número do servidor. `variante="barras"` (aparência B) desenha a razão de
 * QUANTIDADE da linha contra o topo do ranking (matemática de exibição — nunca monetária).
 */
export function RankingConsumo({ model, variante = "lista" }: { readonly model: EstoqueViewModel; readonly variante?: "lista" | "barras" }) {
  const { ranking } = model;
  const carregando = model.rankingCarregando && (!ranking || ranking.length === 0);
  const filtro = linhaRankingAtiva(ranking, model.q);
  const topo = variante === "barras" && ranking && ranking.length > 0 ? Math.max(...ranking.map((row) => row.consumedQuantity)) : 0;

  return (
    <Card
      title="Ranking de consumo"
      action={
        filtro ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Chip tone="info">Filtro: {`${filtro.sku} · ${filtro.name}`}</Chip>
            <button type="button" aria-label="Limpar filtro do ranking" onClick={() => model.onFiltrarRanking(filtro.sku)} style={clearButtonStyle}>
              <X size={14} aria-hidden />
            </button>
          </span>
        ) : (
          <span style={mutedStyle}>últimos 12 meses</span>
        )
      }
    >
      {carregando ? (
        <>
          <p style={mutedStyle}>Carregando ranking…</p>
          <Skeleton lines={3} />
        </>
      ) : model.rankingNegado ? (
        <EmptyState title="Acesso não permitido" detail="O ranking mostra valores do estoque. Só quem vê a empresa inteira pode abrir." />
      ) : ranking == null ? (
        <EmptyState
          title="Ranking de consumo indisponível"
          detail="Não foi possível consultar o consumo dos últimos 12 meses agora. O restante da tela segue com os dados já carregados."
        />
      ) : ranking.length === 0 ? (
        <EmptyState
          title="Nenhum consumo nos últimos 12 meses"
          detail="Quando houver saídas ou consumos registrados, os itens que mais giraram aparecem aqui."
        />
      ) : (
        <ol style={rankingListStyle}>
          {ranking.map((row) => {
            const ativa = filtro?.id === row.id;
            return (
              <li key={row.id}>
                <button
                  type="button"
                  aria-pressed={ativa}
                  aria-label={`Filtrar itens por ${row.sku}`}
                  onClick={() => model.onFiltrarRanking(row.sku)}
                  style={rankingButtonStyle(ativa)}
                >
                  <span style={rankingPosStyle}>{row.position}º</span>
                  <span style={rankingMainStyle}>
                    <strong style={{ fontFamily: mono }}>{row.sku}</strong>
                    <span>{row.name}</span>
                    <Chip tone="default">{getAbcClassLabel(row.abcClass)}</Chip>
                    {variante === "barras" && topo > 0 ? (
                      <span style={minibarTrackStyle} aria-hidden="true">
                        <span style={{ ...minibarFillStyle, width: `${Math.round((row.consumedQuantity / topo) * 100)}%` }} />
                      </span>
                    ) : null}
                  </span>
                  <span style={rankingNumStyle}>{formatQuantity(row.consumedQuantity)}</span>
                  <span style={rankingNumStyle}>{formatValor(row.consumedValue)}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

// ── Cabeçalho / abas / estados / KPIs ─────────────────────────────────────────────────────────────────────────

function placeholderBusca(aba: EstoqueAba): string {
  return aba === "itens" ? "Buscar por SKU ou nome…" : aba === "movimentacoes" ? "Buscar por item, OS ou motivo…" : "Buscar por situação ou classe…";
}

export function EstoqueCabecalho({ model }: { readonly model: EstoqueViewModel }) {
  return (
    <div style={headerStyle}>
      <div>
        <h1 style={titleStyle}>Estoque</h1>
        <p style={subtitleStyle}>itens, saldos, custo médio e movimentações do estoque</p>
      </div>
      <div style={headerActionsStyle}>
        <SearchBar value={model.q} onChange={model.onSearch} placeholder={placeholderBusca(model.aba)} />
        {model.podeCriar ? (
          <Button type="button" variant="secondary" onClick={model.onNovoItem}>
            <Plus size={16} aria-hidden /> Novo item
          </Button>
        ) : null}
        {model.podeMover ? (
          <Button type="button" onClick={model.onRegistrarMovimento}>
            <Plus size={16} aria-hidden /> Movimento
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function EstoqueAbas({ model }: { readonly model: EstoqueViewModel }) {
  const abas: readonly { value: EstoqueAba; label: string }[] = [
    { value: "itens", label: "Itens" },
    { value: "movimentacoes", label: "Movimentações" },
    { value: "contagens", label: "Contagem" },
  ];
  return (
    <div style={tabBarStyle} role="tablist" aria-label="Seções do estoque">
      {abas.map((aba) => (
        <button
          key={aba.value}
          type="button"
          role="tab"
          aria-selected={model.aba === aba.value}
          style={tabButtonStyle(model.aba === aba.value)}
          onClick={() => model.onAba(aba.value)}
        >
          {aba.label}
        </button>
      ))}
    </div>
  );
}

/** Faixa de dados desatualizados + erro de carregamento + avisos de ação (tudo honesto, nada bloqueia a leitura). */
export function EstoqueEstados({ model }: { readonly model: EstoqueViewModel }) {
  return (
    <>
      {model.desatualizado ? (
        <div style={alertSectionStyle}>
          <StaleDataBanner lastUpdatedAt={model.ultimaAtualizacao} onRetry={model.onTentarNovamente} />
        </div>
      ) : null}

      {model.erro ? (
        <div style={alertSectionStyle}>
          <Alert title="Não foi possível carregar o estoque" tone="warning">
            {model.erro}{" "}
            <Button type="button" size="sm" variant="secondary" onClick={model.onTentarNovamente}>
              Tentar novamente
            </Button>
          </Alert>
        </div>
      ) : null}

      {model.acaoErro ? (
        <div style={alertSectionStyle}>
          <Alert title="Ação não concluída" tone="danger">
            {model.acaoErro}
          </Alert>
        </div>
      ) : null}

      {model.sucesso ? (
        <div style={successBannerStyle} role="status" aria-live="polite">
          <CheckCircle2 size={18} aria-hidden style={{ flexShrink: 0 }} />
          <span style={{ flex: 1 }}>{model.sucesso}</span>
          {model.onDispensarSucesso ? (
            <button type="button" aria-label="Dispensar aviso" onClick={model.onDispensarSucesso} style={clearButtonStyle}>
              <X size={16} aria-hidden />
            </button>
          ) : null}
        </div>
      ) : null}

      {model.abcErro ? (
        <div style={alertSectionStyle}>
          <Alert title="Não foi possível recalcular o ABC" tone="danger">
            {model.abcErro}
          </Alert>
        </div>
      ) : null}
    </>
  );
}

function StatCard({
  icon,
  iconBg,
  iconColor,
  value,
  label,
  tag,
  tagBg,
  tagColor,
}: {
  readonly icon: ReactNode;
  readonly iconBg: string;
  readonly iconColor: string;
  readonly value: string;
  readonly label: string;
  readonly tag: string;
  readonly tagBg: string;
  readonly tagColor: string;
}) {
  return (
    <div style={statCardStyle}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
        <div style={{ width: 32, height: 32, borderRadius: 8, background: iconBg, display: "flex", alignItems: "center", justifyContent: "center", color: iconColor }}>
          {icon}
        </div>
        <span style={{ fontSize: 10.5, fontWeight: 700, padding: "3px 8px", borderRadius: 99, background: tagBg, color: tagColor }}>{tag}</span>
      </div>
      <div style={statValueStyle}>{value}</div>
      <div style={statLabelStyle}>{label}</div>
    </div>
  );
}

/** KPIs de contagem — cartões clicáveis (pop-up de detalhe) quando o contêiner manda os detalhes. */
export function EstoqueKpis({ model }: { readonly model: EstoqueViewModel }) {
  const { kpis } = model;
  const movimentosTag =
    model.movimentosTotal != null && model.movimentosTotal > model.movimentos.length
      ? `de ${model.movimentosTotal.toLocaleString("pt-BR")}`
      : "Janela carregada";
  const cartoes: readonly { chave: InventoryKpiKey; node: ReactNode }[] = [
    {
      chave: "activeItems",
      node: (
        <StatCard
          icon={<Package size={16} aria-hidden />}
          iconBg="color-mix(in srgb, var(--color-status-info) 10%, var(--surface-panel))"
          iconColor="var(--color-status-info)"
          value={kpis.ativos.toLocaleString("pt-BR")}
          label="Itens ativos"
          tag={`${model.itens.length.toLocaleString("pt-BR")} na janela`}
          tagBg="color-mix(in srgb, var(--color-status-info) 10%, var(--surface-panel))"
          tagColor="var(--color-status-info)"
        />
      ),
    },
    {
      chave: "belowMin",
      node: (
        <StatCard
          icon={<AlertTriangle size={16} aria-hidden />}
          iconBg="var(--ps-aviso-fundo)"
          iconColor="var(--color-status-warning)"
          value={kpis.abaixoMin.toLocaleString("pt-BR")}
          label="Abaixo do mínimo"
          tag={kpis.abaixoMin > 0 ? "Atenção" : "OK"}
          tagBg={kpis.abaixoMin > 0 ? "var(--ps-aviso-fundo)" : "var(--ps-ok-fundo)"}
          tagColor={kpis.abaixoMin > 0 ? "var(--color-status-warning)" : "var(--color-status-success)"}
        />
      ),
    },
    {
      chave: "needsReorder",
      node: (
        <StatCard
          icon={<ShoppingCart size={16} aria-hidden />}
          iconBg="var(--ps-perigo-fundo)"
          iconColor="var(--color-status-danger)"
          value={kpis.repor.toLocaleString("pt-BR")}
          label="Precisam repor"
          tag={kpis.repor > 0 ? "Repor" : "OK"}
          tagBg={kpis.repor > 0 ? "var(--ps-perigo-fundo)" : "var(--ps-ok-fundo)"}
          tagColor={kpis.repor > 0 ? "var(--color-status-danger)" : "var(--color-status-success)"}
        />
      ),
    },
    {
      chave: "movements",
      node: (
        <StatCard
          icon={<ArrowLeftRight size={16} aria-hidden />}
          iconBg="color-mix(in srgb, var(--color-status-pending) 10%, var(--surface-panel))"
          iconColor="var(--color-status-pending)"
          value={kpis.movimentosPeriodo.toLocaleString("pt-BR")}
          label="Movimentações no período"
          tag={movimentosTag}
          tagBg="color-mix(in srgb, var(--color-status-pending) 10%, var(--surface-panel))"
          tagColor="var(--color-status-pending)"
        />
      ),
    },
  ];
  return (
    <div style={statGridStyle}>
      {cartoes.map(({ chave, node }) => {
        const detail = model.kpiDetails?.[chave];
        return detail ? (
          <ClickableKpiCard key={chave} detail={detail}>
            {node}
          </ClickableKpiCard>
        ) : (
          <Fragment key={chave}>{node}</Fragment>
        );
      })}
    </div>
  );
}

// ── Aba Itens ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Espelho de exibição do filtro do adaptador sobre a linha já recortada para a view (mesma semântica). */
function filtrarItens(
  rows: readonly EstoqueItemRow[],
  search: string,
  status: InventoryStatusFilter,
  belowMinOnly: boolean,
  needsReorderOnly: boolean,
): EstoqueItemRow[] {
  const needle = search.trim().toLowerCase();
  return rows.filter((item) => {
    if (status === "active" && !item.isActive) return false;
    if (status === "inactive" && item.isActive) return false;
    if (belowMinOnly && !item.belowMin) return false;
    if (needsReorderOnly && !item.needsReorder) return false;
    if (!needle) return true;
    return [
      item.sku,
      item.name,
      item.unit,
      getAbcClassLabel(item.abcClass),
      getReplenishmentLabel(item.belowMin),
      item.needsReorder ? getReorderChipLabel() : "",
    ]
      .filter(Boolean)
      .some((value) => String(value).trim().toLowerCase().includes(needle));
  });
}

/**
 * Itens de estoque — tabela densa (A/B) ou grade de cartões (C, `variante="cartoes"`). A busca vem do modelo
 * (URL no contêiner); situação/ordenação/página seguem na URL via dense-list.
 */
export function EstoqueItens({ model, variante = "tabela" }: { readonly model: EstoqueViewModel; readonly variante?: "tabela" | "cartoes" }) {
  const columns: DenseColumn<EstoqueItemRow>[] = [
    {
      key: "sku",
      header: "SKU",
      sortable: true,
      sortValue: (item) => item.sku,
      render: (item) => (
        <Link to={`/inventory/${item.id}`} aria-label={`Abrir detalhe do item ${item.sku}`} style={{ fontFamily: mono }}>
          <strong>{item.sku}</strong>
        </Link>
      ),
    },
    { key: "name", header: "Nome", sortable: true, sortValue: (item) => item.name, render: (item) => item.name },
    { key: "unit", header: "Unidade", render: (item) => item.unit },
    {
      key: "saldo",
      header: "Saldo",
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (item) => item.saldo,
      render: (item) => <strong>{formatQuantity(item.saldo)}</strong>,
    },
    {
      key: "minMax",
      header: "Mín/Máx",
      align: "right",
      tabular: true,
      render: (item) => `${formatQuantity(item.minQuantity)} / ${item.maxQuantity != null ? formatQuantity(item.maxQuantity) : "—"}`,
    },
    {
      // F7b — ponto de pedido (R7.5) + chip "Repor" (sugestão, sem automatizar compra).
      key: "reorderPoint",
      header: "Ponto de pedido",
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (item) => item.reorderPoint,
      render: (item) => (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, justifyContent: "flex-end" }}>
          <span>{formatReorderPoint(item.reorderPoint)}</span>
          {item.needsReorder ? <Chip tone={getReorderChipTone()}>{getReorderChipLabel()}</Chip> : null}
        </span>
      ),
    },
    {
      key: "avgCost",
      header: "Custo médio",
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (item) => item.avgCost,
      render: (item) => formatValor(item.avgCost),
    },
    {
      key: "abcClass",
      header: "Classe ABC",
      sortable: true,
      sortValue: (item) => item.abcClass ?? "",
      render: (item) => <Chip tone="default">{getAbcClassLabel(item.abcClass)}</Chip>,
    },
    {
      key: "replenishment",
      header: "Situação de reposição",
      sortable: true,
      sortValue: (item) => (item.belowMin ? 0 : 1),
      render: (item) => <Chip tone={getReplenishmentTone(item.belowMin)}>{getReplenishmentLabel(item.belowMin)}</Chip>,
    },
    {
      key: "active",
      header: "Situação",
      sortable: true,
      sortValue: (item) => (item.isActive ? 0 : 1),
      render: (item) => <Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativo" : "Inativo"}</Chip>,
    },
    {
      key: "actions",
      header: "Ações",
      render: (item) => (
        <div className="work-orders-row-actions">
          {model.podeEditar ? (
            <>
              <Button type="button" size="sm" variant="secondary" aria-label={`Editar item ${item.sku}`} onClick={() => model.onEditarItem(item.id)}>
                <Pencil size={14} aria-hidden /> Editar
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={model.busyId === item.id}
                aria-label={`${item.isActive ? "Desativar" : "Reativar"} o item ${item.sku}`}
                onClick={() => model.onToggleAtivo(item.id)}
              >
                {item.isActive ? <Archive size={14} aria-hidden /> : <ArchiveRestore size={14} aria-hidden />}
                {item.isActive ? "Desativar" : "Reativar"}
              </Button>
            </>
          ) : (
            <span style={mutedStyle}>—</span>
          )}
        </div>
      ),
    },
  ];

  const denseFilter = useCallback(
    (rows: readonly EstoqueItemRow[], base: { search: string; isActive: InventoryStatusFilter }) =>
      filtrarItens(rows, model.q || base.search, base.isActive, model.abaixoMinOnly, model.needsReorderOnly),
    [model.q, model.abaixoMinOnly, model.needsReorderOnly],
  );

  const dense = useDenseList<EstoqueItemRow>({ items: model.itens, columns, filter: denseFilter, defaultSort: { key: "sku", dir: "asc" } });
  const itensTotal = model.itensTotal ?? model.itens.length;

  return (
    <>
      <div style={chipRowStyle}>
        <div style={statusRowStyle} role="group" aria-label="Filtrar itens por situação">
          {STATUS_TABS.map((statusTab) => (
            <Button
              key={statusTab.value}
              type="button"
              size="sm"
              variant={dense.status === statusTab.value ? "primary" : "ghost"}
              aria-pressed={dense.status === statusTab.value}
              onClick={() => dense.setStatus(statusTab.value)}
            >
              {statusTab.label}
            </Button>
          ))}
        </div>
        <div style={statusRowStyle}>
          <Button type="button" size="sm" variant={model.abaixoMinOnly ? "primary" : "ghost"} aria-pressed={model.abaixoMinOnly} onClick={model.onToggleBelowMin}>
            <AlertTriangle size={14} aria-hidden /> Abaixo do mínimo
          </Button>
          <Button type="button" size="sm" variant={model.needsReorderOnly ? "primary" : "ghost"} aria-pressed={model.needsReorderOnly} onClick={model.onToggleNeedsReorder}>
            <ShoppingCart size={14} aria-hidden /> Precisa repor
          </Button>
          {model.podeRecalcularAbc ?? model.podeEditar ? (
            <Button type="button" size="sm" variant="secondary" onClick={model.onRecalcularAbc}>
              <Layers size={14} aria-hidden /> Recalcular ABC
            </Button>
          ) : null}
        </div>
      </div>

      <Card
        title="Itens de estoque"
        action={
          <span style={countStyle}>
            {dense.total} item(ns)
            {itensTotal > model.itens.length ? ` · janela: primeiros ${model.itens.length} de ${itensTotal}` : ""}
          </span>
        }
      >
        {model.carregando && model.itens.length === 0 ? <Skeleton lines={5} /> : null}

        {!model.carregando && !model.erro && dense.total === 0 ? (
          <EmptyState
            title="Nenhum item encontrado"
            detail={
              dense.hasActiveFilters || model.abaixoMinOnly || model.needsReorderOnly
                ? "Ajuste a busca, a situação ou os filtros de reposição para encontrar itens."
                : "Cadastre o primeiro item para controlar saldo, custo médio e reposição."
            }
          />
        ) : null}

        {!model.erro && dense.total > 0 ? (
          <>
            {variante === "cartoes" ? (
              <div style={itemCardGridStyle}>
                {dense.visibleItems.map((item) => (
                  <div key={item.id} style={itemCardStyle}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <Link to={`/inventory/${item.id}`} aria-label={`Abrir detalhe do item ${item.sku}`} style={{ fontFamily: mono }}>
                        <strong>{item.sku}</strong>
                      </Link>
                      <Chip tone="default">{getAbcClassLabel(item.abcClass)}</Chip>
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{item.name}</div>
                    <div style={statValueStyle}>{formatQuantity(item.saldo, item.unit)}</div>
                    <div style={mutedStyle}>
                      Mín/máx {formatQuantity(item.minQuantity)} / {item.maxQuantity != null ? formatQuantity(item.maxQuantity) : "—"} · pedido{" "}
                      {formatReorderPoint(item.reorderPoint)} · custo médio {formatValor(item.avgCost)}
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <Chip tone={getReplenishmentTone(item.belowMin)}>{getReplenishmentLabel(item.belowMin)}</Chip>
                      {item.needsReorder ? <Chip tone={getReorderChipTone()}>{getReorderChipLabel()}</Chip> : null}
                      <Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativo" : "Inativo"}</Chip>
                    </div>
                    {model.podeEditar ? (
                      <div className="work-orders-row-actions">
                        <Button type="button" size="sm" variant="secondary" aria-label={`Editar item ${item.sku}`} onClick={() => model.onEditarItem(item.id)}>
                          <Pencil size={14} aria-hidden /> Editar
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={model.busyId === item.id}
                          aria-label={`${item.isActive ? "Desativar" : "Reativar"} o item ${item.sku}`}
                          onClick={() => model.onToggleAtivo(item.id)}
                        >
                          {item.isActive ? <Archive size={14} aria-hidden /> : <ArchiveRestore size={14} aria-hidden />}
                          {item.isActive ? "Desativar" : "Reativar"}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <DenseTable rows={dense.visibleItems} keyForRow={(item) => item.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} />
            )}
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
        ) : null}
      </Card>
    </>
  );
}

// ── Aba Movimentações (imutáveis — sem coluna de ações) ───────────────────────────────────────────────────────

/** Filtros Item/Tipo vivem na URL (como antes); as linhas já chegam rotuladas pelo contêiner. */
export function EstoqueMovimentos({ model }: { readonly model: EstoqueViewModel }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const itemFilter = searchParams.get("item") ?? "";
  const tipoParam = searchParams.get("tipo");
  const typeFilter = isStockMovementType(tipoParam) ? tipoParam : undefined;

  const setFilterParam = useCallback(
    (key: "item" | "tipo", value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value) next.set(key, value);
      else next.delete(key);
      next.delete("page");
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const columns: DenseColumn<EstoqueMovementRow>[] = [
    {
      key: "createdAt",
      header: "Data",
      sortable: true,
      tabular: true,
      sortValue: (movement) => Date.parse(movement.createdAt) || null,
      render: (movement) => formatMovementDateTime(movement.createdAt),
    },
    {
      key: "type",
      header: "Tipo",
      sortable: true,
      sortValue: (movement) => getMovementTypeLabel(movement.type),
      render: (movement) => <Chip tone={getMovementTypeTone(movement.type)}>{getMovementTypeLabel(movement.type)}</Chip>,
    },
    {
      key: "item",
      header: "Item",
      sortable: true,
      sortValue: (movement) => movement.itemLabel,
      render: (movement) =>
        movement.itemId ? (
          <Link to={`/inventory/${movement.itemId}`} aria-label={`Abrir detalhe do item ${movement.itemLabel}`}>
            <strong>{movement.itemLabel}</strong>
          </Link>
        ) : (
          <strong>{movement.itemLabel}</strong>
        ),
    },
    {
      key: "quantidade",
      header: "Quantidade",
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (movement) => movement.quantidadeSinalizada,
      render: (movement) => (
        // Sinal SEMPRE textual (+ credita / − debita), com cor de reforço.
        <strong style={{ color: movement.quantidadeSinalizada >= 0 ? POSITIVE_QTY_COLOR : NEGATIVE_QTY_COLOR }}>
          {formatSignedQuantity(movement.quantidadeSinalizada, movement.unit ?? undefined)}
        </strong>
      ),
    },
    {
      key: "unitCost",
      header: "Custo unit.",
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (movement) => movement.unitCost,
      render: (movement) => formatValor(movement.unitCost),
    },
    {
      key: "workOrder",
      header: "OS",
      sortable: true,
      sortValue: (movement) => movement.workOrderLabel ?? "",
      render: (movement) =>
        movement.workOrderId ? (
          <Link to={`/work-orders/${movement.workOrderId}`} aria-label={`Abrir OS ${movement.workOrderLabel ?? movement.workOrderId}`}>
            {movement.workOrderLabel ?? "Abrir OS"}
          </Link>
        ) : (
          <span style={mutedStyle}>—</span>
        ),
    },
    { key: "reason", header: "Motivo", render: (movement) => (movement.reason ? movement.reason : <span style={mutedStyle}>—</span>) },
  ];

  const denseFilter = useCallback(
    (rows: readonly EstoqueMovementRow[], base: { search: string; isActive: InventoryStatusFilter }) => {
      const needle = (model.q || base.search).trim().toLowerCase();
      return rows.filter((movement) => {
        if (typeFilter && movement.type !== typeFilter) return false;
        if (itemFilter && movement.itemId !== itemFilter) return false;
        if (!needle) return true;
        return [movement.itemLabel, movement.workOrderLabel ?? "", movement.reason ?? "", getMovementTypeLabel(movement.type)]
          .filter(Boolean)
          .some((value) => value.trim().toLowerCase().includes(needle));
      });
    },
    [typeFilter, itemFilter, model.q],
  );

  const dense = useDenseList<EstoqueMovementRow>({ items: model.movimentos, columns, filter: denseFilter, defaultSort: { key: "createdAt", dir: "desc" } });
  const movimentosTotal = model.movimentosTotal ?? model.movimentos.length;
  const carregando = model.movimentosCarregando ?? false;
  const hasExtraFilters = Boolean(typeFilter) || Boolean(itemFilter);

  return (
    <>
      <div style={chipRowStyle}>
        <div style={filterGroupStyle}>
          <div style={filterFieldStyle}>
            <Select label="Item" value={itemFilter} onChange={(event) => setFilterParam("item", event.target.value)}>
              <option value="">Todos os itens</option>
              {model.itens.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.sku} — {item.name}
                </option>
              ))}
            </Select>
          </div>
          <div style={filterFieldStyle}>
            <Select label="Tipo" value={typeFilter ?? ""} onChange={(event) => setFilterParam("tipo", event.target.value)}>
              <option value="">Todos os tipos</option>
              {STOCK_MOVEMENT_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <span style={mutedStyle}>Movimentações são definitivas — correções entram como ajuste.</span>
      </div>

      <Card
        title="Movimentações"
        action={
          <span style={countStyle}>
            {dense.total} movimento(s)
            {movimentosTotal > model.movimentos.length ? ` · janela: primeiros ${model.movimentos.length} de ${movimentosTotal}` : ""}
          </span>
        }
      >
        {carregando && model.movimentos.length === 0 ? <Skeleton lines={5} /> : null}

        {!carregando && !model.erro && dense.total === 0 ? (
          <EmptyState
            title="Nenhuma movimentação encontrada"
            detail={
              dense.hasActiveFilters || hasExtraFilters
                ? "Ajuste a busca, o item ou o tipo para encontrar movimentações."
                : "Registre o primeiro movimento (entrada, saída, consumo ou ajuste) pelo botão Movimento."
            }
          />
        ) : null}

        {!model.erro && dense.total > 0 ? (
          <>
            <DenseTable rows={dense.visibleItems} keyForRow={(movement) => movement.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} />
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
        ) : null}
      </Card>
    </>
  );
}

// ── Conteúdo da aba ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * Troca de aba: itens (tabela ou cartões), movimentações ou o nó de contagens do contêiner. Sem permissão de
 * contagem, o vazio honesto atual. (Componente sem hooks próprios — cada seção monta os seus.)
 */
export function EstoqueConteudo({ model, itensVariante = "tabela" }: { readonly model: EstoqueViewModel; readonly itensVariante?: "tabela" | "cartoes" }) {
  if (model.aba === "movimentacoes") return <EstoqueMovimentos model={model} />;
  if (model.aba === "contagens") {
    if (model.contagensNode != null) return <>{model.contagensNode}</>;
    if (model.podeContar) return null;
    return (
      <Card title="Contagem cíclica">
        <EmptyState
          title="Sem acesso à contagem cíclica"
          detail="Seu perfil não tem permissão para consultar as contagens cíclicas desta organização."
        />
      </Card>
    );
  }
  return <EstoqueItens model={model} variante={itensVariante} />;
}

export const estoqueSectionStyle = sectionStyle;
