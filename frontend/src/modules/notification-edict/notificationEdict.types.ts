/** Dados que o edital publica de cada veículo, na ordem das colunas do impresso. */
export const EDICT_FIELDS = [
  { key: "occurrenceNumber", label: "Registro de Ocorrência" },
  { key: "owner", label: "Proprietário" },
  { key: "creditor", label: "Agente Financeiro / Arrendatário / Credor" },
  { key: "plate", label: "Placa" },
  { key: "chassis", label: "Chassi" },
  { key: "brand", label: "Marca" },
  { key: "model", label: "Modelo" },
  { key: "color", label: "Cor" },
] as const;

export type EdictField = (typeof EDICT_FIELDS)[number]["key"];

export type EdictItem = Readonly<Record<EdictField, string | null>> & {
  /** Lugar da linha no edital, a partir de 1: o servidor não manda identificador. */
  readonly position: number;
  readonly missingFields: readonly EdictField[];
};

export type EdictPreview = {
  readonly month: string;
  readonly items: readonly EdictItem[];
  readonly totalRecords: number;
  readonly incompleteRows: number;
  readonly hasIncompleteRequiredFields: boolean;
  readonly previousMonthTotal: number;
  /** Marca da relação conferida: o servidor só entrega o PDF se ela ainda valer. */
  readonly conferenceMark: string;
};

export type EdictView = "all" | "complete" | "incomplete" | `missing:${EdictField}`;
export type EdictFilter = { readonly view: EdictView; readonly plate: string };
export type EdictStatus = "loading" | "ready" | "empty" | "error" | "forbidden";
export type EdictDownloadState = { readonly busy: boolean; readonly error: string | null };
