import type { AuctionDocumentRef } from "./auction-document.types";

// B-LEG-M06-06 (06c) — contrato da aba "Retirados" de Leilões: GET /auction-pickups. Uma linha é um veículo que o
// arrematante já retirou do pátio. O servidor filtra, ordena, pagina e decide se o valor do arremate pode ser visto.

export type AuctionPickupSortKey = "released_at" | "entered_at" | "plate";

/** Filtros da lista. Datas em yyyy-mm-dd, com o último dia INCLUÍDO (o serviço converte para o limite do servidor). */
export type AuctionPickupFilters = {
  readonly from: string;
  readonly to: string;
  readonly plate: string;
  readonly invoice: string;
  readonly yardId: string;
  readonly branchId: string;
  readonly withoutInvoice: boolean;
};

export type AuctionPickupQuery = {
  readonly filters: AuctionPickupFilters;
  readonly page: number;
  readonly sort: AuctionPickupSortKey;
  readonly dir: "asc" | "desc";
  /** Ausente = retiradas deste sistema; `legacy` = as do sistema antigo (o servidor não mistura as duas). */
  readonly source?: "legacy";
};

/** `restricted`: o perfil não pode ver o valor. `missing`: pode ver, mas o registro não traz valor. */
export type AuctionPickupAmount =
  | { readonly kind: "value"; readonly text: string }
  | { readonly kind: "restricted" }
  | { readonly kind: "missing" };

export type AuctionPickupInvoice = {
  readonly number: string | null;
  readonly issuedAt: string | null;
  readonly cancelled: boolean;
};

export type AuctionPickupReleaseTerm = AuctionDocumentRef & {
  readonly kind: "release";
  readonly issuedAt: string;
};

export type AuctionPickupRow = {
  readonly id: string;
  /** Retirada do sistema antigo pode não ter processo: sem ele não há dossiê para abrir. */
  readonly processId: string | null;
  readonly plate: string | null;
  readonly sealNumber: string | null;
  readonly vehicleLabel: string;
  /** Quem retirou, como o servidor manda (abreviado para quem não pode ver o nome inteiro). */
  readonly collectorName: string | null;
  readonly lotNumber: string | null;
  readonly yardName: string | null;
  readonly branchName: string | null;
  readonly enteredAt: string | null;
  readonly releasedAt: string | null;
  readonly transportLabel: string | null;
  readonly releaseTerm: AuctionPickupReleaseTerm | null;
  readonly invoice: AuctionPickupInvoice | null;
  readonly amount: AuctionPickupAmount;
};

/** `totalSold`: o total vendido em TODO o recorte, somado pelo servidor (já formatado). `null` = o perfil não vê valores ou não há valor. */
export type AuctionPickupPage = { readonly items: readonly AuctionPickupRow[]; readonly total: number; readonly totalSold: string | null };

export type LegacyAuctionPickupRow = Omit<AuctionPickupRow, "processId"> & {
  readonly processId: string | null;
  readonly buyer: string | null;
  readonly amountPendingReview: boolean;
};

export type LegacyAuctionPickupPage = Omit<AuctionPickupPage, "items"> & {
  readonly items: readonly LegacyAuctionPickupRow[];
};

/** Os totais dos blocos, cada um contado pelo servidor. `null` = o servidor não respondeu. */
export type AuctionPickupCounts = {
  readonly all: number | null;
  readonly thisMonth: number | null;
  readonly lastMonth: number | null;
  readonly withoutInvoice: number | null;
};

export type AuctionPickupOption = { readonly id: string; readonly name: string };
