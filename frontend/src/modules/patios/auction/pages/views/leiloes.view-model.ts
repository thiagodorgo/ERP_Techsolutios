import type { EventLotAccess } from "../../components/EventLotActions";
import type { ReactNode } from "react";

import type { AuctionPickupCounts, AuctionPickupFilters, AuctionPickupOption, AuctionPickupQuery, AuctionPickupRow, AuctionPickupSortKey } from "../../auction-pickups.types";
import type { AuctionPickupsStatus } from "../../useAuctionPickups";
import type { AuctionReleasedStatus } from "../../useAuctionReleased";
import type { AuctionEventsStatus } from "../../useAuctionEvents";
import type {
  AuctionApiContext,
  AuctionEventChange,
  AuctionEventFilters,
  AuctionEventListItem,
  AuctionEventSummary,
  AuctionFunnelProcessRow,
  AuctionFunnelSummary,
  AuctionLotRow,
  AuctionReleasedRow,
} from "../../auction.types";
import type { LotDispatch } from "../../lot-dispatch.types";
import type { LotDispatchesStatus } from "../../useLotDispatches";

// B-LEG-M06-01 (01c) — o MODELO que o contêiner (`LeiloesPage`) monta UMA vez e entrega às três aparências
// aprovadas (`screen-refs/leiloes-3opcoes.reference.html`: A · Lista padrão com indicadores, B · Lista com painel
// analítico, C · Agenda do leilão). As views são PURAS: não importam service nem hook e não leem permissão da
// sessão; recebem tudo aqui (molde de `work-orders.view-model.ts`). Todo número vem do resumo/funil do servidor.

/** Aba da lista (`?aba=`): leilões ativos, cancelados, veículos no funil, liberados por leilão ou já retirados. */
export type LeiloesTab = "ativos" | "cancelados" | "veiculos" | "liberados" | "retirados";

/** A aba "Liberados por leilão" (06L): lista paginada NO SERVIDOR (processos AUCTION_CLOSED), 20 por página. */
export type ReleasedTabModel = {
  readonly rows: readonly AuctionReleasedRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly status: AuctionReleasedStatus;
  readonly loading: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly onPage: (page: number) => void;
  readonly onRetry: () => void;
};

/** A aba "Retirados" (06c): os veículos que o arrematante já levou, com filtro, ordem e página NO SERVIDOR. */
export type PickupsTabModel = {
  /** Troca a origem das retiradas (deste sistema ou do antigo). */
  readonly onSource: (source: AuctionPickupQuery["source"]) => void;
  /** O perfil tem a chave de exportação; o servidor confere de novo. */
  readonly canExport: boolean;
  /** O perfil tem as chaves da rota: sem elas a aba não aparece. */
  readonly canRead: boolean;
  readonly rows: readonly AuctionPickupRow[];
  readonly total: number;
  /** Total vendido em todo o recorte filtrado, do servidor; `null` não mostra o indicador. */
  readonly totalSold: string | null;
  readonly counts: AuctionPickupCounts;
  /** O dia (São Paulo) dos totais: o bloco filtra pelo mesmo mês que contou. */
  readonly today: string;
  readonly query: AuctionPickupQuery;
  readonly pageSize: number;
  readonly yards: readonly AuctionPickupOption[];
  readonly branches: readonly AuctionPickupOption[];
  readonly status: AuctionPickupsStatus;
  readonly loading: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly onFilters: (filters: AuctionPickupFilters) => void;
  readonly onSort: (sort: AuctionPickupSortKey, dir: "asc" | "desc") => void;
  readonly onPage: (page: number) => void;
  readonly onRetry: () => void;
};

/** O filtro ligado por um indicador, barra, fatia, dia ou filial: o número é do servidor, o clique manda a consulta. */
export type ActiveFilter = {
  readonly key: string;
  readonly label: string;
  readonly filters: Partial<AuctionEventFilters>;
};

/** O detalhe aberto de um leilão (trilha + lote), buscado ao abrir a linha. */
export type OpenEventDetail = {
  readonly eventId: string;
  readonly changes: readonly AuctionEventChange[];
  readonly historyFailed: boolean;
  readonly lotsError: "error" | "forbidden" | null;
  readonly lots: readonly AuctionLotRow[];
  readonly loading: boolean;
  /** Quantos veículos o servidor tem no lote (no lote e retirados) e a última página lida. */
  readonly lotsTotal: number;
  readonly lotsPage: number;
  readonly loadingMore: boolean;
  readonly moreFailed: boolean;
};

/** Os envios ao leiloeiro do leilão aberto. `notice` é a recusa da última ação, explicada (some na próxima ação). */
export type EnvioModel = {
  readonly status: LotDispatchesStatus;
  readonly dispatches: readonly LotDispatch[];
  readonly auctioneers: readonly { readonly id: string; readonly name: string; readonly active: boolean }[] | null;
  readonly stale: boolean;
  readonly notice: { readonly title: string; readonly message: string; readonly canRebuild?: boolean } | null;
  readonly onRetry: () => void;
};

/** O gesto pedido no quadro "Envio ao leiloeiro"; quem abre a janela e chama o servidor é o contêiner. */
export type EnvioRequest =
  | { readonly kind: "montar"; readonly event: AuctionEventListItem; readonly vehicleCount: number | null }
  | { readonly kind: "enviar" | "reenviar"; readonly event: AuctionEventListItem; readonly dispatch: LotDispatch };

export type LeiloesViewModel = {
  readonly status: AuctionEventsStatus;
  readonly loading: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly summary: AuctionEventSummary | null;
  readonly events: readonly AuctionEventListItem[];
  readonly eventsTotal: number;
  readonly funnel: AuctionFunnelSummary;
  readonly funnelProcesses: readonly AuctionFunnelProcessRow[];
  readonly funnelProcessesTotal: number;
  readonly released: ReleasedTabModel;
  readonly pickups: PickupsTabModel;
  /** Hoje em São Paulo (yyyy-mm-dd), para derivar "Data já passou" e as faixas de data. */
  readonly today: string;
  readonly now: Date;
  readonly tab: LeiloesTab;
  readonly filter: ActiveFilter | null;
  readonly funnelStage: string | null;
  readonly aptosActive: boolean;
  readonly openId: string | null;
  readonly selectedAuctionId?: string;
  readonly detail: OpenEventDetail | null;
  readonly onMoreLots: () => void;
  readonly onRetryLots: () => void;
  readonly envio: EnvioModel;
  readonly access: { readonly manage: boolean; readonly sendLot: boolean };
  /** Quem cuida das chaves do portal do leiloeiro; ausente, a ação não aparece. */
  readonly portalAccess?: AuctionApiContext;
  readonly lotAccess?: EventLotAccess;
  /** Filtrar · Exportar · Novo leilão, montados no contêiner. */
  readonly headerActions: ReactNode;
  readonly filterCard: ReactNode;
  readonly exportEnabled: boolean;
  readonly exportHint: string;
  readonly onTab: (tab: LeiloesTab) => void;
  readonly onFilter: (filter: ActiveFilter | null) => void;
  readonly onClearFilter: () => void;
  readonly onFunnelStage: (stage: string | null) => void;
  readonly onAptos: () => void;
  readonly onToggleRow: (id: string) => void;
  readonly onNovo: () => void;
  readonly onCorrigir: (event: AuctionEventListItem) => void;
  readonly onCancelar: (event: AuctionEventListItem) => void;
  readonly onEnvio: (request: EnvioRequest) => void;
  readonly onIncluir: (event: AuctionEventListItem) => void;
  readonly onRetry: () => void;
};
