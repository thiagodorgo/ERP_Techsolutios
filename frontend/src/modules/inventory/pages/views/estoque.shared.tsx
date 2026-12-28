import { AlertTriangle, Archive, ArchiveRestore, ArrowLeftRight, CheckCircle2, Layers, Package, Pencil, Plus, ShoppingCart, X } from "lucide-react";
import { Fragment, useCallback, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, SearchBar, Select, Skeleton } from "../../../../components/ui";
import {
  STOCK_MOVEMENT_TYPE_OPTIONS,
  formatMovementDateTime,
  formatQuantity,
  formatReorderPoint,
  formatSignedQuantity,
  formatValor,
  getAbcClassLabel,
  getCustodyTypeLabel,
  getItemTypeLabel,
  getMovementTypeLabel,
  getMovementTypeTone,
  getReorderChipLabel,
  getReorderChipTone,
  getReplenishmentLabel,
  getReplenishmentTone,
  isStockMovementType,
} from "../../inventory.adapter";
import type { InventoryItem, InventoryStatusFilter, StockMovement, StockMovementType } from "../../inventory.types";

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
> &
  Partial<Pick<InventoryItem, "leadTimeDays" | "safetyStock" | "itemType" | "isFuel" | "purchasePrice" | "salePrice" | "description" | "createdAt" | "updatedAt">>;

/** Cartão ligado na lista de itens: só recorta a janela já carregada. */
export type EstoqueFiltroCartao = "ativos" | "abaixoMin" | "repor";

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
  readonly custodyLabel?: string;
  readonly vehicleLabel?: string | null;
  readonly estorno?: boolean;
};

/** Movimentação do servidor → linha rotulada (item, OS e viatura viram texto), igual na lista e no detalhe do item. */
export function rotularMovimento(
  movement: StockMovement,
  item: Pick<InventoryItem, "sku" | "name" | "unit"> | undefined,
  workOrderById: ReadonlyMap<string, { readonly code: string }>,
  vehicleById: ReadonlyMap<string, { readonly plate: string }>,
): EstoqueMovementRow {
  const vehicleId = movement.vehicleId ?? movement.custodyVehicleId;
  return {
    id: movement.id,
    createdAt: movement.createdAt,
    type: movement.type,
    itemLabel: item ? `${item.sku} · ${item.name}` : "Item fora desta lista",
    quantidadeSinalizada: movement.quantidadeSinalizada,
    unitCost: movement.unitCost,
    workOrderLabel: movement.workOrderId ? workOrderById.get(movement.workOrderId)?.code ?? "OS registrada" : null,
    reason: movement.reason,
    itemId: movement.itemId,
    workOrderId: movement.workOrderId ?? undefined,
    unit: item?.unit ?? null,
    custodyLabel: getCustodyTypeLabel(movement.custodyType),
    vehicleLabel: vehicleId ? vehicleById.get(vehicleId)?.plate ?? "Viatura não identificada" : null,
    estorno: movement.reversesMovementId !== null,
  };
}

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
  /** Sem leitura (erro ou primeira carga): o cartão mostra "—", nunca zero. */
  readonly itensSemDado?: boolean;
  readonly movimentosSemDado?: boolean;
  /** O servidor recusou as movimentações (401/403). */
  readonly movimentosRecusados?: boolean;
  readonly filtroCartao?: EstoqueFiltroCartao | null;
  readonly onFiltroCartao?: (filtro: EstoqueFiltroCartao | null) => void;
  /** Item com o detalhe aberto (um por vez). */
  readonly itemAberto?: string | null;
  readonly onAbrirItem?: (itemId: string | null) => void;
};

// Tokens visuais herdados da tela aprovada (casca sc_estoque) — os mesmos nas 3 aparências.
const mono = "var(--font-mono)";
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const POSITIVE_QTY_COLOR = "var(--color-status-success)";
const NEGATIVE_QTY_COLOR = "var(--color-status-danger)";

const chipRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap", justifyContent: "space-between", marginBottom: 14 };
const statusRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterGroupStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const filterFieldStyle: CSSProperties = { minWidth: 200 };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const sectionStyle: CSSProperties = { minWidth: 0 };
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
const itemCardGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 12 };
const itemCardStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 8, textAlign: "left", minWidth: 0 };
const statValueStyle: CSSProperties = { fontSize: 22, fontWeight: 800, color: "var(--text-strong)", fontVariantNumeric: "tabular-nums" };
const clearButtonStyle: CSSProperties = { border: "none", background: "transparent", cursor: "pointer", color: "inherit", display: "inline-flex", padding: 2 };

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
 * Ranking de consumo (12 meses) — as barras da biblioteca: cada linha é um botão que filtra a lista de itens pelo SKU.
 * Sem ranking (null) ou carregando, NÃO há botão de filtro nem chip; dinheiro é só `formatValor` do número do servidor
 * e a barra desenha a QUANTIDADE (nunca conta de dinheiro).
 */
export function RankingConsumo({ model }: { readonly model: EstoqueViewModel }) {
  const { ranking } = model;
  const carregando = model.rankingCarregando && (!ranking || ranking.length === 0);

  return (
    <Card title="Ranking de consumo" action={<span style={mutedStyle}>últimos 12 meses</span>}>
      {carregando ? (
        <>
          <p style={mutedStyle}>Carregando ranking…</p>
          <Skeleton lines={3} />
        </>
      ) : model.rankingNegado ? (
        <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="O ranking mostra valores do estoque. Só quem vê a empresa inteira pode abrir." />
      ) : ranking == null ? (
        <StatePanel
          tone="error"
          embedded
          title="Ranking de consumo indisponível"
          detail="Não foi possível consultar o consumo dos últimos 12 meses agora. O restante da tela segue com os dados já carregados."
        />
      ) : ranking.length === 0 ? (
        <StatePanel
          tone="empty"
          embedded
          title="Nenhum consumo nos últimos 12 meses"
          detail="Quando houver saídas ou consumos registrados, os itens que mais giraram aparecem aqui."
        />
      ) : (
        <ProportionBars
          ariaLabel="Ranking de consumo"
          pressedKey={linhaRankingAtiva(ranking, model.q)?.sku ?? null}
          onSelect={model.onFiltrarRanking}
          items={ranking.map((row) => {
            const valores = `${formatQuantity(row.consumedQuantity)} · ${formatValor(row.consumedValue)}`;
            return {
              key: row.sku,
              label: `${row.position}º ${row.sku} · ${row.name}`,
              value: row.consumedQuantity,
              displayValue: valores,
              color: "var(--color-status-info)",
              ariaLabel: `Filtrar itens por ${row.sku}: ${row.name}, classe ${getAbcClassLabel(row.abcClass)}, ${valores}`,
              title: `${row.sku} · ${row.name} · classe ${getAbcClassLabel(row.abcClass)}: ${valores}`,
            };
          })}
        />
      )}
    </Card>
  );
}

const CARTAO_LABEL: Readonly<Record<EstoqueFiltroCartao, string>> = { ativos: "Itens ativos", abaixoMin: "Abaixo do mínimo", repor: "Precisam repor" };

/** O filtro ligado por um cartão ou por uma linha do ranking, com o mesmo chip, acima da lista. */
export function EstoqueFiltro({ model }: { readonly model: EstoqueViewModel }) {
  if (model.filtroCartao) return <FilterChip label={CARTAO_LABEL[model.filtroCartao]} onClear={() => model.onFiltroCartao?.(null)} />;
  return <FilterChip label={chipFiltroRanking(model.ranking, model.q)} onClear={() => model.onSearch("")} />;
}

// ── Cabeçalho / abas / estados / KPIs ─────────────────────────────────────────────────────────────────────────

function placeholderBusca(aba: EstoqueAba): string {
  return aba === "itens" ? "Buscar por SKU ou nome…" : aba === "movimentacoes" ? "Buscar por item, OS ou motivo…" : "Buscar por situação ou classe…";
}

