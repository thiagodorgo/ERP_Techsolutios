import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { createDefaultNotificationEdictService, type NotificationEdictService } from "./notification-edict.service.js";
import type { ReportExportFile } from "./report.types.js";
import { parseNotificationEdictFilters, parsePagination } from "./report.validators.js";

export type NotificationEdictServiceResolver = () => Promise<NotificationEdictService>;

export class NotificationEdictController {
  constructor(private readonly resolveService: NotificationEdictServiceResolver = createDefaultNotificationEdictService) {}

  // GET /reports/notification-edicts (gate reports:read) — lista JSON do edital mensal.
  async listNotificationEdicts(request: Request) {
    const service = await this.resolveService();
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    return { data: await service.list(actor, parseNotificationEdictFilters(query), parsePagination(query)) };
  }

  // GET /reports/notification-edicts/print (gates reports:read + reports:export) — documento síncrono
  // (não passa pela fila de exportação: o conjunto é pequeno por contrato). Default status=DUE no serviço.
  async printNotificationEdicts(request: Request): Promise<{ status: number; file: ReportExportFile }> {
    const service = await this.resolveService();
    const actor = requireTenantContext(request);
    const query = request.query as Record<string, unknown>;
    const filters = parseNotificationEdictFilters(query);
    const file = await service.print(actor, filters);
    await recordRequestAuditBestEffort(request, {
      action: "reports.notification_edict.exported",
      resourceType: "notification_edict_report",
      outcome: "success",
      severity: "info",
      // Allowlist do RBAC_MATRIX §reports:export: usuário fica no envelope autenticado; metadata só traz
      // os filtros validados, o formato fixo desta rota e a quantidade efetivamente exportada.
      metadata: { filters, format: "html", quantity: file.rowCount },
    });
    return { status: 200, file };
  }
}
