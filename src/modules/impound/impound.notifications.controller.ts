import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import {
  toProcessNotificationDto,
  toProcessNotificationListDto,
  toRegisterPerformedDto,
  toToNotifyResultDto,
  toTrailResultDto,
} from "./impound.notifications.dto.js";
import type { NotificationService } from "./impound.notifications.service.js";
import {
  toNotificationDispatchDto,
  toNotificationLetterDto,
} from "./impound.notification-dispatch.dto.js";
import { NotificationDispatchError } from "./impound.notification-dispatch.types.js";

export type NotificationServiceResolver = () => Promise<NotificationService>;

export class NotificationController {
  constructor(private readonly resolveService: NotificationServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const notifications = await service.list(
      actor,
      readRouteParam(request.params.processId),
    );
    return { body: toProcessNotificationListDto(notifications) };
  }

  // B-LEG-M01-08 — filas da organização (só leitura; sem auditoria de leitura, como as demais listas do pátio).
  async listToNotify(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.listToNotify(
      actor,
      (request.query ?? {}) as Record<string, unknown>,
    );
    return { body: toToNotifyResultDto(result) };
  }

  async listTrail(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.listTrail(
      actor,
      (request.query ?? {}) as Record<string, unknown>,
    );
    return { body: toTrailResultDto(result) };
  }

  async issue(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const notification = await service.issue(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.notificationId),
      request.body ?? {},
    );
    // Auditoria best-effort SEM PII (§2.8): só id/kind/channel/status — NUNCA recipient_ref/file_url/storage_key.
    await recordRequestAuditBestEffort(request, {
      action: "impound.notification.issued",
      resourceType: "process_notification",
      resourceId: notification.id,
      outcome: "success",
      severity: "info",
      metadata: {
        kind: notification.kind,
        channel: notification.channel ?? null,
        status: notification.status,
      },
    });
    const withDelivery = service.dispatchService && notification.kind !== "REPAIR_PRESENTATION_OVERDUE"
      ? {
          ...notification,
          delivery: await service.dispatchService.summary(
            actor.tenantId,
            notification.processId,
            notification.id,
          ),
        }
      : notification;
    return { data: toProcessNotificationDto(withDelivery) };
  }

  // B-LEG-M05-06 F1 — POST .../notifications/register-performed. O corpo NUNCA fornece kind nem organização.
  async registerPerformed(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const notification = await service.registerPerformed(
      actor,
      readRouteParam(request.params.processId),
      request.body ?? {},
    );
    // Auditoria best-effort SÓ após sucesso, allowlist §2.8: id/kind/channel/status — NUNCA recipient_ref/AR/prova/pessoa.
    await recordRequestAuditBestEffort(request, {
      action: "impound.notification.registered_performed",
      resourceType: "process_notification",
      resourceId: notification.id,
      outcome: "success",
      severity: "info",
      metadata: {
        kind: notification.kind,
        channel: notification.channel ?? null,
        status: notification.status,
      },
    });
    return { status: 201, data: toRegisterPerformedDto(notification) };
  }

  async waive(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const notification = await service.waive(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.notificationId),
      request.body ?? {},
    );
    // §2.8: só id/kind/status no metadata (nunca o texto do reason, que pode conter contexto).
    await recordRequestAuditBestEffort(request, {
      action: "impound.notification.waived",
      resourceType: "process_notification",
      resourceId: notification.id,
      outcome: "success",
      severity: "info",
      metadata: { kind: notification.kind, status: notification.status },
    });
    return { data: toProcessNotificationDto(notification) };
  }

  async listDispatches(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const rows = await this.dispatches(service).list(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.notificationId),
    );
    return {
      body: { items: rows.map((row) => toNotificationDispatchDto(row, actor)) },
    };
  }
  async createDispatch(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await this.dispatches(service).create(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.notificationId),
      request.body ?? {},
    );
    await recordRequestAuditBestEffort(request, {
      action: "impound.notification.dispatched",
      resourceType: "process_notification_dispatch",
      resourceId: result.dispatch.id,
      outcome: "success",
      severity: "info",
      metadata: {
        channel: result.dispatch.channel,
        sequence: result.dispatch.sequence,
      },
    });
    return {
      status: result.replayed ? 200 : 201,
      data: toNotificationDispatchDto(result.dispatch, actor),
    };
  }
  async returnDispatch(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const row = await this.dispatches(service).recordReturn(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.notificationId),
      readRouteParam(request.params.dispatchId),
      request.body ?? {},
    );
    await recordRequestAuditBestEffort(request, {
      action: "impound.notification.returned",
      resourceType: "process_notification_dispatch",
      resourceId: row.id,
      outcome: "success",
      severity: "info",
      metadata: { result: row.result ?? null, sequence: row.sequence },
    });
    return { data: toNotificationDispatchDto(row, actor) };
  }
  async voidDispatch(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const row = await this.dispatches(service).void(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.notificationId),
      readRouteParam(request.params.dispatchId),
      request.body ?? {},
    );
    await recordRequestAuditBestEffort(request, {
      action: "impound.notification.dispatch_voided",
      resourceType: "process_notification_dispatch",
      resourceId: row.id,
      outcome: "success",
      severity: "info",
      metadata: { sequence: row.sequence },
    });
    return { data: toNotificationDispatchDto(row, actor) };
  }
  async letter(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    if (request.query.seal_attachment_id !== undefined) {
      const file = await this.dispatches(service).letterSealImage(
        actor, readRouteParam(request.params.processId), readRouteParam(request.params.notificationId),
        request.query,
      );
      return { file, headers: { "Cache-Control": "private, no-store" } };
    }
    const canReadPersonal = actor.permissions.includes("parties:read_personal");
    const result = await this.dispatches(service).letter(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.notificationId),
      request.body ?? {},
      canReadPersonal,
    );
    return {
      headers: { "Cache-Control": "no-store" },
      body: toNotificationLetterDto(result),
    };
  }

  private dispatches(service: NotificationService) {
    if (!service.dispatchService)
      throw new NotificationDispatchError(
        503,
        "NOTIFICATION_UNAVAILABLE",
        "recipient_resolution_unavailable",
        "Notification dispatch service is unavailable.",
      );
    return service.dispatchService;
  }

  private async resolveServiceWithActor(request: Request) {
    return [
      await this.resolveService(),
      requireTenantContext(request),
    ] as const;
  }
}
