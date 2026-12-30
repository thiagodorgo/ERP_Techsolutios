import type { Prisma, PrismaClient } from "@prisma/client";
import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import {
  createCteProfileDraftInTx,
  type CteProfileActor,
  type CteProfileDraft,
  type CteProfileDraftWriter,
} from "./cte-profile.js";
import { fiscalMembershipDay } from "./fiscal-prisma.repository.js";
import { FiscalError } from "./fiscal.types.js";

export class PrismaCteProfileRepository {
  constructor(private readonly client: PrismaClient) {}

  createDraft(actor: CteProfileActor, input: Readonly<Record<string, unknown>>): Promise<CteProfileDraft> {
    return withTenantRls(this.client, actor.tenantId, async (tx) => {
      // Serializa a escolha de versão, inclusive a primeira, sem tocar a numeração fiscal.
      await acquireScopedTransactionLock(tx, `fiscal_cte_profiles:${actor.tenantId}`, "exclusive");
      return createCteProfileDraftInTx(new PrismaCteProfileDraftWriter(tx), actor, input, new Date());
    }, { isolationLevel: "ReadCommitted" });
  }
}

export async function resolveCurrentCteIssuerInTx(tx: Prisma.TransactionClient, tenantId: string, now: Date) {
  const day = fiscalMembershipDay(now);
  // TENANT é a identidade fiscal da organização matriz para CT-e (P-03-1).
  // Mantém a versão encontrada estável até a gravação do rascunho.
  const identities = await tx.$queryRaw<Array<{ id: string; issuer_document: string; supersedes_setting_id: string | null }>>`
    SELECT id, issuer_document, supersedes_setting_id FROM tenant_fiscal_settings
    WHERE tenant_id = ${tenantId}::uuid AND scope_type = 'TENANT' AND economic_group_id IS NULL
      AND status = 'ACTIVE' AND approved_by IS NOT NULL AND approved_at <= ${now}
      AND (effective_from IS NULL OR effective_from <= ${day}::date)
      AND (effective_to IS NULL OR effective_to > ${day}::date)
    FOR SHARE
  `;
  const supersededIds = new Set(identities.map((identity) => identity.supersedes_setting_id));
  const current = identities.filter((identity) => !supersededIds.has(identity.id));
  if (current.length > 1) {
    throw new FiscalError(409, "FISCAL_CONFIGURATION_AMBIGUOUS", "cte_profile_issuer_ambiguous",
      "Há mais de uma identidade fiscal vigente para a matriz.");
  }
  if (current.length === 0) {
    throw new FiscalError(422, "FISCAL_SETTING_PENDING", "cte_profile_issuer_required",
      "O perfil CT-e exige uma identidade fiscal vigente e aprovada para a matriz.");
  }
  return current[0]!;
}

class PrismaCteProfileDraftWriter implements CteProfileDraftWriter {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async resolveIssuerSettingId(tenantId: string, now: Date): Promise<string> {
    return (await resolveCurrentCteIssuerInTx(this.tx, tenantId, now)).id;
  }

  async latestVersion(tenantId: string): Promise<number> {
    const latest = await this.tx.fiscalCteProfile.findFirst({
      where: { tenant_id: tenantId },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    return latest?.version ?? 0;
  }

  async insert(draft: Parameters<CteProfileDraftWriter["insert"]>[0]): Promise<CteProfileDraft> {
    const { id } = await this.tx.fiscalCteProfile.create({
      data: {
        tenant_id: draft.tenantId,
        issuer_setting_id: draft.issuerSettingId,
        version: draft.version,
        status: draft.status,
        model: draft.model,
        uf: draft.uf,
        cfop: draft.cfop,
        nature: draft.nature,
        series: draft.series,
        environment: draft.environment,
        source_ref: draft.sourceRef,
        created_by: draft.createdBy,
        created_at: draft.createdAt,
      },
      select: { id: true },
    });
    return { id, ...draft };
  }
}
