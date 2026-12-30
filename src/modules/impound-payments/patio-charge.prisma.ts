import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { observeCutover } from "../legacy-import/cutover-write-gate.js";
import { PatioChargeIntentExpiredError } from "./patio-charge.repository.js";
import type {
  PatioChargeContext,
  PatioChargeDone,
  PatioChargeLease,
  PatioChargeOutboxRow,
  PatioChargeRepository,
} from "./patio-charge.repository.js";

// B-LEG-M03-05 05b2 — a implementação Prisma do CONSUMIDOR da fila `patio_charge_create`. O claim adquire a posse numa
// instrução única (`UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1)`) dentro de `withTenantRls` da
// organização — sob FORCE RLS, o GUC da volta é o que deixa a linha visível. A enumeração de organizações candidatas usa a
// conexão de PLATAFORMA (a mesma convenção do B-ASS-08: superusuário ignora a política de leitura; a escrita só ocorre com o
// GUC da organização). Toda escrita compara a posse (`status='LEASED' AND attempts = <attempt>`) — posse perdida = 0 escrita.

const SAO_PAULO_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

type ClaimRow = {
  id: string;
  tenant_id: string;
  ledger_id: string;
  kind: string;
  reference: string;
  status: string;
  attempts: number;
  next_attempt_at: Date;
  lease_until: Date | null;
  last_error_code: string | null;
};

export class PrismaPatioChargeRepository implements PatioChargeRepository {
  constructor(private readonly client: PrismaClient) {}

  async claimNext(now: Date, leaseMs: number): Promise<PatioChargeOutboxRow | null> {
    const leaseUntil = new Date(now.getTime() + leaseMs);
    for (const tenantId of await this.#tenantIds(now)) {
      const claimed = await withTenantRls(this.client, tenantId, (tx) => this.#claim(tx, tenantId, now, leaseUntil));
      if (claimed) return claimed;
    }
    return null;
  }

  async loadContext(row: PatioChargeOutboxRow, now = new Date()): Promise<PatioChargeContext> {
    return withTenantRls(this.client, row.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{
        intent_id: string;
        provider: string;
        amount_cents: number;
        platform_margin_cents: number;
        has_external_platform_margin: boolean;
        external_reference: string;
        tariff_payment_method: string;
        charge_business_at: Date;
        payer_name: string;
        payer_document: string;
        status: string;
        expires_at: Date;
        external_charge_id: string | null;
        first_attempt_at: Date;
      }>>`
        SELECT l.intent_id, l.provider, l.amount_cents, l.external_reference, l.tariff_payment_method, l.charge_business_at,
               l.platform_margin_cents, i.payer_name, i.payer_document, i.status, i.expires_at,
               COALESCE(i.external_charge_id, l.provider_charge_id) AS external_charge_id,
               (SELECT COALESCE(o.first_attempt_at, o.created_at) FROM patio_charge_outbox o
                WHERE o.tenant_id = l.tenant_id AND o.id = ${row.id}::uuid) AS first_attempt_at,
               l.platform_margin_cents > 0 AND NOT EXISTS (
                 SELECT 1 FROM impound_payment_ledger_parts p
                 WHERE p.tenant_id = l.tenant_id AND p.ledger_id = l.id
                   AND p.kind = 'PLATFORM_MARGIN' AND p.recipient_ref = 'PLATFORM_MARGIN'
                   AND p.amount_cents = l.platform_margin_cents
               ) AS has_external_platform_margin
        FROM impound_payment_ledgers l
        JOIN impound_payment_intents i ON i.tenant_id = l.tenant_id AND i.id = l.intent_id
        WHERE l.tenant_id = ${row.tenantId}::uuid AND l.id = ${row.ledgerId}::uuid
      `;
      const found = rows[0];
      if (!found) throw new Error("Patio charge ledger not found.");
      if (found.status !== "pending" || found.expires_at <= now) throw new PatioChargeIntentExpiredError();
      return {
        tenantId: row.tenantId,
        intentId: found.intent_id,
        ledgerId: row.ledgerId,
        provider: found.provider,
        amountCents: found.amount_cents,
        platformMarginCents: found.platform_margin_cents,
        hasExternalPlatformMargin: found.has_external_platform_margin,
        method: paymentMethod(found.tariff_payment_method),
        dueDate: SAO_PAULO_DAY.format(found.charge_business_at),
        externalReference: found.external_reference,
        payerName: found.payer_name,
        payerDocument: found.payer_document,
        ...(found.external_charge_id ? { externalChargeId: found.external_charge_id } : {}),
        firstAttemptAt: found.first_attempt_at,
        expiresAt: found.expires_at,
      };
    });
  }

