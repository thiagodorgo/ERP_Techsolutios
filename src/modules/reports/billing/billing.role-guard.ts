import { ReportError } from "../report.types.js";
import { canReadBillingReport } from "./billing.access.js";

export function assertBillingReportRole(roles: readonly string[] | undefined): void {
  if (!canReadBillingReport(roles)) {
    throw new ReportError(403, "FORBIDDEN", "role_required", "Perfil sem acesso ao relatório de Faturamento.");
  }
}
