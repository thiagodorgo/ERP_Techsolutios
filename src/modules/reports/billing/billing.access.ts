import { ReportError } from "../report.types.js";

// D-DONO-2712-FATURAMENTO-QUEM-VE
const BILLING_REPORT_ROLES: readonly string[] = ["tenant_admin", "manager", "finance", "auditor"];

export function canReadBillingReport(roles: readonly string[] | undefined): boolean {
  return roles?.some((role) => BILLING_REPORT_ROLES.includes(role)) ?? false;
}

export function assertBillingReportRole(roles: readonly string[] | undefined): void {
  if (!canReadBillingReport(roles)) {
    throw new ReportError(403, "FORBIDDEN", "role_required", "Perfil sem acesso ao relatório de Faturamento.");
  }
}
