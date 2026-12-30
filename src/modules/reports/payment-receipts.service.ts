import { env } from "../../config/env.js";
import { resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { maskName } from "../parties/party.dto.js";
import { formatCents, parseCents } from "./billing/billing.money.js";
import { buildPaymentReceiptsExport } from "./payment-receipts.export.js";
import { PAYMENT_RECEIPT_STATUSES, type PaymentReceiptBreakdown, type PaymentReceiptDataset, type PaymentReceiptFact, type PaymentReceiptFilters, type PaymentReceiptItem, type PaymentReceiptReport, type PaymentReceiptSource, type PaymentReceiptStatus } from "./payment-receipts.types.js";
import { ExportJobStore, ImmediateExportExecutor, type ExportExecutor } from "./report.export-jobs.js";
import { SYNC_EXPORT_LIMIT } from "./report.service.js";
import { ReportError, type ReportActor, type ReportExportFormat } from "./report.types.js";

/** Só o crédito confirmado deste destinatário vira "recebido"; valor retido é devido, nunca recebido. */
function statusOf(fact: PaymentReceiptFact): PaymentReceiptStatus {
  if (parseCents(fact.refundedAmount) >= parseCents(fact.amount)) return "REFUNDED";
  if (fact.partKind === "PLATFORM_MARGIN") return "PLATFORM_MARGIN";
  if (fact.partKind === "HOLD") {
    if (fact.partStatus === "DUE") return "RETAINED";
    if (fact.partStatus === "RELEASED") return "RELEASED";
    throw new Error("Unexpected payout hold status");
  }
  if (fact.creditedAmount !== null) return "RECEIVED";
  if (fact.partStatus === "SENT") return "SENT";
  if (fact.partStatus === "CALCULATED") return "TO_PAY";
  throw new Error("Unexpected payout part status");
}

function toItem(fact: PaymentReceiptFact, readPersonal: boolean): PaymentReceiptItem {
  const status = statusOf(fact);
  const open = parseCents(fact.amount) - parseCents(fact.refundedAmount);
  const received = status === "RECEIVED" ? parseCents(fact.creditedAmount!) - parseCents(fact.refundedAmount) : 0n;
  const pending = status === "RECEIVED" || status === "PLATFORM_MARGIN" || status === "REFUNDED" ? 0n : open;
  return {
    id: fact.id, paymentId: fact.paymentId, partKind: fact.partKind, holdReason: fact.holdReason, amount: fact.amount, refundedAmount: fact.refundedAmount,
    confirmedOn: fact.confirmedOn, recipientId: fact.recipientId,
    recipientName: readPersonal || fact.recipientKind !== "YARD" ? fact.recipientName : maskName(fact.recipientName ?? undefined),
    recipientKind: fact.recipientKind, issuedOn: fact.issuedOn, paidOn: fact.paidOn, vehiclePlate: fact.vehiclePlate,
    removalDocumentNumber: fact.removalDocumentNumber, branchId: fact.branchId, branchName: fact.branchName, yardId: fact.yardId, yardName: fact.yardName,
    paymentMethod: fact.paymentMethod, currency: fact.currency,
    receivedAmount: formatCents(received), pendingAmount: formatCents(pending), status,
  };
}

function breakdown<Key>(items: readonly PaymentReceiptItem[], keyOf: (item: PaymentReceiptItem) => Key): PaymentReceiptBreakdown<Key>[] {
  const groups = new Map<Key, { count: number; cents: bigint }>();
  for (const item of items) {
    const group = groups.get(keyOf(item)) ?? { count: 0, cents: 0n };
    groups.set(keyOf(item), { count: group.count + 1, cents: group.cents + parseCents(item.amount) });
  }
  return [...groups].map(([key, { count, cents }]) => ({ key, count, amount: formatCents(cents) }));
}

export function buildPaymentReceiptReport(dataset: PaymentReceiptDataset, options: { readonly status?: PaymentReceiptStatus; readonly readPersonal: boolean }): PaymentReceiptReport {
  const facts = options.status ? dataset.facts.filter((fact) => statusOf(fact) === options.status) : dataset.facts;
  const currencies = new Set([...facts.map((fact) => fact.currency), ...dataset.held.map((held) => held.currency)]);
  if (currencies.size > 1) throw new ReportError(409, "MIXED_CURRENCY", "mixed_currency", "O relatório contém mais de uma moeda.");
  const items = facts.map((fact) => toItem(fact, options.readPersonal));
  // Imposto, tarifa e total cobrado são do pagamento: uma vez por cobrança, por mais partes que ela tenha.
  const payments = [...new Map(facts.map((fact) => [fact.paymentId, fact])).values()];
  const sum = <Row>(rows: readonly Row[], pick: (row: Row) => string) => formatCents(rows.reduce((total, row) => total + parseCents(pick(row)), 0n));
  const pendingOf = (statuses: readonly PaymentReceiptStatus[]) => sum(items.filter((item) => statuses.includes(item.status)), (item) => item.pendingAmount);
  const byStatus = breakdown(items, (item) => item.status);
  return {
    items,
    totals: {
      currency: [...currencies][0] ?? null,
      parts: items.length,
      payments: payments.length,
      amount: sum(items, (item) => item.amount),
      received: sum(items, (item) => item.receivedAmount),
      toPay: pendingOf(["TO_PAY", "SENT", "RELEASED"]),
      retained: pendingOf(["RETAINED"]),
      refunded: sum(items, (item) => item.refundedAmount),
      platformMargin: formatCents(items.reduce((total, item) => item.status === "PLATFORM_MARGIN" ? total + parseCents(item.amount) - parseCents(item.refundedAmount) : total, 0n)),
      gross: sum(payments, (fact) => fact.grossAmount),
      gatewayFee: sum(payments, (fact) => fact.gatewayFee),
      invoiceTax: sum(payments, (fact) => fact.invoiceTax),
      municipalTax: sum(payments, (fact) => fact.municipalTax),
      byMethod: breakdown(items, (item) => item.paymentMethod)
        .sort((left, right) => Number(left.key === null) - Number(right.key === null) || (left.key ?? "").localeCompare(right.key ?? "")),
      byStatus: PAYMENT_RECEIPT_STATUSES.flatMap((status) => byStatus.filter((group) => group.key === status)),
    },
    heldPayments: { count: dataset.held.reduce((total, held) => total + held.count, 0), amount: sum(dataset.held, (held) => held.amount) },
  };
}

export class PaymentReceiptReportService {
  constructor(
    private readonly source: PaymentReceiptSource,
    private readonly scopes: UserAccessScopeReader,
    private readonly jobs = new ExportJobStore(),
    private readonly executor: ExportExecutor = new ImmediateExportExecutor(),
    private readonly syncExportLimit = SYNC_EXPORT_LIMIT,
  ) {}

  async list(actor: ReportActor, filters: PaymentReceiptFilters, pagination: { readonly limit: number; readonly offset: number }) {
    const { items, ...report } = await this.report(actor, filters, await this.scope(actor));
    const { limit, offset } = pagination;
    return { items: items.slice(offset, offset + limit), total: items.length, limit, offset, period: { from: filters.from, to: filters.to }, ...report };
  }

  async requestExport(actor: ReportActor, filters: PaymentReceiptFilters, format: ReportExportFormat) {
    const scope = await this.scope(actor);
    const report = await this.report(actor, filters, scope);
    const build = async () => {
      const file = buildPaymentReceiptsExport(format, report, filters);
      const { from, to, branchId, yardId, recipientId, method, status } = filters;
      await this.source.recordExport(actor.tenantId, actor.userId, {
        report: "payment_receipts", format, from, to, record_count: file.rowCount,
        ...(branchId ? { branch_id: branchId } : {}), ...(yardId ? { yard_id: yardId } : {}), ...(recipientId ? { recipient_id: recipientId } : {}),
        ...(method ? { method } : {}), ...(status ? { status } : {}),
      });
      return file;
    };
    if (report.items.length <= this.syncExportLimit) return { status: 200, file: await build() };
    const jobId = this.jobs.enqueue(actor.tenantId, actor.userId, "payment_receipts", scopeKey(scope, actor));
    this.executor.schedule(async () => {
      try {
        this.jobs.markReady(jobId, await build());
      } catch {
        this.jobs.markFailed(jobId);
      }
    });
    return { status: 202, jobId };
  }

  /** O arquivo pronto só sai para quem o pediu e enquanto o alcance e a leitura de nomes forem os mesmos do pedido. */
  async getExport(actor: ReportActor, jobId: string) {
    const job = this.jobs.get(jobId, actor, "payment_receipts");
    if (!job || job.scopeKey !== scopeKey(await this.scope(actor), actor)) {
      throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    }
    if (job.status === "failed") throw new ReportError(503, "REPORT_EXPORT_UNAVAILABLE", "export_failed", "Não foi possível gerar a exportação.");
    return job.status === "ready" && job.file ? { status: 200, file: job.file } : { status: 202, jobId };
  }

  private scope(actor: ReportActor) {
    return resolveEffectiveActorAccessScope(this.scopes, actor);
  }

  private async report(actor: ReportActor, filters: PaymentReceiptFilters, scope: EffectiveUserAccessScope) {
    // Pátio fora do alcance não casa linha nenhuma: a resposta é igual à de um pátio inexistente.
    const dataset = await this.source.read({ ...filters, tenantId: actor.tenantId, ...(scope.organizationWide ? {} : { yardIds: [...scope.yardIds] }) });
    return buildPaymentReceiptReport(dataset, { status: filters.status, readPersonal: actor.permissions.includes("parties:read_personal") });
  }
}

function scopeKey(scope: EffectiveUserAccessScope, actor: ReportActor): string {
  return JSON.stringify([actor.permissions.includes("parties:read_personal"), scope.organizationWide ? "organization" : [...scope.yardIds].sort()]);
}

export type PaymentReceiptServiceResolver = () => Promise<PaymentReceiptReportService>;
let defaultService: Promise<PaymentReceiptReportService> | undefined;
export async function createDefaultPaymentReceiptReportService(): Promise<PaymentReceiptReportService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    throw new ReportError(503, "REPORT_UNAVAILABLE", "payment_receipts_unavailable", "Relatório temporariamente indisponível.");
  }
  defaultService ??= Promise.all([import("../../database/prisma.js"), import("./payment-receipts.repository.js")]).then(([{ prisma }, { PrismaPaymentReceiptSource }]) =>
    new PaymentReceiptReportService(new PrismaPaymentReceiptSource(prisma), new RlsUserAccessScopeRepository(prisma)));
  return defaultService;
}
