import { createDefaultNoticeEdictRepository, loadNoticeEdictPreview, type NoticeEdictRepository } from "../impound/impound.notification-edict.service.js";
import {
  AntiAbuse,
  type PortalAccessLogRepository,
} from "../portal-shared/index.js";
import { AuthorityPortalReadContextResolver, type AuthorityReadContext } from "./authority-portal-read-context.js";
import type { AuthorityPortalQueueCredentialReader } from "./authority-portal-queue.repository.js";
import {
  NotificationEdictService,
  resolveOrganizationTimezone,
} from "../reports/notification-edict.service.js";
import {
  NOTIFICATION_EDICT_KIND,
  type NotificationEdictQuery,
  type NotificationEdictResult,
  type NotificationEdictStatus,
} from "../reports/notification-edict.types.js";
import { civilMonthRangeUtc } from "../reports/report.validators.js";
import type { ReportExportFile } from "../reports/report.types.js";
import {
  createDefaultMonthlyAuthorityService, type MonthlyAuthorityServiceResolver,
} from "../reports/monthly-authority.service.js";
import type { MonthlyAuthorityFilters } from "../reports/monthly-authority.validators.js";
import type { AuthorityPortalReadContextRequest } from "./authority-portal-read-context.js";

// B-LEG-M13-05a — edital mensal e documento, braço PORTAL da autoridade (reports:org:read CONTRATUAL). A
// fronteira de autorização é a MESMA das filas B-LEG-M09-02 (§5.2), reutilizada via AuthorityPortalReadContextResolver:
// sessão JWE authority a CADA requisição; credencial ACTIVE por-requisição; escopo = unidade da credencial +
// descendentes (SEM unidade ⇒ VAZIO, fail-closed); 401 uniforme sem oráculo; anti-abuso por sessão+IP; log com
// allowlist. O escopo é SEMPRE `authority_unit_id` da credencial — `branch_id`/`yard_id` NÃO são aceitos do
// cliente (o filtro do cliente não amplia: T-ED-08).
//
// Log de acesso: a coluna PortalAccessLog.action tem um CHECK fechado em banco e o PR desta fatia NÃO pode tocar
// `prisma/**` (nenhuma migração autorizada). Acrescentar uma ação nova (ex.: "EDICT_LISTED") exigiria ampliar o
// CHECK `portal_access_logs_action_chk` — PROIBIDO. Por isso o edital REUSA a ação existente "QUEUE_LISTED"
// (a "leitura de lista da autoridade"), tanto na lista quanto no documento de impressão; decisão obrigatória,
// registrada no diário.

export type AuthorityReportDeps = {
  readonly tenantId: string; // binding de deploy (PORTAL_TENANT_ID) — NUNCA do corpo/query
  readonly credentials: AuthorityPortalQueueCredentialReader;
  readonly units: { descendantUnitIds(tenantId: string, rootId: string): Promise<readonly string[]> };
  readonly accessLog: PortalAccessLogRepository;
  readonly antiAbuse: AntiAbuse;
  readonly logSecret: string;
  readonly sessionSecret: string;
  readonly minLatencyMs: number;
  readonly edicts: NotificationEdictService;
  readonly noticeEdicts?: NoticeEdictRepository;
  readonly monthlyInformation?: MonthlyAuthorityServiceResolver;
  readonly now?: () => number;
};

export type PortalReportRequestContext = {
  readonly authorization?: string;
  readonly ip: string;
  readonly userAgent?: string;
  readonly month: string; // competência civil "YYYY-MM" (validada no controller)
  readonly status?: NotificationEdictStatus;
  readonly limit: number;
  readonly offset: number;
};

export type PortalReportResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "session_invalid" }
  | { readonly kind: "rate_limited" };

export type PortalMonthlyInformationOperation =
  | { readonly kind: "list"; readonly filters: MonthlyAuthorityFilters; readonly page: { limit: number; offset: number } }
  | { readonly kind: "export"; readonly filters: MonthlyAuthorityFilters }
  | { readonly kind: "job"; readonly jobId: string };

export class AuthorityReportService {
  private readonly clock: () => number;
  private readonly readContext: AuthorityPortalReadContextResolver;