  confirmLease(row: PatioChargeOutboxRow, lease: PatioChargeLease): Promise<boolean> {
    return withTenantRls(this.client, row.tenantId, async (tx) => {
      // Congelou entre a reserva e o envio: a cobrança não sai; a posse vence e a fila retoma depois da virada.
      if (await observeCutover(tx, row.tenantId)) return false;
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE patio_charge_outbox
        SET updated_at = now()
        WHERE id = ${row.id}::uuid AND tenant_id = ${row.tenantId}::uuid AND status = 'LEASED' AND attempts = ${lease.attempt}
        RETURNING id
      `;
      return rows.length > 0;
    });
  }

  markDone(row: PatioChargeOutboxRow, lease: PatioChargeLease, done: PatioChargeDone): Promise<boolean> {
    return withTenantRls(this.client, row.tenantId, async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE patio_charge_outbox
        SET status = 'DONE', lease_until = NULL, last_error_code = NULL, updated_at = now()
        WHERE id = ${row.id}::uuid AND tenant_id = ${row.tenantId}::uuid AND status = 'LEASED' AND attempts = ${lease.attempt}
      `;
      if (updated === 0) return false;
      const ledgerCount = await tx.$executeRaw`
        UPDATE impound_payment_ledgers
        SET provider_charge_id = ${done.providerChargeId}, updated_at = now()
        WHERE tenant_id = ${row.tenantId}::uuid AND id = ${row.ledgerId}::uuid
      `;
      const intentCount = await tx.$executeRaw`
        UPDATE impound_payment_intents i
        SET external_charge_id = ${done.providerChargeId},
            pay_url = ${done.payUrl ?? null}, pix_copy_paste = ${done.pixCopyPaste ?? null},
            boleto_line = ${done.boletoLine ?? null}, boleto_url = ${done.boletoUrl ?? null}, updated_at = now()
        FROM impound_payment_ledgers l
        WHERE l.tenant_id = ${row.tenantId}::uuid AND l.id = ${row.ledgerId}::uuid
          AND i.tenant_id = l.tenant_id AND i.id = l.intent_id
      `;
      if (ledgerCount !== 1 || intentCount !== 1) throw new Error("Patio charge persistence failed.");
      return true;
    });
  }

