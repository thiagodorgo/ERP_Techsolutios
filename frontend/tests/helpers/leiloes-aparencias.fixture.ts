// B-LEG-M06-01 (01c) — insumos da prova viva de Leilões (`leiloes-aparencias-live.test.tsx`). São os BYTES do backend
// 01c-0 (snake_case), como os adaptadores os recebem: resumo (`/auction-events/summary`), lista (`/auction-events`),
// funil (`/impound-processes/auction-funnel`), processos do funil (`/impound-processes?queue=auction`), detalhe
// (`/auction-events/:id`) e lote (`/auction-events/:id/lots`). Nenhum `tenant_id` nem id de filial renderizável vaza
// aqui (a filial entra só por nome). White-label: nada de "polícia".

export type RawEvent = Record<string, unknown>;

export const AUCTION_EVENTS: readonly RawEvent[] = [
  {
    id: "evt-draft",
    name: "Leilão de março — conservados",
    auction_on: "2026-03-20",
    edict_on: null,
    classification: "CONSERVED",
    legacy_classification_label: null,
    classification_pending: false,
    status: "DRAFT",
    version: 2,
    published_at: null,
    cancelled_at: null,
    cancelled_reason: null,
    created_at: "2026-02-01T12:00:00.000Z",
    updated_at: "2026-02-10T09:30:00.000Z",
    branch_name: "Matriz",
    lot_count: 4,
  },
  {
    id: "evt-pub",
    name: "Leilão de abril",
    auction_on: "2026-04-10",
    edict_on: "2026-03-25",
    classification: "SCRAP",
    legacy_classification_label: null,
    classification_pending: false,
    status: "PUBLISHED",
    version: 3,
    published_at: "2026-03-01T10:00:00.000Z",
    cancelled_at: null,
    cancelled_reason: null,
    created_at: "2026-02-05T12:00:00.000Z",
    updated_at: "2026-03-01T10:00:00.000Z",
    branch_name: "Filial Norte",
    lot_count: 6,
  },
  {
    id: "evt-sem",
    name: "Leilão a classificar",
    auction_on: "2026-05-02",
    edict_on: null,
    classification: null,
    legacy_classification_label: null,
    classification_pending: false,
    status: "DRAFT",
    version: 1,
    published_at: null,
    cancelled_at: null,
    cancelled_reason: null,
    created_at: "2026-02-20T12:00:00.000Z",
    updated_at: "2026-02-20T12:00:00.000Z",
    branch_name: "Matriz",
    lot_count: 0,
  },
];

export const AUCTION_SUMMARY: RawEvent = {
  today: "2026-02-25",
  active: 3,
  cancelled: 1,
  draft: 2,
  published: 1,
  passed: 0,
  next_30: 1,
  next_7: 0,
  no_classification: 1,
  lots_upcoming: 10,
  created_last_30: 3,
  published_last_7: 1,
  by_month: [
    { month: "2026-03", events: 1, lots: 4 },
    { month: "2026-04", events: 1, lots: 6 },
    { month: "2026-05", events: 1, lots: 0 },
  ],
  by_classification: [
    { classification: "CONSERVED", events: 1 },
    { classification: "SCRAP", events: 1 },
    { classification: null, events: 1 },
  ],
  branches: [
    { id: "fil-1", name: "Matriz", events: 2 },
    { id: "fil-2", name: "Filial Norte", events: 1 },
  ],
  calendar: {
    month: "2026-03",
    days: [
      { date: "2026-03-20", auctions: 1, edicts: 0 },
      { date: "2026-03-25", auctions: 0, edicts: 1 },
      { date: "2026-03-26", auctions: 2, edicts: 3 },
    ],
  },
  next_event: {
    id: "evt-pub",
    name: "Leilão de abril",
    auction_on: "2026-04-10",
    edict_on: "2026-03-25",
    published_at: "2026-03-01T10:00:00.000Z",
    status: "PUBLISHED",
    classification: "SCRAP",
    lot_count: 6,
    restriction_alert_count: 0,
  },
};

export const AUCTION_FUNNEL: RawEvent = {
  stages: [
    { status: "AUCTION_ELIGIBLE", count: 5 },
    { status: "AUCTION_PREP", count: 3 },
    { status: "LOTTED", count: 2 },
    { status: "AUCTIONED", count: 1 },
    { status: "AUCTION_CLOSED", count: 4 },
    { status: "DIRECT_RECYCLING", count: 1 },
  ],
  total: 16,
  eligible_without_lot: {
    total: 5,
    by_vehicle_type: [
      { vehicle_type_id: "vt-1", name: "Automóvel", count: 3 },
      { vehicle_type_id: "vt-2", name: "Motocicleta", count: 2 },
    ],
  },
};

export const AUCTION_FUNNEL_PROCESSES: RawEvent = {
  items: [
    {
      id: "proc-10",
      vehiclePlate: "ABC1D23",
      vehicleUnidentified: false,
      vehicleBrand: "Fiat",
      vehicleModel: "Uno",
      vehicleTypeName: "Automóvel",
      status: "AUCTION_ELIGIBLE",
      statusLabel: "Elegível a leilão",
      enteredAt: "2026-01-10T08:00:00.000Z",
      originAuthority: "Autoridade solicitante municipal",
      activeAuctionEvent: null,
    },
    {
      id: "proc-11",
      vehiclePlate: "XYZ9K88",
      vehicleUnidentified: false,
      vehicleBrand: "Honda",
      vehicleModel: "CG 160",
      vehicleTypeName: "Motocicleta",
      status: "LOTTED",
      statusLabel: "Em lote",
      enteredAt: "2026-02-01T08:00:00.000Z",
      originAuthority: "Autoridade solicitante estadual",
      activeAuctionEvent: { id: "evt-pub", name: "Leilão de abril" },
    },
  ],
  pagination: { limit: 50, offset: 0, total: 2 },
};

export function eventDetail(id: string): RawEvent {
  const base = AUCTION_EVENTS.find((event) => event.id === id) ?? AUCTION_EVENTS[0];
  return {
    ...base,
    changes: [
      { id: `${id}-ch-2`, version: 2, reason: "Ajuste da data do leilão", created_at: "2026-02-10T09:30:00.000Z" },
      { id: `${id}-ch-1`, version: 1, reason: null, created_at: "2026-02-01T12:00:00.000Z" },
    ],
  };
}

export function eventLots(id: string): RawEvent {
  if (id !== "evt-draft") return { items: [], total: 0 };
  return {
    items: [
      {
        id: "lot-1",
        process_id: "proc-10",
        classification: "CONSERVED",
        status: "PLANNED",
        process_restricted: false,
        process: { plate: "ABC1D23", vehicle_label: "Fiat Uno", vehicle_type_name: "Automóvel", entered_at: "2026-01-10T08:00:00.000Z", restriction_alerts: [] },
      },
      {
        id: "lot-2",
        process_id: "proc-99",
        classification: null,
        status: "PLANNED",
        process_restricted: true,
      },
      // B-LEI-RETIRADA-QUITADO — o retirado continua no lote (a tela mostra o que houve), com a data e o motivo.
      {
        id: "lot-3",
        process_id: "proc-12",
        classification: "CONSERVED",
        status: "PLANNED",
        withdrawn_at: "2026-02-24T10:00:00.000Z",
        withdraw_reason: "owner_settled_before_auction",
        process_restricted: false,
        process: { plate: "GGG4H55", vehicle_label: "Chevrolet Onix", vehicle_type_name: "Automóvel", entered_at: "2026-01-15T08:00:00.000Z", restriction_alerts: [] },
      },
    ],
    total: 3,
  };
}