  constructor(private readonly deps: AuthorityReportDeps) {
    this.clock = deps.now ?? (() => Date.now());
    this.readContext = new AuthorityPortalReadContextResolver({
      tenantId: deps.tenantId,
      credentials: deps.credentials,
      units: deps.units,
      accessLog: deps.accessLog,
      antiAbuse: deps.antiAbuse,
      logSecret: deps.logSecret,
      sessionSecret: deps.sessionSecret,
      now: deps.now,
    });
  }

  async monthlyInformation(ctx: AuthorityPortalReadContextRequest, operation: PortalMonthlyInformationOperation) {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const service = await (this.deps.monthlyInformation ?? createDefaultMonthlyAuthorityService)();
    const access = { kind: "portal" as const, tenantId: this.deps.tenantId, context: authorized };
    const value = await this.performMonthlyOperation(service, access, ctx, operation);
    await this.readContext.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok" as const, value });
  }

  private performMonthlyOperation(
    service: Awaited<ReturnType<MonthlyAuthorityServiceResolver>>,
    access: { readonly kind: "portal"; readonly tenantId: string; readonly context: AuthorityReadContext },
    ctx: AuthorityPortalReadContextRequest,
    operation: PortalMonthlyInformationOperation,
  ) {
    switch (operation.kind) {
      case "list": return service.list(access, operation.filters, operation.page);
      case "job": return service.getExport(access, operation.jobId);
      case "export":
        return service.requestExport(access, operation.filters, async () => {
          const current = await this.readContext.resolve(ctx, "QUEUE_LISTED");
          if ("kind" in current || current.credentialId !== access.context.credentialId) return null;
          return { ...access, context: current };
        });
    }
  }

  async monthlyEdicts(ctx: PortalReportRequestContext) {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const repository = this.deps.noticeEdicts ?? await createDefaultNoticeEdictRepository();
    const value = await loadNoticeEdictPreview(repository, ctx.month, { tenantId: this.deps.tenantId, unitIds: authorized.unitIds }, false);
    await this.readContext.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok" as const, value });
  }

  // A lista usa o mês civil do pátio de entrada para notificações vivas.
  // Sem `status`, lista os quatro estados para as unidades autorizadas. Preserva o piso de latência
  // das filas.
  async listEdicts(ctx: PortalReportRequestContext): Promise<PortalReportResult<NotificationEdictResult>> {
    const startMs = this.clock();
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const query = await this.buildQuery(authorized, ctx);
    const result = await this.deps.edicts.listFromQuery(query);
    await this.readContext.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value: result });
  }

  // GET /reports/notification-edicts/print — documento HTML inerte. MESMA regra do ERP: default do DOCUMENTO
  // = status DUE quando o cliente não filtra.
  async printEdicts(ctx: PortalReportRequestContext): Promise<PortalReportResult<ReportExportFile>> {
    const startMs = this.clock();
    const status: NotificationEdictStatus = ctx.status ?? "DUE";
    const authorized = await this.readContext.resolve(ctx, "QUEUE_LISTED");
    if ("kind" in authorized) return this.settle(startMs, authorized);
    const query = await this.buildQuery(authorized, { ...ctx, status });
    const file = await this.deps.edicts.documentFromQuery(query);
    await this.readContext.log("QUEUE_LISTED", "AUTHORIZED", authorized);
    return this.settle(startMs, { kind: "ok", value: file });
  }

  // A janela da organização vale para fichas históricas e notificações sem fuso de entrada.
  // O conjunto de unidades vem da credencial autorizada.
  private async buildQuery(authorized: AuthorityReadContext, ctx: PortalReportRequestContext): Promise<NotificationEdictQuery> {
    const timeZone = await resolveOrganizationTimezone(this.deps.tenantId);
    const { from, toExclusive } = civilMonthRangeUtc(ctx.month, timeZone);
    return {
      tenantId: this.deps.tenantId,
      month: ctx.month,
      kind: NOTIFICATION_EDICT_KIND,
      from,
      toExclusive,
      useProcessTimezone: true,
      ...(ctx.status !== undefined ? { status: ctx.status } : {}),
      unitIds: authorized.unitIds,
      limit: ctx.limit,
      offset: ctx.offset,
    };
  }

  // Piso de latência constante em TODOS os desfechos (mesmo padrão das filas).
  private async settle<T>(startMs: number, result: T): Promise<T> {
    const remaining = this.deps.minLatencyMs - (this.clock() - startMs);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    return result;
  }
}
