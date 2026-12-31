import { ReportError, type ReportActor } from "./report.types.js";

/** Concessão da planilha da lista; não altera a exportação comum de movimentações. */
export function assertProcessSheetRead({ permissions }: Pick<ReportActor, "permissions">): void {
  const allowed = permissions.includes("impound:read")
    && permissions.includes("screen:reports.processMovements")
    && ((permissions.includes("reports:read") && permissions.includes("reports:export"))
      || permissions.includes("reports:yard_in_out"));
  if (!allowed) {
    throw new ReportError(403, "REPORT_FORBIDDEN", "permission_required", "Seu perfil não pode gerar a planilha de Processos.");
  }
}
