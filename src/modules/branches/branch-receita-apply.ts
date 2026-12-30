import type { Prisma } from "@prisma/client";
import { BranchError } from "./branch.types.js";
import { parseRequiredUuid } from "./branch.validators.js";

export function receitaInput(body: Record<string, unknown>) {
  if (["receitaStatus", "receitaStatusDate", "receitaCheckedAt",
       "receita_status", "receita_status_date", "receita_checked_at", "receita_lookup_id"]
      .some(key => Object.hasOwn(body, key))) {
    throw new BranchError(422, "RECEITA_INVALID", "field_not_accepted", "Situação definida pela consulta.");
  }
  return body.receitaLookupId === undefined ? undefined : parseRequiredUuid(body.receitaLookupId, "receitaLookupId");
}

export function receitaLookupNotFound(): BranchError {
  return new BranchError(404, "NOT_FOUND", "not_found", "Consulta não encontrada.");
}

type Lookup = {
  status: string;
  cnpj: string;
  situation_status: string | null;
  situation_status_date: Date | null;
  created_at: Date;
};

export async function receitaFields(client: Prisma.TransactionClient, tenantId: string,
  id: string | undefined, cnpj: string | null | undefined) {
  if (!id) return {};
  const [row] = await client.$queryRaw<Lookup[]>`
    SELECT status, cnpj, situation_status, situation_status_date, created_at
    FROM branch_receita_lookups WHERE tenant_id=${tenantId}::uuid AND id=${id}::uuid`;
  if (!row) throw receitaLookupNotFound();
  if (row.status !== "FOUND" || row.cnpj !== cnpj || !row.situation_status || !row.situation_status_date) {
    throw new BranchError(422, "RECEITA_LOOKUP_MISMATCH", "receita_lookup_mismatch", "Confira a consulta e o CNPJ.");
  }
  return {
    receita_status: row.situation_status,
    receita_status_date: row.situation_status_date,
    receita_checked_at: row.created_at,
    receita_lookup_id: id,
  };
}
