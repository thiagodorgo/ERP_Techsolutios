import type { ColumnOption, DenseListSort } from "../../../components/dense-list";
import type { ImpoundQueueFilter, ProcessesFilters, ProcessSortField, ProcessStatusFilter } from "./processes.types";

// B-LEG-M01-02 — estado da lista de Processos (lógica pura, testável sem DOM). A página monta os filtros que vão ao
// SERVIDOR a partir daqui: a página escolhida vira offset, a coluna clicada vira sort_by/sort_dir, e a fila de
// liberados sem período mostra o aviso da janela padrão de 3 meses.

export const PROCESS_LIST_SCREEN_KEY = "patios-processos";

// Colunas da grade. Travadas nunca somem; as demais o usuário liga e desliga (lembrado por usuário).
export const PROCESS_COLUMN_OPTIONS: readonly ColumnOption[] = [
  { key: "vehicle", label: "Identificação", locked: true },
  { key: "chassis", label: "N. Chassi" },
  { key: "brand", label: "Fabricante" },
  { key: "model", label: "Modelo" },
  { key: "color", label: "Cor" },
  { key: "vehicleType", label: "Tipo" },
  { key: "removalDocument", label: "Documento de remoção" },
  { key: "status", label: "Situação" },
  { key: "yard", label: "Pátio" },
  { key: "sectorUop", label: "Setor · UOP" },
  { key: "enteredAt", label: "Entrada" },
  { key: "releasedAt", label: "Saída" },
  { key: "entryCount", label: "Ent." },
  { key: "authority", label: "Autoridade solicitante" },
  { key: "actions", label: "Ações", locked: true },
];

export const PROCESS_DEFAULT_COLUMNS: readonly string[] = ["brand", "model", "color", "vehicleType", "removalDocument", "status", "yard", "sectorUop", "enteredAt", "releasedAt", "entryCount", "authority"];

// B-LEG-M01-03 (aceite 010) — visão alternativa mostra chassi e documento de remoção por linha, sem alterar dado.
// As travadas (vehicle, actions) entram sempre por resolveVisibleColumns.
export const PROCESS_ALTERNATE_COLUMNS: readonly string[] = ["chassis", "removalDocument"];

// Coluna da grade → campo ordenável do servidor (allowlist IMPOUND_SORT_FIELDS do backend). Coluna fora daqui não ordena.
export const PROCESS_SORT_FIELD_BY_COLUMN: Readonly<Record<string, ProcessSortField>> = {
  vehicle: "vehicle_plate",
  brand: "vehicle_brand",
  model: "vehicle_model",
  color: "vehicle_color",
  status: "status",
  enteredAt: "entered_at",
  authority: "origin_authority",
};

export type ProcessListState = {
  readonly queue: ImpoundQueueFilter;
  readonly status: ProcessStatusFilter;
  readonly yardId: string;
  // B-LEG-M12-12b — filtro por setor/filial da entrada (vai ao servidor como branch_id).
  readonly branchId?: string;
  readonly vehicleTypeId: string;
  readonly financialInstitutionId?: string;
  readonly financed?: boolean;
  readonly search: string;
  readonly authority: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly missingRequiredEntryPhotos: boolean;
  readonly sort: DenseListSort | null;
  readonly page: number; // 1-based
  readonly pageSize: number;
};

export function buildProcessListFilters(state: ProcessListState): ProcessesFilters {
  const sortBy = state.sort ? PROCESS_SORT_FIELD_BY_COLUMN[state.sort.key] : undefined;
  return {
    status: state.status,
    yardId: state.yardId,
    branchId: state.branchId ?? "",
    vehicleTypeId: state.vehicleTypeId,
    financialInstitutionId: state.financialInstitutionId,
    financed: state.financed,
    plate: "",
    queue: state.queue,
    search: state.search,
    authority: state.authority,
    periodStart: state.periodStart,
    periodEnd: state.periodEnd,
    missingRequiredEntryPhotos: state.missingRequiredEntryPhotos,
    limit: state.pageSize,
    offset: (Math.max(1, state.page) - 1) * state.pageSize,
    ...(sortBy && state.sort ? { sortBy, sortDir: state.sort.dir } : {}),
  };
}

export function createdProcessPhotoTarget(processId: string): string {
  return `/patios/processos/${encodeURIComponent(processId)}#vistoria-fotos`;
}

/** A fila de liberados sem período informado mostra só as saídas dos últimos 3 meses — e a tela avisa. */
export function showReleasedWindowNotice(queue: ImpoundQueueFilter, periodStart: string, periodEnd: string): boolean {
  return queue === "released" && !periodStart && !periodEnd;
}

// Fila vinda do endereço (`?fila=liberados`), para link direto a uma fila. Valor desconhecido = todas.
export function queueFromSearchParam(value: string | null): ImpoundQueueFilter {
  if (value === "liberados") return "released";
  if (value === "em-patio") return "in_yard";
  return "all";
}
