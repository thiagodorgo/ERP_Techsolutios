/** Chave compartilhada pela medição diária e pelo fechamento mensal da organização. */
export function usagePeriodLockKey(tenantId: string, period: string): string {
  return `subscription_usage:${tenantId}:${period}`;
}
