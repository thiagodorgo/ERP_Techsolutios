import type { ReactNode } from "react";

import type { AuctionReleasedStatus } from "../../useAuctionReleased";
import type { AuctionEventsStatus } from "../../useAuctionEvents";
import type {
  AuctionEventChange,
  AuctionEventFilters,
  AuctionEventListItem,
  AuctionEventSummary,
  AuctionFunnelProcessRow,
  AuctionFunnelSummary,
  AuctionLotRow,
  AuctionReleasedRow,
} from "../../auction.types";

// B-LEG-M06-01 (01c) — o MODELO que o contêiner (`LeiloesPage`) monta UMA vez e entrega às três aparências
// aprovadas (`screen-refs/leiloes-3opcoes.reference.html`: A · Lista padrão com indicadores, B · Lista com painel
// analítico, C · Agenda do leilão). As views são PURAS: não importam service nem hook e não leem permissão da
// sessão; recebem tudo aqui (molde de `work-orders.view-model.ts`). Todo número vem do resumo/funil do servidor.

/** Aba da lista (`?aba=`): leilões ativos, cancelados, os veículos no funil, ou os veículos liberados por leilão. */
export type LeiloesTab = "ativos" | "cancelados" | "veiculos" | "liberados";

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
  readonly lots: readonly AuctionLotRow[];
  readonly loading: boolean;
};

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
  /** Hoje em São Paulo (yyyy-mm-dd), para derivar "Data já passou" e as faixas de data. */
  readonly today: string;
  readonly now: Date;
  readonly tab: LeiloesTab;
  readonly filter: ActiveFilter | null;
  readonly funnelStage: string | null;
  readonly aptosActive: boolean;
  readonly openId: string | null;
  readonly detail: OpenEventDetail | null;
  readonly access: { readonly manage: boolean };
  /** Filtrar · Exportar · Novo leilão, montados no contêiner. */
  readonly headerActions: ReactNode;
  readonly filterCard: ReactNode;
  readonly exportEnabled: boolean;
  readonly exportHint: string;
  readonly onTab: (tab: LeiloesTab) => void;
  readonly onFilter: (filter: ActiveFilter) => void;
  readonly onClearFilter: () => void;
  readonly onFunnelStage: (stage: string | null) => void;
  readonly onAptos: () => void;
  readonly onToggleRow: (id: string) => void;
  readonly onNovo: () => void;
  readonly onCorrigir: (event: AuctionEventListItem) => void;
  readonly onCancelar: (event: AuctionEventListItem) => void;
  readonly onRetry: () => void;
};