/** Sem `model` (acesso não permitido), só o título: nenhuma busca nem ação. */
export function EstoqueCabecalho({ model }: { readonly model?: EstoqueViewModel }) {
  return (
    <PageHeader
      kicker="Gestão"
      title="Estoque"
      subtitle="itens, saldos, custo médio e movimentações do estoque"
      actions={
        model ? (
          <>
            <SearchBar value={model.q} onChange={model.onSearch} placeholder={placeholderBusca(model.aba)} />
            {model.podeCriar ? (
              <button type="button" className="pat-btn" onClick={model.onNovoItem}>
                <Plus size={15} aria-hidden /> Novo item
              </button>
            ) : null}
            {model.podeMover ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={model.onRegistrarMovimento}>
                <Plus size={15} aria-hidden /> Movimento
              </button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

export function EstoqueAbas({ model }: { readonly model: EstoqueViewModel }) {
  const abas: readonly { value: EstoqueAba; label: string }[] = [
    { value: "itens", label: "Itens" },
    { value: "movimentacoes", label: "Movimentações" },
    { value: "contagens", label: "Contagem" },
  ];
  return (
    <div className="pat-os-tabs" role="tablist" aria-label="Seções do estoque">
      {abas.map((aba) => (
        <button
          key={aba.value}
          type="button"
          role="tab"
          aria-selected={model.aba === aba.value}
          className={model.aba === aba.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
          onClick={() => model.onAba(aba.value)}
        >
          {aba.label}
        </button>
      ))}
    </div>
  );
}

/** Faixa de dados desatualizados e avisos de ação. O erro de carregamento aparece no lugar da lista. */
export function EstoqueEstados({ model }: { readonly model: EstoqueViewModel }) {
  return (
    <>
      {model.desatualizado ? <StaleDataBanner lastUpdatedAt={model.ultimaAtualizacao} onRetry={model.onTentarNovamente} /> : null}

      {model.acaoErro ? (
        <Alert title="Ação não concluída" tone="danger">
          {model.acaoErro}
        </Alert>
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
        <Alert title="Não foi possível recalcular o ABC" tone="danger">
          {model.abcErro}
        </Alert>
      ) : null}
    </>
  );
}

/** Indicadores da janela carregada: os três de itens filtram a lista; o de movimentações abre a lista delas. */
export function EstoqueKpis({ model }: { readonly model: EstoqueViewModel }) {
  const { kpis } = model;
  const itensCortados = (model.itensTotal ?? 0) > model.itens.length;
  const movimentosCortados = (model.movimentosTotal ?? 0) > model.movimentos.length;
  const verMovimentos = model.aba === "movimentacoes";
  const cartoes = [
    { filtro: "ativos", icon: Package, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)", valor: kpis.ativos, hint: "podem ser movimentados" },
    { filtro: "abaixoMin", icon: AlertTriangle, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)", valor: kpis.abaixoMin, hint: "saldo menor que o mínimo" },
    { filtro: "repor", icon: ShoppingCart, iconBg: "var(--ps-perigo-fundo)", iconColor: "var(--ps-perigo)", valor: kpis.repor, hint: "no ponto de pedido" },
  ] as const;
  return (
    <div className="pat-kpi-row pat-kpi-row--4 pat-kpi-row--patios" aria-busy={model.carregando || undefined}>
      {cartoes.map((cartao) => {
        const pressed = model.filtroCartao === cartao.filtro;
        return (
          <KpiStatCard
            key={cartao.filtro}
            icon={cartao.icon}
            iconBg={cartao.iconBg}
            iconColor={cartao.iconColor}
            value={model.itensSemDado ? "—" : cartao.valor.toLocaleString("pt-BR")}
            label={CARTAO_LABEL[cartao.filtro]}
            hint={model.itensSemDado ? "sem dado agora" : itensCortados ? `nos primeiros ${model.itens.length}` : cartao.hint}
            pressed={pressed}
            border={pressed ? PRESSED_BORDER : undefined}
            tag={pressed ? PRESSED_TAG : undefined}
            onClick={() => model.onFiltroCartao?.(pressed ? null : cartao.filtro)}
          />
        );
      })}
      <KpiStatCard
        icon={ArrowLeftRight}
        iconBg="var(--surface-panel-muted)"
        iconColor="var(--color-status-pending)"
        value={model.movimentosSemDado ? "—" : kpis.movimentosPeriodo.toLocaleString("pt-BR")}
        label="Movimentações no período"
        hint={model.movimentosSemDado ? "sem dado agora" : movimentosCortados ? `nos primeiros ${model.movimentos.length}` : "todas as registradas"}
        pressed={verMovimentos}
        border={verMovimentos ? PRESSED_BORDER : undefined}
        tag={verMovimentos ? { ...PRESSED_TAG, label: "Lista aberta" } : undefined}
        onClick={() => model.onAba(verMovimentos ? "itens" : "movimentacoes")}
      />
    </div>
  );
}

// ── Aba Itens ─────────────────────────────────────────────────────────────────────────────────────────────────

function ErroDaLista({ titulo, model }: { readonly titulo: string; readonly model: EstoqueViewModel }) {
  return <StatePanel tone="error" embedded title={titulo} detail={model.erro} actions={<StatePanelAction label="Tentar novamente" onClick={model.onTentarNovamente} />} />;
}

/** Espelho de exibição do filtro do adaptador sobre a linha já recortada para a view (mesma semântica). */
function filtrarItens(
  rows: readonly EstoqueItemRow[],
  search: string,
  status: InventoryStatusFilter,
  belowMinOnly: boolean,
  needsReorderOnly: boolean,
  cartao: EstoqueFiltroCartao | null,
): EstoqueItemRow[] {
  const needle = search.trim().toLowerCase();
  return rows.filter((item) => {
    if (status === "active" && !item.isActive) return false;
    if (status === "inactive" && item.isActive) return false;
    if (belowMinOnly && !item.belowMin) return false;
    if (needsReorderOnly && !item.needsReorder) return false;
    if (cartao === "ativos" && !item.isActive) return false;
    if (cartao === "abaixoMin" && !item.belowMin) return false;
    if (cartao === "repor" && !item.needsReorder) return false;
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

/** O detalhe do item: todas as propriedades e as ações, cada uma com a condição de sempre. */
function ItemDetalhe({ item, model }: { readonly item: EstoqueItemRow; readonly model: EstoqueViewModel }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="SKU">{item.sku}</DetailProp>
          <DetailProp label="Nome">{item.name}</DetailProp>
          {item.itemType ? <DetailProp label="Tipo">{getItemTypeLabel(item.itemType)}</DetailProp> : null}
          {item.isFuel != null ? <DetailProp label="Combustível">{item.isFuel ? "Sim" : "Não"}</DetailProp> : null}
          <DetailProp label="Descrição">{item.description ?? "—"}</DetailProp>
          <DetailProp label="Classe ABC">{getAbcClassLabel(item.abcClass)}</DetailProp>
          <DetailProp label="Situação">
            <Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativo" : "Inativo"}</Chip>
          </DetailProp>
          <DetailProp label="Reposição">
            <Chip tone={getReplenishmentTone(item.belowMin)}>{getReplenishmentLabel(item.belowMin)}</Chip>
            {item.needsReorder ? (
              <>
                {" "}
                <Chip tone={getReorderChipTone()}>{getReorderChipLabel()}</Chip>
              </>
            ) : null}
          </DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Saldo">{formatQuantity(item.saldo, item.unit)}</DetailProp>
          <DetailProp label="Mínimo">{formatQuantity(item.minQuantity, item.unit)}</DetailProp>
          <DetailProp label="Máximo">{formatQuantity(item.maxQuantity, item.unit)}</DetailProp>
          <DetailProp label="Ponto de pedido">{formatReorderPoint(item.reorderPoint)}</DetailProp>
          <DetailProp label="Estoque de segurança">{formatQuantity(item.safetyStock, item.unit)}</DetailProp>
          <DetailProp label="Prazo de entrega">{item.leadTimeDays != null ? `${item.leadTimeDays} dia(s)` : "—"}</DetailProp>
          <DetailProp label="Custo médio">{formatValor(item.avgCost)}</DetailProp>
          <DetailProp label="Preço de compra">{formatValor(item.purchasePrice ?? null)}</DetailProp>
          <DetailProp label="Preço de venda">{formatValor(item.salePrice ?? null)}</DetailProp>
          {item.updatedAt ? <DetailProp label="Atualizado em">{formatMovementDateTime(item.updatedAt)}</DetailProp> : null}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        <Link className="pat-btn" to={`/inventory/${item.id}`} aria-label={`Abrir detalhe do item ${item.sku}`}>
          Abrir item
        </Link>
        {model.podeEditar ? (
          <>
            <Button type="button" size="sm" variant="secondary" aria-label={`Editar item ${item.sku}`} onClick={() => model.onEditarItem(item.id)}>
              <Pencil size={14} aria-hidden /> Editar
            </Button>
            <Button
              type="button"
              size="sm"
              variant={item.isActive ? "danger" : "secondary"}
              disabled={model.busyId === item.id}
              aria-label={`${item.isActive ? "Desativar" : "Reativar"} o item ${item.sku}`}
              onClick={() => model.onToggleAtivo(item.id)}
            >
              {item.isActive ? <Archive size={14} aria-hidden /> : <ArchiveRestore size={14} aria-hidden />}
              {item.isActive ? "Desativar" : "Reativar"}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

const SELO = {
  success: { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  warning: { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" },
  danger: { bg: "var(--ps-perigo-fundo)", fg: "var(--ps-perigo)" },
  info: { bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" },
  default: { bg: "var(--surface-panel-muted)", fg: "var(--text-secondary)" },
} as const;

/** O selo compacto da biblioteca, para a situação caber inteira na linha também na tela estreita. */
function selo(label: string, tone: keyof typeof SELO) {
  return <StatusPill sm label={label} bg={SELO[tone].bg} fg={SELO[tone].fg} />;
}

function reposicaoChip(item: EstoqueItemRow) {
  // Uma linha só: quem ainda está acima do mínimo, mas no ponto de pedido, mostra "Repor". Os dois selos estão no detalhe.
  return !item.belowMin && item.needsReorder
    ? selo(getReorderChipLabel(), getReorderChipTone())
    : selo(getReplenishmentLabel(item.belowMin), getReplenishmentTone(item.belowMin));
}

const COLUNAS_ITENS: DenseColumn<EstoqueItemRow>[] = [
  { key: "sku", header: "SKU", width: "14%", sortable: true, sortValue: (item) => item.sku, render: (item) => <strong style={{ fontFamily: mono }}>{item.sku}</strong> },
  { key: "name", header: "Nome", width: "18%", sortable: true, sortValue: (item) => item.name, render: (item) => item.name },
  { key: "saldo", header: "Saldo", width: "12%", sortable: true, align: "right", tabular: true, sortValue: (item) => item.saldo, render: (item) => <strong>{formatQuantity(item.saldo, item.unit)}</strong> },
  { key: "avgCost", header: "Custo", width: "13%", sortable: true, align: "right", tabular: true, sortValue: (item) => item.avgCost, render: (item) => formatValor(item.avgCost) },
  { key: "abcClass", header: "ABC", width: "9%", sortable: true, sortValue: (item) => item.abcClass ?? "", render: (item) => getAbcClassLabel(item.abcClass) },
  { key: "replenishment", header: "Reposição", width: "20%", sortable: true, sortValue: (item) => (item.belowMin ? 0 : 1), render: reposicaoChip },
  {
    key: "active",
    header: "Situação",
    width: "14%",
    sortable: true,
    sortValue: (item) => (item.isActive ? 0 : 1),
    render: (item) => selo(item.isActive ? "Ativo" : "Inativo", item.isActive ? "success" : "default"),
  },
];

/**
 * Itens de estoque — tabela densa (A/B) ou grade de cartões (C, `variante="cartoes"`). A busca vem do modelo
 * (URL no contêiner); situação/ordenação/página seguem na URL via dense-list. Nas duas formas o clique abre o detalhe
 * logo abaixo, um por vez, e é lá que ficam as ações.
 */
export function EstoqueItens({ model, variante = "tabela" }: { readonly model: EstoqueViewModel; readonly variante?: "tabela" | "cartoes" }) {
  const columns = COLUNAS_ITENS;
  const filtroCartao = model.filtroCartao ?? null;
  const alternar = (item: EstoqueItemRow) => model.onAbrirItem?.(model.itemAberto === item.id ? null : item.id);

  const denseFilter = useCallback(
    (rows: readonly EstoqueItemRow[], base: { search: string; isActive: InventoryStatusFilter }) =>
      filtrarItens(rows, model.q || base.search, base.isActive, model.abaixoMinOnly, model.needsReorderOnly, filtroCartao),
    [model.q, model.abaixoMinOnly, model.needsReorderOnly, filtroCartao],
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
              onClick={() => {
                model.onAbrirItem?.(null);
                dense.setStatus(statusTab.value);
              }}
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
            {itensTotal > model.itens.length ? ` · nos primeiros ${model.itens.length} de ${itensTotal}` : ""}
          </span>
        }
      >
        {model.carregando && model.itens.length === 0 ? <Skeleton lines={5} /> : null}

        {!model.carregando && model.erro ? <ErroDaLista titulo="Não foi possível carregar o estoque" model={model} /> : null}

        {!model.carregando && !model.erro && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nenhum item encontrado"
            detail={
              dense.hasActiveFilters || model.abaixoMinOnly || model.needsReorderOnly || filtroCartao
                ? "Ajuste a busca, a situação ou os filtros de reposição para encontrar itens."
                : "Cadastre o primeiro item para controlar saldo, custo médio e reposição."
            }
          />
        ) : null}

        {!model.erro && dense.total > 0 ? (
          <>
            {variante === "cartoes" ? (
              <div style={itemCardGridStyle}>
                {dense.visibleItems.map((item) => {
                  const aberto = model.itemAberto === item.id;
                  return (
                    <Fragment key={item.id}>
                      <button
                        type="button"
                        className="pat-kpi pat-kpi--clickable"
                        data-row-key={item.id}
                        aria-expanded={aberto}
                        style={aberto ? { ...itemCardStyle, borderColor: PRESSED_BORDER } : itemCardStyle}
                        onClick={() => alternar(item)}
                      >
                        <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <strong style={{ fontFamily: mono }}>{item.sku}</strong>
                          <Chip tone="default">{getAbcClassLabel(item.abcClass)}</Chip>
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 600 }}>{item.name}</span>
                        <span style={statValueStyle}>{formatQuantity(item.saldo, item.unit)}</span>
                        <span style={mutedStyle}>
                          Mín/máx {formatQuantity(item.minQuantity)} / {item.maxQuantity != null ? formatQuantity(item.maxQuantity) : "—"} · pedido{" "}
                          {formatReorderPoint(item.reorderPoint)} · custo médio {formatValor(item.avgCost)}
                        </span>
                        <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <Chip tone={getReplenishmentTone(item.belowMin)}>{getReplenishmentLabel(item.belowMin)}</Chip>
                          {item.needsReorder ? <Chip tone={getReorderChipTone()}>{getReorderChipLabel()}</Chip> : null}
                          <Chip tone={item.isActive ? "success" : "default"}>{item.isActive ? "Ativo" : "Inativo"}</Chip>
                        </span>
                      </button>
                      {aberto ? (
                        <div className="pat-ab-detail-row pat-ab-detail-cell" style={{ gridColumn: "1 / -1" }}>
                          <ItemDetalhe item={item} model={model} />
                        </div>
                      ) : null}
                    </Fragment>
                  );
                })}
              </div>
            ) : (
              <DenseTable
                rows={dense.visibleItems}
                keyForRow={(item) => item.id}
                columns={columns}
                cellTitle={(item, key) => (key === "name" ? item.name : key === "sku" ? item.sku : undefined)}
                sort={dense.sort}
                onSort={dense.toggleSort}
                onRowClick={alternar}
                expandedKey={model.itemAberto ?? null}
                renderDetail={(item) => <ItemDetalhe item={item} model={model} />}
              />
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

/** O detalhe da movimentação (nada se edita: correção entra como ajuste), com os links do item e da OS. */
export function MovimentoDetalhe({ movement, linkDoItem = true }: { readonly movement: EstoqueMovementRow; readonly linkDoItem?: boolean }) {
  const temItem = linkDoItem && movement.itemId;
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Data e hora">{formatMovementDateTime(movement.createdAt)}</DetailProp>
          <DetailProp label="Tipo">{getMovementTypeLabel(movement.type)}</DetailProp>
          <DetailProp label="Item">{movement.itemLabel}</DetailProp>
          <DetailProp label="Quantidade">{formatSignedQuantity(movement.quantidadeSinalizada, movement.unit ?? undefined)}</DetailProp>
          <DetailProp label="Custo unitário">{formatValor(movement.unitCost)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Motivo">{movement.reason ?? "—"}</DetailProp>
          <DetailProp label="Ordem de serviço">{movement.workOrderLabel ?? "—"}</DetailProp>
          {movement.custodyLabel ? <DetailProp label="Custódia">{movement.custodyLabel}</DetailProp> : null}
          <DetailProp label="Viatura">{movement.vehicleLabel ?? "—"}</DetailProp>
          {movement.estorno ? <DetailProp label="Estorno">Desfaz uma movimentação anterior</DetailProp> : null}
        </div>
      </div>
      {temItem || movement.workOrderId ? (
        <div className="pat-ab-detail-actions">
          {temItem ? (
            <Link className="pat-btn" to={`/inventory/${movement.itemId}`} aria-label={`Abrir detalhe do item ${movement.itemLabel}`}>
              Abrir item
            </Link>
          ) : null}
          {movement.workOrderId ? (
            <Link className="pat-btn" to={`/work-orders/${movement.workOrderId}`} aria-label={`Abrir ${movement.workOrderLabel ?? "OS"}`}>
              Abrir OS
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Movimentações carregadas por tipo: cada barra é uma contagem e filtra a lista. */
export function MovimentosPorTipo({
  movimentos,
  selecionado,
  onSelecionar,
}: {
  readonly movimentos: readonly EstoqueMovementRow[];
  readonly selecionado: StockMovementType | null;
  readonly onSelecionar: (tipo: StockMovementType | null) => void;
}) {
  const totais = new Map<StockMovementType, number>();
  for (const movement of movimentos) totais.set(movement.type, (totais.get(movement.type) ?? 0) + 1);
  if (totais.size === 0) return null;
  return (
    <Card title="Movimentações por tipo">
      <ProportionBars
        ariaLabel="Movimentações por tipo"
        pressedKey={selecionado}
        onSelect={(key) => onSelecionar(key === selecionado ? null : (key as StockMovementType))}
        items={[...totais]
          .sort((a, b) => b[1] - a[1])
          .map(([tipo, total]) => ({ key: tipo, label: getMovementTypeLabel(tipo), value: total, displayValue: total.toLocaleString("pt-BR"), color: "var(--color-status-info)" }))}
      />
    </Card>
  );
}

/** Colunas da lista de movimentações, iguais no Estoque e no detalhe do item. */
export const COLUNAS_MOVIMENTOS: Readonly<Record<"createdAt" | "type" | "item" | "quantidade" | "unitCost" | "workOrder" | "reason", DenseColumn<EstoqueMovementRow>>> = {
  createdAt: {
    key: "createdAt",
    header: "Data",
    width: "22%",
    sortable: true,
    tabular: true,
    sortValue: (movement) => Date.parse(movement.createdAt) || null,
    render: (movement) => formatMovementDateTime(movement.createdAt),
  },
  type: {
    key: "type",
    header: "Tipo",
    width: "16%",
    sortable: true,
    sortValue: (movement) => getMovementTypeLabel(movement.type),
    render: (movement) => selo(getMovementTypeLabel(movement.type), getMovementTypeTone(movement.type)),
  },
  item: { key: "item", header: "Item", width: "20%", sortable: true, sortValue: (movement) => movement.itemLabel, render: (movement) => <strong>{movement.itemLabel}</strong> },
  quantidade: {
    key: "quantidade",
    header: "Qtd.",
    width: "14%",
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
  unitCost: { key: "unitCost", header: "Custo", width: "15%", sortable: true, align: "right", tabular: true, sortValue: (movement) => movement.unitCost, render: (movement) => formatValor(movement.unitCost) },
  workOrder: { key: "workOrder", header: "OS", width: "13%", sortable: true, sortValue: (movement) => movement.workOrderLabel ?? "", render: (movement) => movement.workOrderLabel ?? "—" },
  reason: { key: "reason", header: "Motivo", width: "33%", sortable: true, sortValue: (movement) => movement.reason ?? "", render: (movement) => movement.reason ?? "—" },
};

const COLUNAS_DO_ESTOQUE = [COLUNAS_MOVIMENTOS.createdAt, COLUNAS_MOVIMENTOS.type, COLUNAS_MOVIMENTOS.item, COLUNAS_MOVIMENTOS.quantidade, COLUNAS_MOVIMENTOS.unitCost, COLUNAS_MOVIMENTOS.workOrder];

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

  const filtrar = useCallback(
    (rows: readonly EstoqueMovementRow[], search: string, tipo: StockMovementType | undefined) => {
      const needle = search.trim().toLowerCase();
      return rows.filter((movement) => {
        if (tipo && movement.type !== tipo) return false;
        if (itemFilter && movement.itemId !== itemFilter) return false;
        if (!needle) return true;
        return [movement.itemLabel, movement.workOrderLabel ?? "", movement.reason ?? "", getMovementTypeLabel(movement.type)]
          .filter(Boolean)
          .some((value) => value.trim().toLowerCase().includes(needle));
      });
    },
    [itemFilter],
  );
  const denseFilter = useCallback(
    (rows: readonly EstoqueMovementRow[], base: { search: string; isActive: InventoryStatusFilter }) => filtrar(rows, model.q || base.search, typeFilter),
    [filtrar, typeFilter, model.q],
  );

  const dense = useDenseList<EstoqueMovementRow>({ items: model.movimentos, columns: COLUNAS_DO_ESTOQUE, filter: denseFilter, defaultSort: { key: "createdAt", dir: "desc" } });
  const movimentosTotal = model.movimentosTotal ?? model.movimentos.length;
  const carregando = model.movimentosCarregando ?? false;
  const hasExtraFilters = Boolean(typeFilter) || Boolean(itemFilter);
  const [aberta, setAberta] = useState<string | null>(null);

  if (model.movimentosRecusados) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar as movimentações de estoque. Fale com um administrador se precisar deste acesso." />;
  }

  return (
    <>
      {model.erro ? null : (
        <MovimentosPorTipo movimentos={filtrar(model.movimentos, model.q || dense.search, undefined)} selecionado={typeFilter ?? null} onSelecionar={(tipo) => setFilterParam("tipo", tipo ?? "")} />
      )}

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

      <FilterChip label={typeFilter ? getMovementTypeLabel(typeFilter) : null} onClear={() => setFilterParam("tipo", "")} />

      <Card
        title="Movimentações"
        action={
          <span style={countStyle}>
            {dense.total} movimento(s)
            {movimentosTotal > model.movimentos.length ? ` · nos primeiros ${model.movimentos.length} de ${movimentosTotal}` : ""}
          </span>
        }
      >
        {carregando && model.movimentos.length === 0 ? <Skeleton lines={5} /> : null}

        {!carregando && model.erro ? <ErroDaLista titulo="Não foi possível carregar as movimentações" model={model} /> : null}

        {!carregando && !model.erro && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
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
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(movement) => movement.id}
              columns={COLUNAS_DO_ESTOQUE}
              cellTitle={(movement, key) => (key === "item" ? movement.itemLabel : undefined)}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(movement) => setAberta((atual) => (atual === movement.id ? null : movement.id))}
              expandedKey={aberta}
              renderDetail={(movement) => <MovimentoDetalhe movement={movement} />}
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
      <StatePanel tone="forbidden" title="Sem acesso à contagem cíclica" detail="Seu perfil não tem permissão para consultar as contagens cíclicas desta organização." />
    );
  }
  return <EstoqueItens model={model} variante={itensVariante} />;
}

export const estoqueSectionStyle = sectionStyle;
