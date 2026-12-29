import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import { AttachmentError } from "../attachments/attachment.types.js";
import { createDefaultBranchService } from "../branches/branch.service.js";
import { BranchError, type BranchActorContext } from "../branches/branch.types.js";
import { standardizePhoto } from "../owner-portal/photo-standardizer.js";
import type { toFiscalDocumentPageItemDto } from "./fiscal.dto.js";
import { pdfText, writePdf, type PdfJpeg } from "./providers/national/national-danfse.template.js";

type ReportRow = ReturnType<typeof toFiscalDocumentPageItemDto> & { readonly amount_cents: number };
type FiscalReport = {
  readonly filters: Readonly<Record<string, string>>;
  readonly generated_at: string;
  readonly items: readonly ReportRow[];
  readonly total_items: number;
  readonly total_amount_cents: number;
};
export type FiscalReportLogo = (actor: BranchActorContext, yardId: string) => Promise<PdfJpeg | undefined>;

const MAX_LOGO_BYTES = 1_048_576;

export const loadFiscalReportLogo: FiscalReportLogo = async (actor, yardId) => {
  const branches = await createDefaultBranchService();
  let logo;
  try {
    logo = await branches.getLogoDownloadByYard(actor, yardId);
  } catch (error) {
    if ((error instanceof BranchError || error instanceof AttachmentError) && error.statusCode === 404) return undefined;
    throw error;
  }
  if (logo.mimeType !== "image/png" && logo.mimeType !== "image/jpeg") {
    if (!Buffer.isBuffer(logo.body)) logo.body.destroy();
    return undefined;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const source = Buffer.isBuffer(logo.body) ? [logo.body] : logo.body;
  for await (const chunk of source) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_LOGO_BYTES) return undefined;
    chunks.push(bytes);
  }
  const { bytes, width, height } = await standardizePhoto(Buffer.concat(chunks, size));
  return { bytes, width, height };
};

const STATUS: Readonly<Record<string, string>> = {
  DRAFT: "Em processamento", UNKNOWN: "Em processamento", PROCESSING: "Em processamento",
  CONFIRMED: "Emitida", REJECTED: "Rejeitada", CANCELLING: "Em cancelamento", CANCELLED: "Cancelada",
};
const COLUMNS = [
  { title: "Num. Nota", x: 31, width: 17 }, { title: "Emissão", x: 118, width: 11 },
  { title: "Placa", x: 177, width: 9 }, { title: "Nome", x: 225, width: 30 },
  { title: "Valor", x: 375, width: 18 }, { title: "Status", x: 466, width: 20 },
] as const;
const date = new Intl.DateTimeFormat("pt-BR", { timeZone: BUSINESS_TIMEZONE, dateStyle: "short" });
const dateTime = new Intl.DateTimeFormat("pt-BR", { timeZone: BUSINESS_TIMEZONE, dateStyle: "short", timeStyle: "short" });
const integer = new Intl.NumberFormat("pt-BR");
function money(cents: number): string {
  const magnitude = BigInt(Math.abs(cents));
  return `${cents < 0 ? "−" : ""}R$ ${integer.format(magnitude / 100n)},${String(magnitude % 100n).padStart(2, "0")}`;
}
const day = (value: string | null | undefined) => value ? date.format(new Date(value)) : "—";

function lines(value: string, width: number): string[] {
  const characters = Array.from(value.replace(/\s+/gu, " ").trim());
  const result: string[] = [];
  for (let start = 0; start < characters.length; start += width) {
    result.push(characters.slice(start, start + width).join(""));
  }
  return result;
}

export function renderFiscalDocumentReport(report: FiscalReport, logo?: PdfJpeg): Buffer {
  const pages: string[] = [];
  const { filters } = report;
  const header = [
    ["Situação", filters.status ? STATUS[filters.status] : "Todas"],
    ["Período", filters.issued_from ? `${day(filters.issued_from)} a ${day(filters.issued_to)}` : "Todo o período"],
    ["Data e hora da impressão", dateTime.format(new Date(report.generated_at))],
    ...(filters.yard_id || filters.yardId ? [["Pátio", "Somente o pátio selecionado"]] : []),
    ...(filters.branch_id ? [["Filial", "Somente a filial selecionada"]] : []),
    ...(filters.jurisdiction_profile_id ? [["Perfil normativo", "Somente o perfil selecionado"]] : []),
    ...(filters.processId ? [["Processo", "Somente o processo selecionado"]] : []),
    ...(filters.archived ? [["Arquivadas", "Somente as notas arquivadas"]] : []),
    ...(filters.q?.trim() ? [["Busca", filters.q.trim()]] : []),
  ];
  let page = "";
  let y = 0;
  const startPage = () => {
    if (page) pages.push(page);
    page = "";
    if (logo) {
      const scale = Math.min(70 / logo.width, 40 / logo.height);
      const width = (logo.width * scale).toFixed(2);
      const height = (logo.height * scale).toFixed(2);
      page += `q ${width} 0 0 ${height} 31 773 cm /Logo Do Q\n`;
    }
    page += pdfText("Relatório de Documentos Fiscais", 16, "F2", logo ? 116 : 31, 794);
    y = 758;
    for (const [label, value] of header) {
      for (const line of lines(`${label}: ${value}`, 104)) {
        page += pdfText(line, 8, "F1", 31, y);
        y -= 12;
      }
    }
    y -= 9;
    COLUMNS.forEach(({ title, x }) => { page += pdfText(title, 9, "F2", x, y); });
    y -= 17;
  };
  startPage();
  for (const item of report.items) {
    const cells = [
      item.number ?? "Sem número", day(item.issuedAt), item.plate ?? "—", item.partyName ?? "—",
      money(item.amount_cents), item.status === "PROCESSING" && item.isStuck ? "Parada na prefeitura" : STATUS[item.status],
    ].map((value, index) => lines(value, COLUMNS[index]!.width));
    const lineCount = Math.max(...cells.map((cell) => cell.length));
    for (let index = 0; index < lineCount; index++) {
      if (y < 45) startPage();
      COLUMNS.forEach(({ x }, column) => {
        const value = cells[column]?.[index];
        if (value) page += pdfText(value, 8, "F1", x, y);
      });
      y -= 12;
    }
  }
  if (y < 76) startPage();
  page += pdfText("Quantidade de notas", 9, "F2", 31, y - 10);
  page += pdfText(integer.format(report.total_items), 9, "F1", 185, y - 10);
  page += pdfText("Valor total", 9, "F2", 31, y - 25);
  page += pdfText(money(report.total_amount_cents), 9, "F1", 185, y - 25);
  pages.push(page);
  return writePdf(pages, logo);
}
