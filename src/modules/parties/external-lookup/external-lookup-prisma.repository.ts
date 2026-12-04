import type { Prisma, PrismaClient } from "@prisma/client";
import { deriveBusinessDate } from "../../../config/business-time.js";
import { withTenantRls } from "../../../database/rls.js";
import type { ExternalLookupOutcome, ExternalLookupOwnerSuggestion, ExternalLookupRepository, RecordLookupInput } from "./external-lookup.types.js";
import { buildOwnerSuggestion, compareOwnerIdentity } from "./external-lookup.identity.js";
import { ExternalLookupError } from "./external-lookup.types.js";

export class PrismaExternalLookupRepository implements ExternalLookupRepository {
  constructor(private readonly client: PrismaClient) {}

  getContext(tenantId: string, processId: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const row = await tx.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: processId }, select: { id: true, vehicle_plate: true, yard_id: true, profile_id: true } });
      if (!row) return undefined;
      const plate = normalizePlate(row.vehicle_plate);
      if (!plate) throw new ExternalLookupError(422, "EXTERNAL_LOOKUP_PLATE_REQUIRED", "plate_required", "The process has no valid plate for external lookup.");
      return { processId: row.id, plate, yardId: row.yard_id, authorityId: row.profile_id };
    });
  }

  setDailyLimit(tenantId: string, userId: string, dailyLimit: number | null, actorId: string): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const user = await tx.user.findFirst({ where: { tenant_id: tenantId, id: userId }, select: { id: true } });
      if (!user) throw new ExternalLookupError(404, "USER_NOT_FOUND", "not_found", "User was not found.");
      if (dailyLimit === null) {
        await tx.externalLookupLimit.deleteMany({ where: { tenant_id: tenantId, user_id: userId } });
        return;
      }
      await tx.externalLookupLimit.upsert({
        where: { tenant_id_user_id: { tenant_id: tenantId, user_id: userId } },
        create: { tenant_id: tenantId, user_id: userId, daily_limit: dailyLimit, created_by: actorId, updated_by: actorId },
        update: { daily_limit: dailyLimit, updated_by: actorId },
      });
    });
  }

  reserve(tenantId: string, userId: string, now: Date) {
    // t1-08 (E-M08-10-achados-do-designer): dia de negócio America/Sao_Paulo; o DATE guarda a data civil derivada.
    const usageDate = deriveBusinessDate(now);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const limits = await tx.$queryRaw<Array<{ daily_limit: number }>>`
        SELECT daily_limit FROM external_lookup_limits
        WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid
        FOR UPDATE
      `;
      const dailyLimit = limits[0]?.daily_limit;
      if (dailyLimit === undefined) throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_DISABLED", "daily_limit_not_configured", "External lookup is not enabled for this user.");
      await tx.$executeRaw`
        INSERT INTO external_lookup_daily_usages (tenant_id, user_id, usage_date, used_count)
        VALUES (${tenantId}::uuid, ${userId}::uuid, ${usageDate}::date, 0)
        ON CONFLICT (tenant_id, user_id, usage_date) DO NOTHING
      `;
      const usages = await tx.$queryRaw<Array<{ used_count: number }>>`
        SELECT used_count FROM external_lookup_daily_usages
        WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid AND usage_date = ${usageDate}::date
        FOR UPDATE
      `;
      const used = usages[0]?.used_count ?? 0;
      if (used >= dailyLimit) throw new ExternalLookupError(429, "EXTERNAL_LOOKUP_DAILY_LIMIT", "daily_limit_reached", "The daily external lookup limit was reached.");
      await tx.externalLookupDailyUsage.update({
        where: { tenant_id_user_id_usage_date: { tenant_id: tenantId, user_id: userId, usage_date: new Date(`${usageDate}T00:00:00.000Z`) } },
        data: { used_count: { increment: 1 } },
      });
      // t1-10: a reserva ganha identidade persistida; a compensação na falha é idempotente por este id.
      const [reservation] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO external_lookup_reservations (tenant_id, user_id, usage_date, status)
        VALUES (${tenantId}::uuid, ${userId}::uuid, ${usageDate}::date, 'RESERVED')
        RETURNING id::text
      `;
      return { id: reservation!.id, remaining: dailyLimit - used - 1, usageDate };
    });
  }

  recordResult(input: RecordLookupInput): Promise<ExternalLookupOutcome> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await tx.$executeRaw`
        UPDATE external_lookup_reservations SET status = 'CONSUMED', updated_at = now()
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.reservation.id}::uuid AND status = 'RESERVED'
      `;
      let partyId: string | undefined;
      let partyCreated = false;
      let contactsAdded = 0;
      let ownerSuggestion: ExternalLookupOwnerSuggestion | undefined;
      if (input.result.status === "FOUND") {
        const owner = input.result.owner;
        const role = await tx.processPartyRole.findFirst({
          where: { tenant_id: input.tenantId, process_id: input.processId, role: "OWNER", ended_at: null },
          select: { party_id: true },
        });
        partyId = role?.party_id;
        if (partyId) {
          // t1-14 (E-M08-10-achados-do-designer): com proprietário já vinculado, a identidade é
          // conferida ANTES de qualquer mescla; divergente/indeterminado não altera pessoa, contatos
          // ou papel — devolve sugestão mascarada para ação explícita do operador.
          const linked = await tx.party.findFirst({
            where: { tenant_id: input.tenantId, id: partyId },
            select: { document_type: true, document_key: true, document_country: true },
          });
          const comparison = compareOwnerIdentity(
            linked ? { documentType: linked.document_type, documentKey: linked.document_key, documentCountry: linked.document_country } : undefined,
            owner,
          );
          if (comparison === "MATCH") {
            contactsAdded = await addMissingContacts(tx, input.tenantId, partyId, input.userId, owner);
          } else {
            ownerSuggestion = buildOwnerSuggestion(partyId, comparison, owner);
          }
        } else {
        if (owner.documentKey) {
          const candidate = await tx.party.findFirst({
            where: { tenant_id: input.tenantId, document_type: owner.documentType, document_key: owner.documentKey },
            select: { id: true, document_type: true, document_key: true, document_country: true },
          });
          if (candidate && compareOwnerIdentity({ documentType: candidate.document_type, documentKey: candidate.document_key, documentCountry: candidate.document_country }, owner) === "MATCH") partyId = candidate.id;
        }
        if (!partyId) {
          const party = await tx.party.create({
            data: {
              tenant_id: input.tenantId,
              kind: owner.documentType === "CNPJ" ? "COMPANY" : "PERSON",
              display_name: owner.displayName,
              document_type: owner.documentType,
              document_key: owner.documentKey ?? null,
              document_country: owner.documentCountry ?? null,
              identity_confidence: owner.documentKey ? "CONFIRMED" : "PROVISIONAL",
              created_by: input.userId,
              updated_by: input.userId,
            },
            select: { id: true },
          });
          partyId = party.id;
          partyCreated = true;
        }
        contactsAdded = await addMissingContacts(tx, input.tenantId, partyId, input.userId, owner);
        await tx.processPartyRole.create({
          data: {
            tenant_id: input.tenantId,
            process_id: input.processId,
            party_id: partyId,
            role: "OWNER",
            source: "external_lookup",
            snapshot: owner as unknown as Prisma.InputJsonObject,
            created_by: input.userId,
          },
        });
        }
      }
      const call = await tx.externalLookupCall.create({
        data: {
          tenant_id: input.tenantId,
          user_id: input.userId,
          process_id: input.processId,
          party_id: partyId ?? null,
          source: input.source,
          status: input.result.status,
          unit_cost: input.unitCost,
          currency: input.currency,
          result_opaque: input.result.opaqueResult as Prisma.InputJsonObject,
        },
      });
      return { id: call.id, status: input.result.status, source: call.source, occurredAt: call.occurred_at, partyId, partyCreated, contactsAdded, ...(ownerSuggestion ? { ownerSuggestion } : {}) };
    });
  }

  recordFailure(input: Omit<RecordLookupInput, "result">, reason: string): Promise<ExternalLookupOutcome> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      // t1-10: grava FAILED e devolve a RESERVA na MESMA transação curta, no dia CONGELADO da reserva.
      // Idempotente: só a reserva ainda RESERVED libera cota; repetição ou sucesso já consumido não decrementa.
      const released = await tx.$queryRaw<Array<{ usage_date: Date }>>`
        UPDATE external_lookup_reservations SET status = 'RELEASED', updated_at = now()
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.reservation.id}::uuid AND status = 'RESERVED'
        RETURNING usage_date
      `;
      if (released.length === 1) {
        await tx.$executeRaw`
          UPDATE external_lookup_daily_usages SET used_count = used_count - 1
          WHERE tenant_id = ${input.tenantId}::uuid AND user_id = ${input.userId}::uuid
            AND usage_date = ${released[0]!.usage_date} AND used_count > 0
        `;
      }
      const call = await tx.externalLookupCall.create({ data: { tenant_id: input.tenantId, user_id: input.userId, process_id: input.processId, source: input.source, status: "FAILED", unit_cost: input.unitCost, currency: input.currency, failure_reason: reason } });
      return { id: call.id, status: "FAILED", source: call.source, occurredAt: call.occurred_at, partyCreated: false, contactsAdded: 0 };
    });
  }
}

type Owner = Extract<RecordLookupInput["result"], { status: "FOUND" }>["owner"];
async function addMissingContacts(tx: Prisma.TransactionClient, tenantId: string, partyId: string, actorId: string, owner: Owner): Promise<number> {
  const existing = await tx.partyContact.findMany({ where: { tenant_id: tenantId, party_id: partyId, is_current: true } });
  const candidates: Prisma.PartyContactCreateManyInput[] = [];
  if (owner.address && !existing.some((c) => c.kind === "ADDRESS" && c.street === owner.address?.street && c.number === (owner.address?.number ?? null) && c.city === owner.address?.city && c.state === owner.address?.state)) {
    candidates.push({ tenant_id: tenantId, party_id: partyId, kind: "ADDRESS", source: "external_lookup", street: owner.address.street, number: owner.address.number ?? null, complement: owner.address.complement ?? null, neighborhood: owner.address.neighborhood ?? null, city: owner.address.city, state: owner.address.state, postal_code: owner.address.postalCode ?? null, ibge_code: owner.address.ibgeCode ?? null, created_by: actorId });
  }
  if (owner.phone && !existing.some((c) => c.kind === "PHONE" && c.phone === owner.phone)) candidates.push({ tenant_id: tenantId, party_id: partyId, kind: "PHONE", source: "external_lookup", phone: owner.phone, created_by: actorId });
  if (owner.email && !existing.some((c) => c.kind === "EMAIL" && c.email?.toLowerCase() === owner.email?.toLowerCase())) candidates.push({ tenant_id: tenantId, party_id: partyId, kind: "EMAIL", source: "external_lookup", email: owner.email, created_by: actorId });
  if (candidates.length) await tx.partyContact.createMany({ data: candidates });
  return candidates.length;
}

function normalizePlate(value: string | null): string | null {
  if (!value) return null;
  const plate = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate) ? plate : null;
}

export async function createPrismaExternalLookupRepository(): Promise<PrismaExternalLookupRepository> {
  const { prisma } = await import("../../../database/prisma.js");
  return new PrismaExternalLookupRepository(prisma);
}
