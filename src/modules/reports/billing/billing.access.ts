// Regra pura, lida também pelo portal: não importa nada do servidor.
// D-DONO-2712-FATURAMENTO-QUEM-VE
const BILLING_REPORT_ROLES: readonly string[] = ["tenant_admin", "manager", "finance", "auditor"];

export function canReadBillingReport(roles: readonly string[] | undefined): boolean {
  return roles?.some((role) => BILLING_REPORT_ROLES.includes(role)) ?? false;
}
