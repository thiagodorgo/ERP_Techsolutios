import type { Permission, Role } from "../core-saas/permissions/catalog.js";
import { runFineDueNotifications } from "../fines/fine.notifications.js";
import { createDefaultFineRepository } from "../fines/fine.service.js";
import { runInsuranceRenewalNotifications } from "../insurance-policies/insurance-policy.notifications.js";
import { createDefaultInsurancePolicyRepository } from "../insurance-policies/insurance-policy.service.js";
import { runReorderPointNotifications } from "../inventory/inventory.notifications.js";
import { createDefaultInventoryRepository } from "../inventory/inventory.service.js";
import { runMaintenanceDueNotifications } from "../maintenance-orders/maintenance-order.notifications.js";
import { createDefaultMaintenanceOrderRepository } from "../maintenance-orders/maintenance-order.service.js";
import { FLEET_NOTICE_SCREENS } from "./fleet-notice-access.js";
import { createDefaultNotificationService, type NotificationService } from "./notification.service.js";
import type { NotificationRecipientCandidate } from "./notification.types.js";

/**
 * F10 — fleet-alerts orchestrator.
 *
 * The four idempotent domain producers (R2.2 maintenance due, R3.2 fine due,
 * R4.2 insurance renewal, R7.5 reorder point) already exist but were never run.
 * This app-level orchestrator wires them together: it runs each producer for a
 * tenant with its OWN default repository (the shared singleton in memory mode,
 * Prisma in `prisma` mode) plus the default NotificationService and the resolved
 * recipients, so notifications actually appear.
 *
 * Idempotency is preserved end-to-end: this orchestrator never touches the stable
 * `idempotencyKey` each producer computes, and the notification repository
 * de-duplicates on `(tenant_id, recipient_user_id, idempotency_key)`. Running it
 * twice in the same window yields the SAME notifications (no duplicates).
 */

/**
 * Management roles whose active users are candidates for these alerts. The role alone
 * is NOT enough for fine, insurance and maintenance alerts: they carry Fleet data, so
 * each one only goes to who also holds the matching Fleet screen (granted per person).
 * The reorder-point alert belongs to Inventory and keeps going to every candidate.
 */
export const FLEET_ALERT_RECIPIENT_ROLES: readonly Role[] = ["super_admin", "tenant_admin", "manager"];

export type FleetAlertRecipient = Pick<NotificationRecipientCandidate, "userId" | "permissions">;

export type RunFleetAlertsContext = {
  readonly tenantId: string;
  readonly recipients: readonly FleetAlertRecipient[];
  readonly now?: Date;
};

export type FleetAlertsSummary = {
  readonly maintenance: number;
  readonly fines: number;
  readonly insurance: number;
  readonly reorder: number;
};

/**
 * Pure selection of the fleet-alert recipients from a tenant's candidates: active
 * users holding at least one management role, de-duplicated and order-preserving.
 */
export function selectFleetAlertRecipients(
  candidates: readonly NotificationRecipientCandidate[],
): NotificationRecipientCandidate[] {
  const recipients: NotificationRecipientCandidate[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (candidate.status !== "active") continue;
    if (!candidate.roles.some((role) => FLEET_ALERT_RECIPIENT_ROLES.includes(role))) continue;
    if (seen.has(candidate.userId)) continue;

    seen.add(candidate.userId);
    recipients.push(candidate);
  }

  return recipients;
}

export function selectFleetAlertRecipientIds(candidates: readonly NotificationRecipientCandidate[]): string[] {
  return selectFleetAlertRecipients(candidates).map((candidate) => candidate.userId);
}

/** Of the management candidates, only who holds the Fleet screen that opens the content of this alert. */
function recipientIdsWithScreen(candidates: readonly FleetAlertRecipient[], screen: Permission): string[] {
  const recipients = candidates.filter((person) => person.permissions.includes(screen));
  return recipients.map((person) => person.userId);
}

/**
 * Resolves the tenant's fleet-alert recipients via the notification service's
 * recipient candidates (which query active tenant users + roles in `prisma` mode).
 * Tenant-scoped throughout.
 */
export async function resolveFleetAlertRecipients(
  tenantId: string,
  service?: NotificationService,
): Promise<NotificationRecipientCandidate[]> {
  const notificationService = service ?? (await createDefaultNotificationService());

  return selectFleetAlertRecipients(await notificationService.listRecipientCandidates(tenantId));
}

/**
 * Runs all four fleet-alert producers for a tenant and reports how many
 * notifications each touched (created OR matched an existing idempotency key —
 * stable across re-runs). Tenant-scoped; `now` is injectable for tests.
 */
export async function runFleetAlerts(context: RunFleetAlertsContext): Promise<FleetAlertsSummary> {
  const now = context.now ?? new Date();

  if (context.recipients.length === 0) {
    return { maintenance: 0, fines: 0, insurance: 0, reorder: 0 };
  }

  const notificationService = await createDefaultNotificationService();
  const [maintenanceRepository, fineRepository, insuranceRepository, inventoryRepository] = await Promise.all([
    createDefaultMaintenanceOrderRepository(),
    createDefaultFineRepository(),
    createDefaultInsurancePolicyRepository(),
    createDefaultInventoryRepository(),
  ]);

  const { createDefaultFleetAlertsEffectiveOdometerResolver } = await import(
    "../maintenance-orders/maintenance-order.fleet-odometer.js"
  );
  const resolveEffectiveOdometerByVehicle = await createDefaultFleetAlertsEffectiveOdometerResolver(
    context.tenantId,
    async (vehicleIds) => {
      const manual = new Map<string, number>();
      for (const vehicleId of vehicleIds) {
        const value = await maintenanceRepository.maxOdometerForVehicle(context.tenantId, vehicleId);
        if (value !== undefined) manual.set(vehicleId, value);
      }

      return manual;
    },
  );

  const maintenance = await runMaintenanceDueNotifications({
    tenantId: context.tenantId,
    repository: maintenanceRepository,
    notificationService,
    recipientUserIds: recipientIdsWithScreen(context.recipients, FLEET_NOTICE_SCREENS.maintenance_order),
    now,
    resolveEffectiveOdometerByVehicle,
  });

  const fines = await runFineDueNotifications({
    tenantId: context.tenantId,
    repository: fineRepository,
    notificationService,
    recipientUserIds: recipientIdsWithScreen(context.recipients, FLEET_NOTICE_SCREENS.fine),
    now,
  });

  const insurance = await runInsuranceRenewalNotifications({
    tenantId: context.tenantId,
    repository: insuranceRepository,
    notificationService,
    recipientUserIds: recipientIdsWithScreen(context.recipients, FLEET_NOTICE_SCREENS.insurance_policy),
    now,
  });

  const reorder = await runReorderPointNotifications({
    tenantId: context.tenantId,
    repository: inventoryRepository,
    notificationService,
    recipientUserIds: context.recipients.map((person) => person.userId),
    now,
  });

  return {
    maintenance: maintenance.length,
    fines: fines.length,
    insurance: insurance.length,
    reorder: reorder.length,
  };
}
