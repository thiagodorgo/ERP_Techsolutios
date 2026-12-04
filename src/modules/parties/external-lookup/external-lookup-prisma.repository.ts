import type { Prisma, PrismaClient } from "@prisma/client";
import { deriveBusinessDate, endOfBusinessDay } from "../../../config/business-time.js";
import { withTenantRls } from "../../../database/rls.js";
import type { ExternalLookupApplication, ExternalLookupCallPage, ExternalLookupOutcome, ExternalLookupOwnerSuggestion, ExternalLookupPage, ExternalLookupRepository, RecordLookupInput } from "./external-lookup.types.js";
import { buildOwnerSuggestion, compareOwnerIdentity } from "./external-lookup.identity.js";
import { buildOwnerSnapshot } from "./external-lookup.normalize.js";
import { ExternalLookupError, ExternalLookupReservationSettledError, publicFailureReason } from "./external-lookup.types.js";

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

  reserve(tenantId: string, userId: string, now: Date, processId: string) {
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
        INSERT INTO external_lookup_reservations (tenant_id, user_id, process_id, usage_date, status)
        VALUES (${tenantId}::uuid, ${userId}::uuid, ${processId}::uuid, ${usageDate}::date, 'RESERVED')
        RETURNING id::text
      `;
      return { id: reservation!.id, remaining: dailyLimit - used - 1, usageDate };
    });
  }

  getQuotaState(tenantId: string, userId: string, now: Date) {
    const businessDate = deriveBusinessDate(now);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ daily_limit: number | null; used_today: number; unsettled_today: bigint }>>`
        SELECT l.daily_limit, COALESCE(u.used_count, 0)::int AS used_today,
          (SELECT count(*) FROM external_lookup_reservations r WHERE r.tenant_id=${tenantId}::uuid AND r.user_id=${userId}::uuid AND r.usage_date=${businessDate}::date AND r.status='RESERVED') AS unsettled_today
        FROM (SELECT 1) seed LEFT JOIN external_lookup_limits l ON l.tenant_id=${tenantId}::uuid AND l.user_id=${userId}::uuid
        LEFT JOIN external_lookup_daily_usages u ON u.tenant_id=${tenantId}::uuid AND u.user_id=${userId}::uuid AND u.usage_date=${businessDate}::date`;
      const row = rows[0]!;
      const remainingToday = row.daily_limit === null ? 0 : Math.max(0, row.daily_limit - row.used_today);
      return { dailyLimit: row.daily_limit, usedToday: row.used_today, unsettledToday: Number(row.unsettled_today), remainingToday, businessDate, resetsAt: new Date(endOfBusinessDay(now).getTime() + 1) };
    });
  }

  listLimits(tenantId: string, now: Date, page: { limit: number; cursor?: string }) {
    const businessDate = deriveBusinessDate(now), offset = decodeOffset(page.cursor);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ user_id: string; name: string; daily_limit: number; used_today: number; unsettled_today: bigint; updated_at: Date }>>`
        SELECT l.user_id::text, u.name, l.daily_limit, COALESCE(d.used_count,0)::int AS used_today,
          (SELECT count(*) FROM external_lookup_reservations r WHERE r.tenant_id=${tenantId}::uuid AND r.user_id=l.user_id AND r.usage_date=${businessDate}::date AND r.status='RESERVED') AS unsettled_today,
          l.updated_at FROM external_lookup_limits l JOIN users u ON u.tenant_id=${tenantId}::uuid AND u.id=l.user_id
        LEFT JOIN external_lookup_daily_usages d ON d.tenant_id=${tenantId}::uuid AND d.user_id=l.user_id AND d.usage_date=${businessDate}::date
        WHERE l.tenant_id=${tenantId}::uuid ORDER BY u.name, l.user_id LIMIT ${page.limit + 1} OFFSET ${offset}`;
      const more = rows.length > page.limit; rows.splice(page.limit);
      const resetsAt = new Date(endOfBusinessDay(now).getTime() + 1);
      return { businessDate, resetsAt, items: rows.map((r) => ({ userId:r.user_id,name:r.name,dailyLimit:r.daily_limit,usedToday:r.used_today,unsettledToday:Number(r.unsettled_today),remainingToday:Math.max(0,r.daily_limit-r.used_today),businessDate,resetsAt,updatedAt:r.updated_at })), nextCursor: more ? Buffer.from(String(offset + page.limit)).toString("base64url") : null };
    });
  }

  listCallsByProcess(tenantId: string, processId: string, page: ExternalLookupPage): Promise<ExternalLookupCallPage> {
    const after = decodeCallCursor(page.cursor);
    return withTenantRls(this.client, tenantId, async (tx) => {
      // L2 (§3.6): tenant_id explícito em todo filtro (o RLS não é o único filtro; A7 sob conexão privilegiada).
      // Ordem estável occurred_at DESC, id DESC; o cursor carrega o instante com microssegundos (texto do banco).
      const rows = await tx.$queryRaw<Array<{ id: string; occurred_key: string; occurred_at: Date; status: string; source: string; failure_reason: string | null; application: string | null; contacts_added: number | null; party_id: string | null; user_id: string; user_name: string | null }>>`
        SELECT c.id::text, to_char(c.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_key, c.occurred_at,
          c.status, c.source, c.failure_reason, c.application, c.contacts_added, c.party_id::text, c.user_id::text, u.name AS user_name
        FROM external_lookup_calls c
        LEFT JOIN users u ON u.tenant_id = ${tenantId}::uuid AND u.id = c.user_id
        WHERE c.tenant_id = ${tenantId}::uuid AND c.process_id = ${processId}::uuid
          AND (${after?.occurredKey ?? null}::timestamptz IS NULL OR (c.occurred_at, c.id) < (${after?.occurredKey ?? null}::timestamptz, ${after?.id ?? null}::uuid))
        ORDER BY c.occurred_at DESC, c.id DESC
        LIMIT ${page.limit + 1}`;
      const more = rows.length > page.limit; rows.splice(page.limit);
      const last = rows.at(-1);
      return {
        items: rows.map((r) => ({
          id: r.id, occurredAt: r.occurred_at, status: r.status as "FOUND" | "NOT_FOUND" | "FAILED", source: r.source,
          failureReason: r.status === "FAILED" ? publicFailureReason(r.failure_reason ?? "") : null,
          application: r.application as ExternalLookupApplication | null, contactsAdded: r.contacts_added, partyId: r.party_id,
          performedBy: { userId: r.user_id, name: r.user_name ?? "" },
        })),
        nextCursor: more && last ? Buffer.from(`${last.occurred_key}|${last.id}`).toString("base64url") : null,
      };
    });
  }

  recordResult(input: RecordLookupInput): Promise<ExternalLookupOutcome> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      // §3.3 — uma busca por vez em cada processo: a trava do processo é a PRIMEIRA sentença (ordem: processo →
      // reserva → pessoas; mesmo padrão de impound-prisma.repository). A segunda espera e cai no caminho de identidade.
      const processes = await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text FROM impound_processes WHERE tenant_id=${input.tenantId}::uuid AND id=${input.processId}::uuid FOR UPDATE`;
      if (!processes.length) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
      const changed = await tx.$executeRaw`
        UPDATE external_lookup_reservations SET status = 'CONSUMED', updated_at = now()
        WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.reservation.id}::uuid AND status = 'RESERVED'
      `;
      // Emenda 1 §E1.1.2 — transição única: quem perde (0 linhas) não grava nada; a transação desfaz.
      if (changed !== 1) throw await settledReservation(tx, input.tenantId, input.reservation.id);
      let partyId: string | undefined;
      let partyCreated = false;
      let contactsAdded = 0;
      let ownerSuggestion: ExternalLookupOwnerSuggestion | undefined;
      let application: ExternalLookupOutcome["application"] = null;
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
            application = "CONTACTS_MERGED";
          } else {
            ownerSuggestion = buildOwnerSuggestion(partyId, comparison, owner);
            application = comparison === "MISMATCH" ? "SUGGESTION_MISMATCH" : "SUGGESTION_UNCONFIRMED";
          }
        } else {
        if (owner.documentKey) {
          const candidate = await tx.party.findFirst({
            where: { tenant_id: input.tenantId, document_type: owner.documentType, document_key: owner.documentKey },
            select: { id: true, document_type: true, document_key: true, document_country: true },
          });
          if (candidate && compareOwnerIdentity({ documentType: candidate.document_type, documentKey: candidate.document_key, documentCountry: candidate.document_country }, owner) === "MATCH") { partyId = candidate.id; application = "OWNER_LINKED"; }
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
          application = "OWNER_CREATED";
        }
        contactsAdded = await addMissingContacts(tx, input.tenantId, partyId, input.userId, owner);
        await tx.processPartyRole.create({
          data: {
            tenant_id: input.tenantId,
            process_id: input.processId,
            party_id: partyId,
            role: "OWNER",
            source: "external_lookup",
            // N-1: o retrato nasce na forma PartyRoleSnapshot que o dossiê (#708) lê.
            snapshot: buildOwnerSnapshot(owner, new Date()) as unknown as Prisma.InputJsonObject,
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
          reservation_id: input.reservation.id,
          application,
          contacts_added: input.result.status === "FOUND" ? contactsAdded : null,
        },
      });
      return { id: call.id, status: input.result.status, source: call.source, occurredAt: call.occurred_at, partyId, partyCreated, contactsAdded: input.result.status === "FOUND" ? contactsAdded : null, application, ...(ownerSuggestion ? { ownerSuggestion } : {}) };
    });
  }

  recordUnappliedResult(input: RecordLookupInput): Promise<ExternalLookupOutcome> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      // §3.3 — mesma ordem de travas de recordResult (processo → reserva): sem ela, a FK da chamada pede KEY SHARE no
      // processo DEPOIS de travar a reserva e fecha um ciclo com recordResult (40P01, medido no [K-4a]).
      await tx.$queryRaw`SELECT 1 FROM impound_processes WHERE tenant_id=${input.tenantId}::uuid AND id=${input.processId}::uuid FOR KEY SHARE`;
      const changed = await tx.$executeRaw`UPDATE external_lookup_reservations SET status='CONSUMED', updated_at=now() WHERE tenant_id=${input.tenantId}::uuid AND id=${input.reservation.id}::uuid AND status='RESERVED'`;
      if (changed !== 1) throw await settledReservation(tx, input.tenantId, input.reservation.id);
      const application = input.result.status === "FOUND" ? "NOT_APPLIED" : null;
      const call = await tx.externalLookupCall.create({ data: { tenant_id:input.tenantId,user_id:input.userId,process_id:input.processId,source:input.source,status:input.result.status,unit_cost:input.unitCost,currency:input.currency,result_opaque:input.result.opaqueResult as Prisma.InputJsonObject,reservation_id:input.reservation.id,application,contacts_added:null } });
      return { id:call.id,status:input.result.status,source:call.source,occurredAt:call.occurred_at,partyCreated:false,contactsAdded:null,application };
    });
  }

  recordFailure(input: Omit<RecordLookupInput, "result">, reason: string): Promise<ExternalLookupOutcome> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      // §3.3 — mesma ordem de travas de recordResult (processo → reserva): sem ela, a FK da chamada pede KEY SHARE no
      // processo DEPOIS de travar a reserva e fecha um ciclo com recordResult (40P01, medido no [K-4a]).
      await tx.$queryRaw`SELECT 1 FROM impound_processes WHERE tenant_id=${input.tenantId}::uuid AND id=${input.processId}::uuid FOR KEY SHARE`;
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
      const call = await tx.externalLookupCall.create({ data: { tenant_id: input.tenantId, user_id: input.userId, process_id: input.processId, source: input.source, status: "FAILED", unit_cost: input.unitCost, currency: input.currency, failure_reason: reason, reservation_id: input.reservation.id } });
      return { id: call.id, status: "FAILED", source: call.source, occurredAt: call.occurred_at, partyCreated: false, contactsAdded: null, application: null };
    });
  }
}

async function settledReservation(tx: Prisma.TransactionClient, tenantId: string, reservationId: string): Promise<ExternalLookupReservationSettledError> {
  const rows = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM external_lookup_reservations WHERE tenant_id = ${tenantId}::uuid AND id = ${reservationId}::uuid`;
  return new ExternalLookupReservationSettledError(rows[0]?.status === "RELEASED" ? "RELEASED" : "CONSUMED");
}
function decodeCallCursor(cursor?: string): { occurredKey: string; id: string } | undefined {
  if (!cursor) return undefined;
  const [occurredKey, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (!occurredKey || !id || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(occurredKey) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_cursor", "cursor is invalid.");
  }
  return { occurredKey, id };
}
function decodeOffset(cursor?: string): number { if (!cursor) return 0; const value=Number(Buffer.from(cursor,"base64url").toString("utf8")); if (!Number.isSafeInteger(value)||value<0) throw new ExternalLookupError(422,"VALIDATION_ERROR","invalid_cursor","cursor is invalid."); return value; }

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
