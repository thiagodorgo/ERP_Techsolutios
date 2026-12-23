export type AuctionResultColumnKey =
  | "lot"
  | "plate"
  | "chassis"
  | "renavam"
  | "vehicle"
  | "result"
  | "saleAmount"
  | "auctionDate"
  | "bidderName"
  | "bidderDocument"
  | "invoiceNumber"
  | "noticeNumber"
  | "noticeDate"
  | "observation";

export interface AuctionResultColumn {
  readonly key: AuctionResultColumnKey;
  readonly title: string;
  readonly aliases: readonly string[];
}

export const RESULT_COLUMNS: readonly AuctionResultColumn[] = [
  { key: "lot", title: "Lote", aliases: [] },
  { key: "plate", title: "Placa", aliases: [] },
  { key: "chassis", title: "Chassi", aliases: [] },
  { key: "renavam", title: "Renavam", aliases: [] },
  { key: "vehicle", title: "Veículo", aliases: ["Veiculo"] },
  { key: "result", title: "Resultado", aliases: [] },
  { key: "saleAmount", title: "Valor da venda", aliases: ["Valor venda"] },
  { key: "auctionDate", title: "Data do leilão", aliases: ["Data leilao"] },
  { key: "bidderName", title: "Nome do arrematante", aliases: ["Arrematante"] },
  { key: "bidderDocument", title: "CPF ou CNPJ", aliases: ["CPF/CNPJ", "Documento do arrematante"] },
  { key: "invoiceNumber", title: "Número da nota", aliases: ["Numero da nota", "Nota"] },
  { key: "noticeNumber", title: "Número do edital", aliases: ["Numero do edital", "Edital"] },
  { key: "noticeDate", title: "Data do edital", aliases: [] },
  { key: "observation", title: "Observação", aliases: ["Observacao"] },
];

export function normalizeResultColumnTitle(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const columnsByTitle = new Map<string, AuctionResultColumn>(
  RESULT_COLUMNS.flatMap((column) => [column.title, ...column.aliases].map((title) => [normalizeResultColumnTitle(title), column] as const)),
);

export function resultColumnForTitle(value: string): AuctionResultColumn | undefined {
  // Título nenhum é tão longo: um texto enorme nem chega a ser normalizado.
  if (value.length > 200) return undefined;
  return columnsByTitle.get(normalizeResultColumnTitle(value));
}
