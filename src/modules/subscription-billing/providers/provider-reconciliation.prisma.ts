import type { Prisma, PrismaClient } from "@prisma/client";

import { forEachTenantRls, withTenantRls } from "../../../database/rls.js";
import {
  mergeFee,
  type FeeBasis,
  type FeeProjection,
  type OpenProviderReconciliation,
  type ProviderReconciliation,
  type ProviderReconciliationFilters,
  type ProviderReconciliationRepository,
} from "./provider-reconciliation.repository.js";

export class PrismaProviderReconciliationRepository implements ProviderReconciliationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async list({ tenantId, status }: ProviderReconciliationFilters = {}): Promise<readonly ProviderReconciliation[]> {
    const read = async (tx: Prisma.TransactionClient, organizationId: string) =>
      (await tx.billingProviderReconciliation.findMany({
        where: { tenant_id: organizationId, ...(status === undefined ? {} : { status }) },
        orderBy: [{ opened_at: "desc" }, { id: "asc" }],
      })).map(mapRow);

    if (tenantId !== undefined) return withTenantRls(this.prisma, tenantId, (tx) => read(tx, tenantId));

    const rows = await forEachTenantRls(this.prisma, await this.listConsoleTenantIds(), read);
    return rows.sort((left, right) =>
      right.openedAt.getTime() - left.openedAt.getTime() || left.id.localeCompare(right.id));
  }

  async get(id: string): Promise<ProviderReconciliation | null> {
    const [row] = await forEachTenantRls(this.prisma, await this.listConsoleTenantIds(), async (tx, tenantId) => {
      const found = await tx.billingProviderReconciliation.findUnique({ where: { id, tenant_id: tenantId } });
      return found ? [mapRow(found)] : [];
    });
    return row ?? null;
  }

  private async listConsoleTenantIds(): Promise<string[]> {
    const tenants = await this.prisma.tenant.findMany({ select: { id: true }, orderBy: { id: "asc" } });
    return tenants.map(({ id }) => id);
  }

  async openOrUpdate(input: OpenProviderReconciliation, now: Date): Promise<ProviderReconciliation> {
    return retryOnSerializationFailure(() => withTenantRls(this.prisma, input.tenantId, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string; linked: boolean }>>`
        SELECT id, status, fee_basis IS NOT NULL AS linked FROM billing_provider_reconciliations
        WHERE ledger_id = ${input.ledgerId}::uuid AND tenant_id = ${input.tenantId}::uuid FOR UPDATE
      `;
      if (locked[0]) {
        const row = locked[0].status === "OPEN" && !locked[0].linked
          ? await tx.billingProviderReconciliation.update({
              where: { id: locked[0].id },
              data: { actual_provider_fee_cents: input.actualProviderFeeCents, difference_cents: input.differenceCents, reason: input.reason },
            })
          : await tx.billingProviderReconciliation.findUniqueOrThrow({ where: { id: locked[0].id } });
        return mapRow(row);
      }
      return mapRow(await tx.billingProviderReconciliation.create({ data: {
        ledger_id: input.ledgerId,
        provider: input.provider,
        tenant_id: input.tenantId,
        yard_id: input.yardId,
        intent_id: input.intentId,
        expected_provider_fee_cents: input.expectedProviderFeeCents,
        actual_provider_fee_cents: input.actualProviderFeeCents,
        difference_cents: input.differenceCents,
        reason: input.reason,
        opened_at: now,
      } }));
    }, { isolationLevel: "Serializable" }));
  }

  async close(id: string, actorId: string, note: string, now: Date): Promise<ProviderReconciliation | null> {
    const reconciliation = await this.get(id);
    if (!reconciliation) return null;

    const { tenantId } = reconciliation;
    return retryOnSerializationFailure(() => withTenantRls(this.prisma, tenantId, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status FROM billing_provider_reconciliations
        WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE
      `;
      if (!locked[0]) return null;
      if (locked[0].status !== "OPEN") throw Object.assign(new Error("The reconciliation is already closed."), { code: "reconciliation_already_closed" });
      await tx.billingProviderReconciliationDecision.create({ data: { reconciliation_id: id, actor_id: actorId, note, decided_at: now } });
      return mapRow(await tx.billingProviderReconciliation.update({
        where: { id, tenant_id: tenantId },
        data: { status: "CLOSED", closed_at: now, decided_by: actorId, decision_note: note },
      }));
    }, { isolationLevel: "Serializable" }));
  }
}

// Sob SERIALIZABLE, dois avisos simultâneos do mesmo ledger disputam a mesma linha: o que espera o
// `FOR UPDATE` recebe 40001 quando o outro grava e confirma. O Postgres manda repetir a transação inteira;
// a repetição relê a linha já gravada e cai no ramo de atualização (ou de leitura, se fechada). Só as
// falhas que o tempo resolve repetem; qualquer outro erro sobe na primeira vez.
const SERIALIZATION_RETRY_LIMIT = 5;
const SERIALIZATION_CODES: ReadonlySet<string> = new Set(["P2034", "40001", "40P01"]);

async function retryOnSerializationFailure<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= SERIALIZATION_RETRY_LIMIT || !isSerializationFailure(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5 * attempt + Math.floor(Math.random() * 10)));
    }
  }
}

// Com o adaptador de driver, o código do Postgres chega aninhado (`P2010` →
// `meta.driverAdapterError.cause.originalCode = "40001"`, `kind = "TransactionWriteConflict"`); sem ele,
// como `P2034`. A busca olha só campos estruturados, nunca a mensagem.
function isSerializationFailure(error: unknown, depth = 0): boolean {
  if (depth > 6 || typeof error !== "object" || error === null) return false;
  const record = error as Record<string, unknown>;
  for (const key of ["code", "originalCode"]) {
    const value = record[key];
    if (typeof value === "string" && SERIALIZATION_CODES.has(value)) return true;
  }
  if (record.kind === "TransactionWriteConflict") return true;
  return ["meta", "driverAdapterError", "cause"].some((key) => isSerializationFailure(record[key], depth + 1));
}

type Row = Prisma.BillingProviderReconciliationGetPayload<Record<string, never>>;

function mapRow(row: Row): ProviderReconciliation {
  const conflicts = row.fee_conflicts as unknown as FeeBasis["conflicts"];
  const feeBasis = row.fee_basis ? { ...row.fee_basis as unknown as Omit<FeeBasis, "conflicts">, conflicts } : null;
  const platformAdjustmentCents = row.actual_provider_fee_cents === null ? null :
    row.expected_provider_fee_cents - row.actual_provider_fee_cents;
  return {
    feeBasis,
    ...(!feeBasis && conflicts.length ? { legacyConflicts: conflicts } : {}),
    platformAdjustmentCents,
    platformPositionCents: feeBasis && platformAdjustmentCents !== null ? feeBasis.platformMarginCents + platformAdjustmentCents : null,
    id: row.id,
    ledgerId: row.ledger_id,
    provider: "stripe",
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    intentId: row.intent_id,
    expectedProviderFeeCents: row.expected_provider_fee_cents,
    actualProviderFeeCents: row.actual_provider_fee_cents,
    differenceCents: row.difference_cents,
    reason: row.reason as ProviderReconciliation["reason"],
    status: row.status as ProviderReconciliation["status"],
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    decidedBy: row.decided_by,
    decisionNote: row.decision_note,
    createdAt: row.created_at,
  };
}

/** O processo e o recibo já estão travados na unidade da baixa. A decisão manual usa a mesma trava da linha. */
export async function projectFeeInTx(tx: Prisma.TransactionClient, input: FeeProjection, now: Date) {
  const where = { tenant_id: input.tenantId, ledger_id: input.ledgerId };
  await tx.$queryRaw`
    SELECT id FROM billing_provider_reconciliations
    WHERE tenant_id = ${input.tenantId}::uuid AND ledger_id = ${input.ledgerId}::uuid FOR UPDATE
  `;
  const row = await tx.billingProviderReconciliation.findFirst({ where });
  const next = mergeFee(input, row ? mapRow(row) : undefined);
  const { conflicts, ...basis } = next.feeBasis ?? { conflicts: next.legacyConflicts ?? [] };
  const data = {
    reason: next.reason,
    difference_cents: next.differenceCents,
    actual_provider_fee_cents: next.actualProviderFeeCents,
    ...(next.feeBasis ? { fee_basis: basis as Prisma.InputJsonValue } : {}),
    fee_conflicts: conflicts as Prisma.InputJsonValue,
  };
  if (row) {
    return mapRow(await tx.billingProviderReconciliation.update({
      where: { id: row.id, ...where }, data,
    }));
  }
  return mapRow(await tx.billingProviderReconciliation.create({ data: {
    ...data, ...where, provider: "stripe", yard_id: input.yardId, intent_id: input.intentId,
    expected_provider_fee_cents: input.expectedProviderFeeCents, opened_at: now,
  } }));
}
