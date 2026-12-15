import type { NotificationEdictItem } from "./notification-edict.types.js";
import type { ReportExportFile } from "./report.types.js";

// B-LEG-M13-05a — documento de impressão do edital mensal: HTML INERTE A4-paisagem (sem script, sem
// recurso externo, sem formulário/link clicável — só um <style> com @page para o papel e uma tabela).
// O CSP `sandbox` da rota /print e os cabeçalhos private,no-store,nosniff ficam na CAMADA DE ROTA;
// aqui o documento é só o corpo escapado. O allowlist DTO (NotificationEdictItem) já vem pronto do
// serviço — nada de tenant_id/processId/CPF/renavam/endereço entra no papel.

const COLUMNS = ["DRV", "Proprietário", "Credor", "Placa", "Chassi", "Marca", "Modelo", "Cor", "Vencimento", "Situação", "Canal"] as const;

export function buildNotificationEdictDocument(input: {
  readonly items: readonly NotificationEdictItem[];
  readonly total: number;
  readonly month: string;
}): ReportExportFile {
  const head = `<tr>${COLUMNS.map((column) => `<th>${html(column)}</th>`).join("")}</tr>`;
  const body = input.items.map((item) => {
    const cells = [
      item.drv,
      item.ownerName,
      item.creditorName,
      item.plate,
      item.chassis,
      item.brand,
      item.model,
      item.color,
      isoDate(item.dueAt),
      item.statusLabel,
      item.channelLabel ?? "",
    ];
    return `<tr>${cells.map((cell) => `<td>${html(cell ?? "")}</td>`).join("")}</tr>`;
  }).join("");

  const htmlDocument = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<title>Edital mensal ${html(input.month)}</title>
<style>@page { size: A4 landscape; margin: 12mm; }</style>
</head>
<body>
<table class="edital">
<caption>Edital mensal — ${html(input.month)} (${input.total} registro${input.total === 1 ? "" : "s"})</caption>
<thead>${head}</thead>
<tbody>${body}</tbody>
</table>
<style>
table.edital { border-collapse: collapse; width: 100%; font: 11px/1.3 sans-serif; }
table.edital caption { text-align: left; font-weight: 600; margin-bottom: 8px; }
table.edital th, table.edital td { border: 1px solid #444; padding: 3px 6px; text-align: left; white-space: nowrap; }
table.edital th { background: #ececec; font-weight: 600; }
</style>
</body>
</html>`;

  return {
    body: Buffer.from(htmlDocument, "utf8"),
    contentType: "text/html; charset=utf-8",
    fileName: `edital-mensal-${input.month}.html`,
    rowCount: input.items.length,
  };
}

// Mesma semântica de escaping dos XML/CSV de report.export.ts: & < > " — inerte contra injeção de markup.
function html(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}