  markAlreadyCharged(row: PatioChargeOutboxRow, lease: PatioChargeLease): Promise<boolean> {
    return withTenantRls(this.client, row.tenantId, async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE patio_charge_outbox
        SET status = 'DONE', lease_until = NULL, last_error_code = NULL, updated_at = now()
        WHERE id = ${row.id}::uuid AND tenant_id = ${row.tenantId}::uuid AND status = 'LEASED' AND attempts = ${lease.attempt}
      `;
      return updated > 0;
    });
  }

  reschedule(row: PatioChargeOutboxRow, lease: PatioChargeLease, nextAttemptAt: Date, errorCode: string): Promise<boolean> {
    return withTenantRls(this.client, row.tenantId, async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE patio_charge_outbox
        SET status = 'PENDING', lease_until = NULL, next_attempt_at = ${nextAttemptAt}, last_error_code = ${errorCode}, updated_at = now()
        WHERE id = ${row.id}::uuid AND tenant_id = ${row.tenantId}::uuid AND status = 'LEASED' AND attempts = ${lease.attempt}
      `;
      return updated > 0;
    });
  }

  markExpired(row: PatioChargeOutboxRow, lease: PatioChargeLease, context: PatioChargeContext, chargeId: string): Promise<boolean> {
    const tenantId = row.tenantId;
    return withTenantRls(this.client, tenantId, async (tx) => {
      const queue = await tx.patioChargeOutbox.updateMany({
        where: {
          tenant_id: tenantId, id: row.id, ledger_id: row.ledgerId,
          status: "LEASED", attempts: lease.attempt,
        },
        data: { status: "FAILED", lease_until: null, last_error_code: "provider_session_expired" },
      });
      if (queue.count === 0) return false;

      // A intenção só é liberada se essa sessão for a única cobrança e não houver dinheiro registrado.
      const intent = await tx.impoundPaymentIntent.updateMany({
        where: {
          tenant_id: tenantId, id: context.intentId, provider: context.provider, status: "pending", paid_amount: 0,
          OR: [{ external_charge_id: null }, { external_charge_id: chargeId }],
          payment_ledgers: {
            some: { tenant_id: tenantId, id: row.ledgerId, OR: [{ provider_charge_id: null }, { provider_charge_id: chargeId }] },
            none: { tenant_id: tenantId, id: { not: row.ledgerId } },
          },
        },
        data: { status: "cancelled", cancel_reason: "expire", external_charge_id: chargeId, pay_url: null, pix_copy_paste: null },
      });
      if (intent.count === 0) return true;

      await tx.impoundPaymentLedger.update({
        where: { tenant_id: tenantId, id: row.ledgerId },
        data: { provider_charge_id: chargeId },
      });
      await tx.impoundPaymentRef.update({
        where: { tenant_id: tenantId, intent_id: context.intentId },
        data: { external_charge_id: chargeId, watch: "none", next_check_at: null, watch_until: null },
      });
      return true;
    });
  }

  markFailed(row: PatioChargeOutboxRow, lease: PatioChargeLease, errorCode: string): Promise<boolean> {
    return withTenantRls(this.client, row.tenantId, async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE patio_charge_outbox
        SET status = 'FAILED', lease_until = NULL, last_error_code = ${errorCode}, updated_at = now()
        WHERE id = ${row.id}::uuid AND tenant_id = ${row.tenantId}::uuid AND status = 'LEASED' AND attempts = ${lease.attempt}
      `;
      return updated > 0;
    });
  }

  // Organizações candidatas: a conexão de plataforma enxerga a tabela FORCE RLS (superusuário ignora a política de LEITURA;
  // a escrita só ocorre dentro de `withTenantRls` da organização). Inclui reservas vencidas no teto para encerrá-las.
  async #tenantIds(now: Date): Promise<string[]> {
    const rows = (await this.client.$queryRaw<Array<{ tenant_id: string }>>`
      SELECT DISTINCT tenant_id FROM patio_charge_outbox
      WHERE kind = 'patio_charge_create'
        AND (
          (status = 'PENDING' AND attempts < 8 AND next_attempt_at <= ${now})
          OR (status = 'LEASED' AND lease_until IS NOT NULL AND lease_until <= ${now})
        )
      ORDER BY tenant_id
    `) as Array<{ tenant_id: string }>;
    return rows.map((row) => row.tenant_id);
  }

  async #claim(tx: Prisma.TransactionClient, tenantId: string, now: Date, leaseUntil: Date): Promise<PatioChargeOutboxRow | null> {
    // Congelada pela virada: nem a posse nem o contador de tentativas mudam.
    if (await observeCutover(tx, tenantId)) return null;
    // A última reserva vencida não pode voltar ao provedor nem incrementar o contador.
    await tx.$executeRaw`
      UPDATE patio_charge_outbox
      SET status = 'FAILED', lease_until = NULL, last_error_code = 'lease_expired', updated_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND kind = 'patio_charge_create'
        AND status = 'LEASED' AND attempts = 8 AND lease_until <= ${now}
    `;
    const rows = (await tx.$queryRaw<ClaimRow[]>`
      UPDATE patio_charge_outbox
      SET status = 'LEASED', attempts = attempts + 1, lease_until = ${leaseUntil}, updated_at = now(),
          first_attempt_at = COALESCE(first_attempt_at, CASE WHEN attempts > 0 THEN created_at ELSE ${now}::timestamptz END)
      WHERE id = (
        SELECT id FROM patio_charge_outbox
        WHERE tenant_id = ${tenantId}::uuid AND kind = 'patio_charge_create' AND attempts < 8
          AND (
            (status = 'PENDING' AND next_attempt_at <= ${now})
            OR (status = 'LEASED' AND lease_until IS NOT NULL AND lease_until <= ${now})
          )
        ORDER BY next_attempt_at ASC, id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING id, tenant_id, ledger_id, kind, reference, status, attempts, next_attempt_at, lease_until, last_error_code
    `) as ClaimRow[];
    const row = rows[0];
    return row ? mapRow(row) : null;
  }
}

function mapRow(row: ClaimRow): PatioChargeOutboxRow {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    ledgerId: row.ledger_id,
    kind: "patio_charge_create",
    reference: row.reference,
    status: row.status as PatioChargeOutboxRow["status"],
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    leaseUntil: row.lease_until,
    lastErrorCode: row.last_error_code,
  };
}

function paymentMethod(value: string): PatioChargeContext["method"] {
  if (value === "pix" || value === "credit_card" || value === "debit_card" || value === "boleto") return value;
  throw new Error(`Unsupported patio charge payment method: ${value}`);
}