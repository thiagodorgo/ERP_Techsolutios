import type { NotificationService } from "../notifications/notification.service.js";
import type { Notification } from "../notifications/notification.types.js";
import type { MaintenanceOrderRepository } from "./maintenance-order.repository.js";

const DEFAULT_WINDOW_DAYS = 7;
const MILLIS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * R2.2 — idempotent "maintenance due" notification job. Finds `preventiva`
 * orders still `agendada` whose `scheduled_for` falls within the next
 * `windowDays` (default 7), tenant-scoped, and creates ONE `Notification` per
 * recipient via the existing NotificationService with a STABLE idempotencyKey
 * (`maintenance_due:<maintenanceOrderId>`). Because the notification repository
 * de-duplicates on `(tenant_id, recipient_user_id, idempotency_key)`, running
 * this twice yields exactly one notification per (order, recipient).
 *
 * B-VIATURA-PATIO-BASE — cada pessoa só é avisada das manutenções que veria na lista: as das viaturas do alcance dela.
 *
 * Reuses existing storage only (Notification) — no new persistence.
 */
export type RunMaintenanceDueNotificationsContext = {
  readonly tenantId: string;
  readonly repository: MaintenanceOrderRepository;
  readonly notificationService: NotificationService;
  readonly recipientUserIds: readonly string[];
  readonly now?: Date;
  readonly windowDays?: number;
  /** B-FROTA-TRACCAR-KM — odômetro EFETIVO por viatura (leitura sem escrita; alimenta só metadados). */
  readonly resolveEffectiveOdometerByVehicle?: (
    vehicleIds: readonly string[],
  ) => Promise<ReadonlyMap<string, number>>;
};

export async function runMaintenanceDueNotifications(
  context: RunMaintenanceDueNotificationsContext,
): Promise<readonly Notification[]> {
  const now = context.now ?? new Date();
  const windowDays = context.windowDays ?? DEFAULT_WINDOW_DAYS;
  const until = new Date(now.getTime() + windowDays * MILLIS_PER_DAY);

  const dueOrders = await context.repository.listDuePreventive(context.tenantId, now, until);
  const effectiveByVehicle = context.resolveEffectiveOdometerByVehicle
    ? await context.resolveEffectiveOdometerByVehicle(dueOrders.map((order) => order.vehicleId))
    : undefined;
  const seenBy = new Map<string, ReadonlySet<string>>();
  if (dueOrders.length > 0) {
    for (const userId of context.recipientUserIds) {
      seenBy.set(userId, new Set((await context.repository.listDuePreventive(context.tenantId, now, until, userId)).map(({ id }) => id)));
    }
  }
  const created: Notification[] = [];

  for (const order of dueOrders) {
    const effectiveOdometer = effectiveByVehicle?.get(order.vehicleId);
    const dateDue = order.scheduledFor !== undefined && order.scheduledFor.getTime() >= now.getTime() && order.scheduledFor.getTime() <= until.getTime();
    const kmDue =
      order.nextDueOdometer !== undefined &&
      effectiveOdometer !== undefined &&
      effectiveOdometer >= order.nextDueOdometer;

    for (const recipientUserId of context.recipientUserIds) {
      if (!seenBy.get(recipientUserId)?.has(order.id)) continue;
      if (dateDue) {
        created.push(await context.notificationService.createNotification({
          tenantId: context.tenantId,
          recipientUserId,
          type: "maintenance.due",
          title: "Manutenção preventiva próxima",
          message: `Há uma manutenção preventiva agendada para ${order.scheduledFor?.toISOString()}.`,
          severity: "warning",
          sourceType: "maintenance_order",
          sourceId: order.id,
          actionUrl: "/fleet/maintenance",
          idempotencyKey: `maintenance_due:${order.id}`,
          metadata: { maintenanceOrderId: order.id, vehicleId: order.vehicleId, scheduledFor: order.scheduledFor },
        }));
      }

      if (kmDue) {
        created.push(await context.notificationService.createNotification({
          tenantId: context.tenantId,
          recipientUserId,
          type: "maintenance.due",
          title: "Manutenção preventiva por quilometragem",
          message: `A viatura atingiu ${effectiveOdometer} km; revisão prevista em ${order.nextDueOdometer} km.`,
          severity: "warning",
          sourceType: "maintenance_order",
          sourceId: order.id,
          actionUrl: "/fleet/maintenance",
          idempotencyKey: `maintenance_due_km:${order.id}:${order.nextDueOdometer}`,
          metadata: {
            maintenanceOrderId: order.id,
            vehicleId: order.vehicleId,
            nextDueOdometer: order.nextDueOdometer,
            effectiveOdometer,
          },
        }));
      }
    }
  }

  return created;
}
