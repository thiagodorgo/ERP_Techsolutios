import { toImpoundProcessListDto } from "../impound/impound.dto.js";
import { createDefaultImpoundService } from "../impound/impound.service.js";
import { parseOptionalStatus, readOptionalBoolean } from "../impound/impound.validators.js";
import { ExportJobStore, ImmediateExportExecutor } from "./report.export-jobs.js";
import { buildTabularExport } from "./report.export.tabular.js";
import { createDefaultReportService, SYNC_EXPORT_LIMIT } from "./report.service.js";
import { ReportError, type ReportActor, type ReportExportFile } from "./report.types.js";
import { parseExportFormat } from "./report.validators.js";

const PAGE_LIMIT = 100; // Limite da lista de processos.
const HEADERS = ["Identificação", "Lacre", "Fabricante", "Modelo", "Cor", "Proprietário", "Documento de remoção", "Situação", "Entrada", "Pátio", "Autoridade solicitante"];
const FILTERS = new Set(["format", "include_eligible", "status", "yard_id", "authority", "restriction_type", "search"]);
const kind = "release_queue";

type ExportResult = { status: 200; file: ReportExportFile } | { status: 202; jobId: string };

export class ReleaseQueueReport {
  constructor(
    private readonly impound = createDefaultImpoundService,
    private readonly reports = createDefaultReportService,
    private readonly jobs = new ExportJobStore(),
    private readonly executor = new ImmediateExportExecutor(),
    private readonly syncLimit = SYNC_EXPORT_LIMIT,
  ) {}

  async request(actor: ReportActor, query: Record<string, unknown>): Promise<ExportResult> {
    if (Object.entries(query).some(([key, value]) => !FILTERS.has(key) || typeof value !== "string")) {
      throw new ReportError(400, "REPORT_INVALID_REQUEST", "unexpected_filter", "Os filtros da fila de liberações são inválidos.");
    }
    const format = query.format === "print" ? "print" : parseExportFormat(query.format);
    const eligible = readOptionalBoolean(query.include_eligible);
    const statuses = ["RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR", ...(eligible ? ["ACTIVE_CUSTODY"] : [])];
    const status = parseOptionalStatus(query.status);
    if (status && !statuses.includes(status)) {
      throw new ReportError(400, "REPORT_INVALID_REQUEST", "invalid_release_status", "A situação não pertence à seleção de liberações.");
    }
    const authority = typeof query.authority === "string" ? query.authority : undefined;
    const search = typeof query.search === "string" ? query.search.trim().toLowerCase() : "";
    const unassigned = query.yard_id === "none";
    const filters = {
      yard_id: unassigned ? undefined : query.yard_id,
      authority: authority || undefined,
      restriction_type: query.restriction_type,
    };

    const impound = await this.impound();
    const { key, list } = await impound.releaseQueueExportView(actor);
    const pages = await Promise.all((status ? [status] : statuses).map(async (status) => ({
      status,
      total: (await list({ ...filters, status, limit: 1 })).total,
    })));
    const selectedCount = pages.reduce((total, page) => total + page.total, 0);
    const personalDataRead = actor.permissions.includes("parties:read_personal");
    async function* selectedProcesses() {
      for (const page of pages) {
        for (let offset = 0; offset < page.total; offset += PAGE_LIMIT) {
          const result = await list({ ...filters, status: page.status, limit: PAGE_LIMIT, offset });
          for (const item of toImpoundProcessListDto(result, { personalDataRead }).items) {
            if (unassigned && item.yardId !== null) continue;
            if (authority !== undefined && item.originAuthority !== authority) continue;
            const searchable = [item.vehiclePlate, item.vehicleBrand, item.vehicleModel, item.vehicleColor,
              item.ownerDisplayName, item.removalDocumentNumber, item.originAuthority].join(" ").toLowerCase();
            if (search && !searchable.includes(search)) continue;
            yield item;
          }
        }
      }
    }

    const selection = selectedProcesses();
    const selected: ReturnType<typeof toImpoundProcessListDto>["items"][number][] = [];
    const hasPostFilter = unassigned || authority !== undefined || Boolean(search);
    // Sem filtro após a leitura, o próprio total do banco decide. Nos demais casos, lemos só até provar
    // que a seleção passou do limite e retomamos a mesma paginação se precisarmos preparar o arquivo na fila.
    const aboveLimitByCount = !hasPostFilter && selectedCount > this.syncLimit;
    if (!aboveLimitByCount) {
      while (selected.length <= this.syncLimit) {
        const next = await selection.next();
        if (next.done) break;
        selected.push(next.value);
      }
    }

    const generate = async () => {
      for await (const item of selection) selected.push(item);
      const report = await this.reports();
      const options = await report.listScopes(actor);
      if ((await impound.releaseQueueExportView(actor)).key !== key) throw unavailable();
      const yards = new Map(("yards" in options ? options.yards : []).map(({ id, label }) => [id, label]));
      const rows = selected.map((item) => [
        item.vehiclePlate ?? (item.vehicleUnidentified ? "Não identificado" : "Sem placa informada"),
        item.sealNumber ?? "", item.vehicleBrand ?? "", item.vehicleModel ?? "", item.vehicleColor ?? "",
        item.ownerDisplayName ?? "", item.removalDocumentNumber ?? "", item.statusLabel,
        item.enteredAt?.slice(0, 10) ?? "", item.yardId ? yards.get(item.yardId) ?? "Pátio" : "Sem pátio",
        item.originAuthority,
      ]);
      const file = format === "print" ? buildPrint(rows) : buildTabularExport(format, HEADERS, rows, null, "liberacoes");
      await report.recordReleaseQueueExport(actor, format, file.rowCount).catch(() => { throw unavailable(); });
      return file;
    };
    if (!aboveLimitByCount && selected.length <= this.syncLimit) return { status: 200, file: await generate() };

    const jobId = this.jobs.enqueue(actor.tenantId, actor.userId, kind, key);
    this.executor.schedule(async () => {
      try {
        this.jobs.markReady(jobId, await generate());
      } catch {
        this.jobs.markFailed(jobId);
      }
    });
    return { status: 202, jobId };
  }

  async get(actor: ReportActor, jobId: string): Promise<ExportResult> {
    const job = this.jobs.get(jobId, actor, kind);
    if (!job || job.scopeKey !== (await (await this.impound()).releaseQueueExportView(actor)).key) {
      throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    }
    if (job.status === "failed") throw unavailable();
    return job.status === "ready" && job.file ? { status: 200, file: job.file } : { status: 202, jobId };
  }
}

function unavailable() {
  return new ReportError(503, "REPORT_EXPORT_UNAVAILABLE", "export_failed", "Não foi possível gerar a exportação.");
}

function buildPrint(rows: readonly (readonly string[])[]): ReportExportFile {
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const headers = HEADERS.map((value) => `<th scope="col">${escape(value)}</th>`).join("");
  const lines = rows.map((row) => `<tr>${row.map((value) => `<td>${escape(value)}</td>`).join("")}</tr>`).join("");
  const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Liberações</title>
<style>@page{size:A4 landscape}body{font:10pt sans-serif}table{border-collapse:collapse;width:100%}td,th{border:1px solid;padding:4px;text-align:left}tr{break-inside:avoid}</style>
<h1>Liberações</h1><table><thead><tr>${headers}</tr></thead><tbody>${lines}</tbody></table></html>`;
  return { body: Buffer.from(html), contentType: "text/html; charset=utf-8", fileName: "liberacoes.html", rowCount: rows.length };
}
