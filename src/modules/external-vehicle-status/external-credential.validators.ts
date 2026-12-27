import { isValidCnpj } from "../branches/branch.validators.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";

function invalid(reason: string, message: string): never {
  throw new CoreSaasError(400, "EXTERNAL_CREDENTIAL_INVALID", reason, message);
}

function closedBody(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return invalid("invalid_body", "Informe um objeto JSON.");
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !fields.includes(key))) {
    return invalid("unknown_field", "O corpo tem um campo desconhecido.");
  }
  return record;
}

export function parseExternalCredentialIssue(body: unknown): { partnerName: string; partnerCnpj: string } {
  const input = closedBody(body, ["partnerName", "partnerCnpj"]);
  const partnerName = typeof input.partnerName === "string" ? input.partnerName.trim() : "";
  const cnpj = typeof input.partnerCnpj === "string" ? input.partnerCnpj.trim() : "";
  if (!partnerName) return invalid("partner_name_required", "Informe o nome do parceiro.");
  if (!/^(?:\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})$/.test(cnpj) || !isValidCnpj(cnpj)) {
    return invalid("partner_cnpj_invalid", "Informe um CNPJ válido.");
  }
  return { partnerName, partnerCnpj: cnpj.replace(/\D/g, "") };
}

export function parseExternalCredentialRevokeReason(body: unknown): string {
  const input = closedBody(body, ["reason"]);
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) return invalid("revoke_reason_required", "Informe o motivo do cancelamento.");
  return reason;
}
