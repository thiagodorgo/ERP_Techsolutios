import { toImpoundProcessListDto } from "../impound/impound.dto.js";
import { createDefaultImpoundService } from "../impound/impound.service.js";
import { ExportJobStore, ImmediateExportExecutor } from "./report.export-jobs.js";
import { buildProcessMovementsExport, type ProcessSheetRow } from "./report.process.export.js";
import { createDefaultReportService, SYNC_EXPORT_LIMIT } from "./report.service.js";
import { ReportError, type ReportActor, type ReportExportFile } from "./report.types.js";
import { parseExportFormat } from "./report.validators.js";

const PAGE = 100;
const KIND = "process_sheet";
const FILTERS = new Set(["format", "profile", "limit", "offset", "queue", "status", "yard_id", "branch_id", "uop_id", "profile_id",
  "supplier_id", "tow_driver_id", "vehicle_type_id", "financial_institution_id", "financed", "plate", "search", "authority",
  "period_start", "period_end", "period_field", "nfse_situation", "restriction_type", "missing_required_entry_photos",
  "kind", "destination_type", "yard_days_min", "yard_days_max", "sort_by", "sort_dir", "group", "person_gap", "without_auction_lot"]);
type ExportResult = { status: 200; file: ReportExportFile } | { status: 202; jobId: string };
export type ReadProcessSheetHistoricalNumbers = (actor: ReportActor, processIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
const unavailable = () => new ReportError(503, "REPORT_EXPORT_UNAVAILABLE", "export_failed", "Não foi possível gerar a planilha de Processos. Atualize a lista e tente novamente.");

/** Perfil dedicado. A consulta e o recorte são os da lista de Processos, sem o período padrão do relatório de movimentações. */
export class ProcessSheetReport {
  constructor(
    private readonly impound = createDefaultImpoundService,
    private readonly reports = createDefaultReportService,
    private readonly jobs = new ExportJobStore(),
    private readonly executor = new ImmediateExportExecutor(),
    private readonly syncLimit = SYNC_EXPORT_LIMIT,
    private readonly history?: ReadProcessSheetHistoricalNumbers,
  ) {}

  private assertRead(actor: ReportActor) {
    if (!(["impound:read", "reports:read", "reports:export", "screen:reports.processMovements"] as const).every((key) => actor.permissions.includes(key))) {
      throw new ReportError(403, "REPORT_FORBIDDEN", "permission_required", "Seu perfil não pode gerar a planilha de Processos.");
    }
  }

  async request(actor: ReportActor, query: Record<string, unknown>): Promise<ExportResult> {
    this.assertRead(actor);
    if (Object.entries(query).some(([key, value]) => !FILTERS.has(key) || typeof value !== "string") || query.profile !== KIND) {
      throw new ReportError(400, "REPORT_INVALID_REQUEST", "unexpected_filter", "Os filtros da planilha de Processos são inválidos.");
    }
    const format = parseExportFormat(query.format);
    const { format: _format, profile: _profile, limit: _limit, offset: _offset, ...filters } = query;
    const impound = await this.impound();
    const view = await impound.processSheetExportView(actor);
    const count = (await view.list({ ...filters, limit: 1, offset: 0 })).total;
    if (!Number.isSafeInteger(count) || count < 0) throw unavailable();
    const personalDataRead = actor.permissions.includes("parties:read_personal");
    const fiscalRead = actor.permissions.includes("fiscal_documents:read");
    const generate = async () => {
      const rows: ProcessSheetRow[] = [];
      const ids = new Set<string>();
      for (let offset = 0; offset < count; offset += PAGE) {
        const page = await view.list({ ...filters, limit: PAGE, offset });
        if (page.total !== count || page.items.length !== Math.min(PAGE, count - offset)) throw unavailable();
        const facts = new Map(page.facts.map((fact) => [fact.processId, fact]));
        const dtos = new Map(toImpoundProcessListDto(page, { personalDataRead }).items.map((item) => [item.id, item]));
        // Fonte histórica precisa ser medida: ausência do leitor não significa que o veículo não tinha DF-e.
        if (fiscalRead && !this.history) throw unavailable();
        const historicalNumbers = fiscalRead ? await this.history!(actor, page.items.map(({ id }) => id)) : new Map<string, string>();
        for (const item of page.items) {
          if (ids.has(item.id)) throw unavailable();
          ids.add(item.id);
          const fact = facts.get(item.id);
          const dto = dtos.get(item.id);
          if (!fact || !dto) throw unavailable();
          const currentNumbers = fiscalRead ? (item.nfse?.lines ?? []).flatMap((line) => line.number ? [line.number] : []) : [];
          const historicalNumber = historicalNumbers.get(item.id);
          const fiscalNumbers = [...new Set([...currentNumbers, ...(historicalNumber ? [historicalNumber] : [])])].sort().join(", ");
          rows.push({
            id: item.id, plate: dto.vehiclePlate, brand: dto.vehicleBrand, model: dto.vehicleModel,
            drv: dto.removalDocumentNumber, ownerName: null, status: item.status, statusLabel: dto.statusLabel,
            yardName: fact.yardName ?? null, enteredAt: item.enteredAt ?? null, releasedAt: item.releasedAt ?? null,
            vehicleTypeId: item.vehicleTypeId ?? null, vehicleTypeName: fact.vehicleTypeName ?? item.vehicleTypeName ?? null,
            branchName: null, uopName: null, profileName: null, originAuthority: "", entryCount: item.entryCount ?? 1,
            sealNumber: dto.sealNumber ?? "", chassis: dto.vehicleChassis ?? "",
            entryPhotos: fact.photos.filter(({ stage }) => stage === "ENTRY").length,
            exitPhotos: fact.photos.filter(({ stage }) => stage === "EXIT").length, fiscalNumbers,
          });
        }
      }
      if (rows.length !== count || (await impound.processSheetExportView(actor)).key !== view.key) throw unavailable();
      const file = buildProcessMovementsExport(format, rows, personalDataRead, KIND);
      await (await this.reports()).recordProcessSheetExport(actor, format, rows.length).catch(() => { throw unavailable(); });
      return file;
    };
    if (count <= this.syncLimit) return { status: 200, file: await generate() };
    const jobId = this.jobs.enqueue(actor.tenantId, actor.userId, KIND, view.key);
    this.executor.schedule(async () => {
      try { this.jobs.markReady(jobId, await generate()); }
      catch { this.jobs.markFailed(jobId); }
    });
    return { status: 202, jobId };
  }

  async get(actor: ReportActor, jobId: string): Promise<ExportResult> {
    this.assertRead(actor);
    const job = this.jobs.get(jobId, actor, KIND);
    const view = await (await this.impound()).processSheetExportView(actor);
    if (!job || job.scopeKey !== view.key) throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A planilha não foi encontrada.");
    if (job.status === "failed") throw unavailable();
    return job.status === "ready" && job.file ? { status: 200, file: job.file } : { status: 202, jobId };
  }
}
