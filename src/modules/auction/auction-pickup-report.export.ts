import { buildXlsx, csvCell, moneyFromDecimalStrings } from "../reports/report.export.js";
import type { ReportExportFile } from "../reports/report.types.js";
import { buildPickupPdf, type PickupPrintOptions } from "./auction-pickup-report.pdf.js";
import type { AuctionPickupReportService } from "./auction-pickup-report.service.js";

type ExportProjection = Awaited<ReturnType<AuctionPickupReportService["readExportProjection"]>>;
type PickupRow = Omit<ExportProjection["items"][number], "owner_party_id">;

export type PickupProjection = Pick<ExportProjection, "money_restricted"> & {
  readonly items: readonly PickupRow[];
  readonly print?: PickupPrintOptions;
};

const columns = [
  { label: "Lote", value: (row: PickupRow) => row.lot_number },
  { label: "Lacre", value: (row: PickupRow) => row.seal },
  { label: "Placa", value: (row: PickupRow) => row.plate },
  { label: "Fabricante", value: (row: PickupRow) => row.vehicle_brand },
  { label: "Modelo", value: (row: PickupRow) => row.vehicle_model },
  { label: "Cor", value: (row: PickupRow) => row.vehicle_color },
  { label: "Pátio", value: (row: PickupRow) => row.yard_name },
  { label: "Filial", value: (row: PickupRow) => row.branch_name },
  { label: "Entrada", value: (row: PickupRow) => row.entered_at },
  { label: "Saída", value: (row: PickupRow) => row.released_at },
  { label: "Tipo do DF-e", value: (row: PickupRow) => row.dfe?.type },
  { label: "Número do DF-e", value: (row: PickupRow) => row.dfe?.number },
  { label: "Data do DF-e", value: (row: PickupRow) => row.dfe?.issued_at },
  { label: "Situação do DF-e", value: (row: PickupRow) => row.dfe?.status },
  { label: "Transporte", value: (row: PickupRow) => row.transport.modality },
  { label: "Valor do arremate", value: (row: PickupRow) => row.sold_amount, total: true },
  { label: "Moeda", value: (row: PickupRow) => row.currency },
];

export function buildAuctionPickupExport(format: "csv" | "xlsx" | "pdf", projection: PickupProjection): ReportExportFile {
  if (format === "pdf") {
    return {
      body: buildPickupPdf(projection),
      contentType: "application/pdf",
      fileName: "retirados-leilao.pdf",
      rowCount: projection.items.length,
    };
  }

  const headers = columns.map((column) => column.label);
  const rows = projection.items.map((item) => columns.map((column) => {
    if (column.total && projection.money_restricted) return "";
    return column.value(item) ?? "";
  }));
  const amounts = projection.items.flatMap((item) => item.sold_amount === null ? [] : [item.sold_amount]);
  const hasUnknownTotal = projection.items.length > 0 && amounts.length === 0;
  const total = projection.money_restricted || hasUnknownTotal ? "" : moneyFromDecimalStrings(amounts);
  rows.push(columns.map((column, index) => index === 0 ? "TOTAL" : column.total ? total : ""));

  const fileName = `retirados-leilao.${format}`;
  const rowCount = projection.items.length;
  if (format === "csv") {
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n");
    return { body: Buffer.from(`\ufeff${csv}`, "utf8"), contentType: "text/csv; charset=utf-8", fileName, rowCount };
  }
  return {
    body: buildXlsx(headers, rows),
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    fileName,
    rowCount,
  };
}
