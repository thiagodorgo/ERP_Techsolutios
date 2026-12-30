import type { Prisma } from "@prisma/client";

import type { AfterOpenFact } from "./rollback.service.js";
import type { ResolveAfterOpenRollbackSources } from "./rollback-prisma.repository.js";
import { readConfirmedImpoundDispatches } from "./rollback-dispatch-prisma.js";

type FactTx = Prisma.TransactionClient;

/** Decimal monetário (ex.: "123.45") para centavos inteiros, sem float. */
function decimalToCents(value: { toString(): string }): number {
  const text = value.toString();
  const negative = text.startsWith("-");
  const abs = negative ? text.slice(1) : text;
  const [whole, frac = ""] = abs.split(".");
  const cents = Number(`${whole}${frac.padEnd(2, "0").slice(0, 2)}`);
  const signed = negative ? -cents : cents;
  return Number.isSafeInteger(signed) ? signed : Number.NaN;
}

function custodyFacts(rows: readonly { id: string; occurred_at: Date }[]): AfterOpenFact[] {
  return rows.map(({ id, occurred_at }) => ({
    kind: "custody" as const,
    sourceRef: id,
    occurredAt: occurred_at.toISOString(),
    confirmed: false,
    cents: 0,
    decision: "REENTER_OLD" as const,
  }));
}

function paymentFacts(rows: readonly { id: string; provider_paid_at: Date; gross_cents: bigint }[]): AfterOpenFact[] {
  return rows.map(({ id, provider_paid_at, gross_cents }) => ({
    kind: "payment" as const,
    sourceRef: id,
    occurredAt: provider_paid_at.toISOString(),
    confirmed: true,
    cents: Number(gross_cents),
    decision: "KEEP_ERP_CONFIRMED" as const,
  }));
}

function fiscalFacts(rows: readonly { id: string; confirmed_at: Date | null; total_amount: unknown }[]): AfterOpenFact[] {
  return rows.flatMap(({ id, confirmed_at, total_amount }) => {
    if (!confirmed_at) return [];
    return [{
      kind: "fiscal" as const,
      sourceRef: id,
      occurredAt: confirmed_at.toISOString(),
      confirmed: true,
      cents: decimalToCents(total_amount as { toString(): string }),
      decision: "KEEP_ERP_CONFIRMED" as const,
    }];
  });
}

/** Fonte de fatos pós-abertura (custódia/entrada, pagamento, fiscal) sem o
 * outbox — o outbox é acrescentado pelo empacotador das portas de leitura.
 * Cada consulta repete `tenant_id` e usa a borda inclusiva `>= T0`. Pagamentos
 * e notas confirmados nascem `KEEP_ERP_CONFIRMED` (efeito confirmado nunca é
 * reemitido); o classificador de `rollback.service.ts` veda qualquer replay. */
export async function readCustodyPaymentFiscalFacts(
  tx: FactTx, tenantId: string, t0: string,
): Promise<AfterOpenFact[]> {
  const boundary = new Date(t0);
  const [custody, payments, fiscal] = await Promise.all([
    tx.custodyEvent.findMany({
      where: { tenant_id: tenantId, occurred_at: { gte: boundary } },
      select: { id: true, occurred_at: true },
    }),
    tx.impoundPaymentReceipt.findMany({
      where: { tenant_id: tenantId, is_duplicate: false, provider_paid_at: { gte: boundary } },
      select: { id: true, provider_paid_at: true, gross_cents: true },
    }),
    tx.fiscalDocument.findMany({
      where: { tenant_id: tenantId, confirmed_at: { gte: boundary } },
      select: { id: true, confirmed_at: true, total_amount: true },
    }),
  ]);
  return [...custodyFacts(custody), ...paymentFacts(payments), ...fiscalFacts(fiscal)];
}

/** Coletor completo pós-T0: custódia/entrada, pagamento, fiscal e outbox
 * confirmada. Usado pela prova `-db` de captura inclusiva. */
export async function readAfterOpenFacts(tx: FactTx, tenantId: string, t0: string): Promise<AfterOpenFact[]> {
  const [facts, dispatches] = await Promise.all([
    readCustodyPaymentFiscalFacts(tx, tenantId, t0),
    readConfirmedImpoundDispatches(tx, tenantId, t0),
  ]);
  return [...facts, ...dispatches];
}

/** Resolução de fontes para o serviço Prisma da volta. Leitura de fatos é real;
 * alçada viva, reentrada e reconciliação permanecem fail-closed até a infra de
 * autoridade do M14-10 / M14-11 ser ligada (não se inventa regra de negócio). */
export const resolvePrismaAfterOpenFacts: ResolveAfterOpenRollbackSources = (tx, scope) => ({
  readFacts: (t0) => readCustodyPaymentFiscalFacts(tx, scope.tenantId, t0),
  verifyDrain: async () => true,
  revalidateApprovals: async () => false,
  verifyReentry: async () => false,
  readReconciliation: async () => undefined,
});