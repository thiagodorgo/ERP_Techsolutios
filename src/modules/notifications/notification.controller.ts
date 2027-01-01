import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { runFleetAlerts, selectFleetAlertRecipients } from "./fleet-alerts.runner.js";
import { hiddenFleetSources } from "./fleet-notice-access.js";
import { toNotificationDto } from "./notification.dto.js";
import type { NotificationService } from "./notification.service.js";
import {
  NOTIFICATION_MUTED_FILTERS,
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_STATUSES,
  NotificationError,
  type ListNotificationFilters,
} from "./notification.types.js";

export type NotificationServiceResolver = () => Promise<NotificationService>;

export class NotificationController {
  constructor(private readonly resolveService: NotificationServiceResolver) {}

  async listMyNotifications(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const notifications = await service.listMyNotifications(actor, parseNotificationFilters(request.query));

    return {
      data: notifications.map(toNotificationDto),
    };
  }

  async countUnread(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const count = await service.countUnread(actor);

    return {
      data: {
        count,
      },
    };
  }

  async markAsRead(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const notification = await service.markAsRead(actor, readRouteParam(request.params.notificationId));

    return {
      data: toNotificationDto(notification),
    };
  }

  async markAllAsRead(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const count = await service.markAllAsRead(actor);

    return {
      data: {
        updated: count,
      },
    };
  }

  async archive(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const notification = await service.archiveNotification(actor, readRouteParam(request.params.notificationId));

    return {
      data: toNotificationDto(notification),
    };
  }

  /**
   * F10 — runs the four fleet-alert producers for the authenticated tenant.
   * Tenant comes from the claim (any body `tenantId` is ignored). Recipients are
   * the tenant's active management-role users; Fleet alerts only reach who holds the
   * matching Fleet screen. Idempotent: re-running in the same window creates no
   * duplicates. Records a best-effort audit log. The totals in the response skip the
   * Fleet sources the caller cannot see.
   */
  async runFleetAlerts(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const recipients = selectFleetAlertRecipients(
      await service.listRecipientCandidates(actor.tenantId),
    );
    const ranAt = new Date();
    const summary = await runFleetAlerts({
      tenantId: actor.tenantId,
      recipients,
      now: ranAt,
    });

    await recordRequestAuditBestEffort(request, {
      action: "notifications.fleet_alerts_ran",
      resourceType: "fleet_alerts",
      outcome: "success",
      severity: "info",
      metadata: {
        recipients: recipients.length,
        maintenance: summary.maintenance,
        fines: summary.fines,
        insurance: summary.insurance,
        reorder: summary.reorder,
      },
    });

    const hidden = hiddenFleetSources(actor.permissions);

    return {
      data: {
        ...summary,
        maintenance: hidden.includes("maintenance_order") ? 0 : summary.maintenance,
        fines: hidden.includes("fine") ? 0 : summary.fines,
        insurance: hidden.includes("insurance_policy") ? 0 : summary.insurance,
        ranAt,
      },
    };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}

function parseNotificationFilters(query: Request["query"]): ListNotificationFilters {
  return {
    status: parseEnum(query.status, NOTIFICATION_STATUSES, "status"),
    severity: parseEnum(query.severity, NOTIFICATION_SEVERITIES, "severity"),
    type: parseOptionalString(query.type),
    sourceType: parseOptionalString(query.sourceType),
    limit: parseLimit(query.limit),
    offset: parseOffset(query.offset),
    // F6 — sino (padrão exclude), filtro "Silenciadas" da central (only) e nada-se-perde (include).
    muted: parseEnum(query.muted, NOTIFICATION_MUTED_FILTERS, "muted"),
  };
}

function parseEnum<TValue extends string>(
  value: unknown,
  allowed: readonly TValue[],
  field: string,
): TValue | undefined {
  const normalized = parseOptionalString(value);
  if (!normalized) return undefined;
  if (allowed.includes(normalized as TValue)) return normalized as TValue;

  throw new NotificationError(400, "NOTIFICATION_FILTER_INVALID", "invalid_filter", `${field} filter is invalid.`);
}

function parseOptionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

function parseOffset(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new NotificationError(400, "NOTIFICATION_FILTER_INVALID", "invalid_offset", "offset must be a non-negative integer.");
  }
  return parsed;
}

function parseLimit(value: unknown): number | undefined {
  const normalized = parseOptionalString(value);
  if (!normalized) return undefined;
  const parsed = Number.parseInt(normalized, 10);

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new NotificationError(400, "NOTIFICATION_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }

  return parsed;
}
