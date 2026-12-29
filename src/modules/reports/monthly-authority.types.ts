export const monthlyAuthorityGroups = [
  { key: "L1", label: "Acionamento de Guincho" },
  { key: "L2", label: "Diária" },
  { key: "L3", label: "Deslocamento" },
  { key: "L4", label: "Hora Transbordo" },
  { key: "L5", label: "Hora Destombamento/Içamento" },
  { key: "L6", label: "Diária Carga de Alto Valor" },
  { key: "L7", label: "Condução por Motorista" },
] as const;

export type MonthlyAuthorityGroup = typeof monthlyAuthorityGroups[number]["key"];
export type MonthlyAuthorityGroupLabels = Readonly<Partial<Record<MonthlyAuthorityGroup, string>>>;

export const monthlyAuthorityColumns = [
  { key: "plate", label: "Placa", format: "text" },
  { key: "make", label: "Marca", format: "text" },
  { key: "model", label: "Modelo", format: "text" },
  { key: "drv", label: "DRV", format: "text" },
  { key: "chassis", label: "Chassi", format: "text" },
  { key: "entryDate", label: "Entrada", format: "date" },
  { key: "exitDate", label: "Saída", format: "date" },
  { key: "authorityUnit", label: "UOP", format: "text" },
  { key: "yard", label: "Pátio", format: "text" },
  { key: "vehicleStatus", label: "Status do Veículo", format: "text" },
  { key: "ownerName", label: "Nome", format: "text" },
  { key: "ownerDocument", label: "CPF/CNPJ", format: "text" },
  { key: "driverName", label: "Nome", format: "text" },
  { key: "driverDocument", label: "CPF/CNPJ", format: "text" },
  { key: "l1Quantity", label: "Quant.", format: "quantity" },
  { key: "l1Amount", label: "Valor", format: "money" },
  { key: "l2Quantity", label: "Quant.", format: "quantity" },
  { key: "l2Amount", label: "Valor", format: "money" },
  { key: "l3Quantity", label: "Quant.", format: "quantity" },
  { key: "l3Amount", label: "Valor", format: "money" },
  { key: "l4Quantity", label: "Quant.", format: "quantity" },
  { key: "l4Amount", label: "Valor", format: "money" },
  { key: "l5Quantity", label: "Quant.", format: "quantity" },
  { key: "l5Amount", label: "Valor", format: "money" },
  { key: "l6Quantity", label: "Quant.", format: "quantity" },
  { key: "l6Amount", label: "Valor", format: "money" },
  { key: "l7Quantity", label: "Quant.", format: "quantity" },
  { key: "l7Amount", label: "Valor", format: "money" },
  { key: "notes", label: "Obs", format: "text" },
  { key: "receivedAmount", label: "Valor Recebido", format: "money" },
  { key: "fiscalKey", label: "Chave DF-e", format: "text" },
  { key: "fiscalNumber", label: "Número do DF-e", format: "text" },
  { key: "fiscalIssueDate", label: "Emissão do DF-e", format: "date" },
  { key: "fiscalNotes", label: "Obs. do DF-e", format: "text" },
  { key: "transportDocumentNumber", label: "Número do CT-e", format: "text" },
  { key: "callTime", label: "Hora do Chamado", format: "time" },
  { key: "arrivalTime", label: "Hora da Chegada", format: "time" },
  { key: "distanceKm", label: "KM Percorrido", format: "quantity" },
  { key: "fiscalLink1", label: "Link DF-e / Chave", format: "text" },
  { key: "fiscalLink2", label: "Link DF-e", format: "text" },
  { key: "fiscalLink3", label: "Link DF-e", format: "text" },
  { key: "fiscalLink4", label: "Link DF-e", format: "text" },
] as const;

type MonthlyAuthorityColumn = typeof monthlyAuthorityColumns[number];

type SourceByFormat = {
  text: string;
  date: Date | string;
  time: string;
  quantity: string;
  money: bigint;
};

// Quantidades chegam como decimais exatos com ponto, dinheiro como centavos.
// Datas civis do acervo chegam em YYYY-MM-DD, instantes do ERP como Date.
export type MonthlyAuthorityRowSource = {
  readonly [Column in MonthlyAuthorityColumn as Column["key"]]?: SourceByFormat[Column["format"]] | null;
};

type MonthlyAuthorityCells = Readonly<Record<MonthlyAuthorityColumn["key"], string | null>>;

export type MonthlyAuthorityRow = MonthlyAuthorityCells & {
  readonly receiptsPartial?: true;
};

export interface MonthlyAuthorityPeriod {
  readonly from: string;
  readonly through: string;
}

export interface MonthlyAuthorityTotals {
  readonly collected: number;
  readonly released: number;
  readonly inYard: number;
  readonly receivedCents: bigint;
}

export interface MonthlyAuthorityCoverage {
  readonly receiptsPartial?: boolean;
  readonly custodyPartial?: boolean;
  readonly personalFieldsPending?: boolean;
  readonly groupClassificationPending?: boolean;
}

export function projectMonthlyAuthorityRow(source: MonthlyAuthorityRowSource, timeZone: string): MonthlyAuthorityRow {
  const formatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  });

  return Object.fromEntries(monthlyAuthorityColumns.map((column) => [
    column.key, projectCell(source, column, formatter),
  ])) as MonthlyAuthorityCells;
}

function projectCell(
  source: MonthlyAuthorityRowSource,
  column: MonthlyAuthorityColumn,
  formatter: Intl.DateTimeFormat,
): string | null {
  const { key, format } = column;
  switch (format) {
    case "text":
      return source[key] || null;
    case "date": {
      const value = source[key];
      if (value instanceof Date) return Number.isFinite(value.getTime()) ? formatter.format(value) : null;
      return value == null ? null : formatMonthlyAuthorityCivilDate(value);
    }
    case "time": {
      const value = source[key];
      if (value == null || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) return null;
      return value.length === 5 ? `${value}:00` : value;
    }
    case "quantity": {
      const value = source[key];
      if (value == null || !/^-?\d+(?:\.\d+)?$/.test(value)) return null;
      const [integer, fraction] = value.split(".");
      const decimals = fraction?.replace(/0+$/, "");
      return decimals ? `${integer},${decimals}` : integer!;
    }
    case "money": {
      const cents = source[key];
      return cents == null ? null : formatMonthlyAuthorityCents(cents);
    }
  }
}

export function formatMonthlyAuthorityCivilDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

export function formatMonthlyAuthorityCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const absolute = cents < 0n ? -cents : cents;
  return `${sign}${absolute / 100n},${String(absolute % 100n).padStart(2, "0")}`;
}
