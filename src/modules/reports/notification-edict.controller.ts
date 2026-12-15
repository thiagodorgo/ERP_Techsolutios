import type { Request } from "express";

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
    return { status: 200, file: await service.print(actor, parseNotificationEdictFilters(query)) };
  }
}