import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { resolveCurrentCteIssuerInTx } from "./cte-profile.repository.js";
import { parseCteSequenceBody } from "./fiscal-document.validators.js";
import type { FiscalActor } from "./fiscal.types.js";

import { FiscalDocumentError } from "./fiscal-document.types.js";

export type CteSequenceKey = {
  tenantId: string;
  issuerDocument: string;
  series: string;
  environment: string;
};

export async function initializeCteSequenceInTx(
  tx: Pick<Prisma.TransactionClient, "fiscalSequence" | "auditLog">,
  input: { key: CteSequenceKey; profileId: string; actorId: string; confirmedLastNumber: number; now: Date },
) {
  const { key, profileId, actorId, confirmedLastNumber, now } = input;
  const identity = {
    tenant_id: key.tenantId, issuer_document: key.issuerDocument, document_type: "CTE",
    model: 57, series: key.series, environment: key.environment,
  };
  const { count } = await tx.fiscalSequence.createMany({
    data: { ...identity, confirmed_last_number: confirmedLastNumber, next_number: confirmedLastNumber + 1,
      confirmed_by: actorId, initialized_at: now },
    skipDuplicates: true,
  });
  const sequence = await tx.fiscalSequence.findUniqueOrThrow({
    where: { tenant_id_issuer_document_document_type_model_series_environment: identity },
    select: { confirmed_last_number: true, next_number: true, initialized_at: true },
  });
  if (sequence.confirmed_last_number !== confirmedLastNumber) {
    throw new FiscalDocumentError(409, "FISCAL_SEQUENCE_CONFLICT", "cte_sequence_confirmation_conflict",
      "A série já foi iniciada com outra confirmação.");
  }
  if (count === 1) {
    await tx.auditLog.create({ data: {
      tenant_id: key.tenantId, actor_user_id: actorId, action: "fiscal.cte_sequence.initialized",
      entity: "fiscal_cte_profile", entity_id: profileId, created_at: now, metadata: { confirmedLastNumber },
    } });
  }
  return { confirmedLastNumber, nextNumber: sequence.next_number, initializedAt: sequence.initialized_at, replayed: count === 0 };
}

export class PrismaCteSequenceRepository {
  constructor(private readonly client: PrismaClient) {}

  initialize(actor: FiscalActor, body: unknown,
    authorize: (tx: Prisma.TransactionClient) => Promise<void>) {
    return withTenantRls(this.client, actor.tenantId, async (tx) => {
      await authorize(tx);
      const input = parseCteSequenceBody(body);
      const now = new Date();
      const profile = await tx.fiscalCteProfile.findFirst({
        where: { id: input.profileId, tenant_id: actor.tenantId, model: 57, status: "ACTIVE" },
        select: { id: true, issuer_setting_id: true, series: true, environment: true },
      });
      if (!profile) throw sequenceProfileRequired();
      const issuer = await resolveCurrentCteIssuerInTx(tx, actor.tenantId, now);
      if (issuer.id !== profile.issuer_setting_id) throw sequenceProfileRequired();
      return initializeCteSequenceInTx(tx, {
        key: { tenantId: actor.tenantId, issuerDocument: issuer.issuer_document,
          series: profile.series, environment: profile.environment },
        profileId: profile.id, actorId: actor.userId, confirmedLastNumber: input.confirmedLastNumber, now,
      });
    }, { isolationLevel: "ReadCommitted" });
  }
}

function sequenceProfileRequired() {
  return new FiscalDocumentError(422, "FISCAL_SETTING_PENDING", "cte_sequence_profile_required",
    "Selecione um perfil de CT-e vigente e aprovado para iniciar a série.");
}

export async function reserveCteNumberInTx(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  key: CteSequenceKey,
): Promise<number> {
  const [updated] = await tx.$queryRaw<Array<{ next_number: number }>>`
    UPDATE fiscal_sequences
    SET next_number = next_number + 1
    WHERE tenant_id = ${key.tenantId}::uuid AND issuer_document = ${key.issuerDocument}
      AND document_type = 'CTE' AND model = 57
      AND series = ${key.series} AND environment = ${key.environment}
    RETURNING next_number
  `;
  if (!updated) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "sequence_not_initialized",
      "Confirme a última autorização antes de emitir CT-e.");
  }
  return updated.next_number - 1;
}
