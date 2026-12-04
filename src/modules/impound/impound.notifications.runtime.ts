type SweepStatus = { readonly lastAutomaticRefreshAt: Date; readonly nextAutomaticRefreshAt: Date };

const statusByTenant = new Map<string, SweepStatus>();

export function recordNotificationSweep(tenantId: string, completedAt: Date, intervalMs: number): void {
  statusByTenant.set(tenantId, {
    lastAutomaticRefreshAt: completedAt,
    nextAutomaticRefreshAt: new Date(completedAt.getTime() + intervalMs),
  });
}

export function readNotificationSweep(tenantId: string): SweepStatus | undefined {
  return statusByTenant.get(tenantId);
}

export function resetNotificationSweepStatus(): void {
  statusByTenant.clear();
}
