import type { Prisma } from "@prisma/client";

import { calculatePayoutPlan } from "../payouts/payout-allocation.engine.js";
import { resolveEffectivePayoutRule } from "../payouts/payout-allocation.service.js";
import type { PayoutCalculationRule, PayoutProfileShare } from "../payouts/payout-allocation.types.js";
import { resolvePlatformMarginSnapshot } from "../payouts/payout-platform-margin.service.js";
import { PrismaPayoutRepository } from "../payouts/payout-store.prisma.js";
import { resolvePayoutTaxSnapshot } from "../payouts/payout-tax-setting.service.js";
import { PAYOUT_RECIPIENT_STATUSES, PayoutError } from "../payouts/payout.types.js";
import { PrismaProviderTariffRepository } from "../subscription-billing/providers/provider-tariff.prisma.js";
import { ProviderTariffError, ProviderTariffService } from "../subscription-billing/providers/provider-tariff.service.js";
import type { ImpoundLedgerInputsPort, ImpoundLedgerInputsResolution } from "./impound-payment.types.js";

function account(row: { status: string; account_confirmed_at: Date | null; payment_account_ref: string | null }) {
  const status = PAYOUT_RECIPIENT_STATUSES.find(candidate => candidate === row.status);
  if (!status) throw new PayoutError(422, "recipient_resolution_failed", "Invalid payout recipient status.");
  return { status, accountConfirmed: row.account_confirmed_at !== null, paymentAccountRef: row.payment_account_ref ?? undefined };
}

export function createPrismaImpoundLedgerInputs(tx: Prisma.TransactionClient): ImpoundLedgerInputsPort {
  const tariffs = new ProviderTariffService(new PrismaProviderTariffRepository(tx));
  return {
    async resolve({ tenantId, yardId, serviceDueCents, method, at }): Promise<ImpoundLedgerInputsResolution> {
      // D-DONO-3012-CARTAO-A-VISTA (30/12): cartão no pagamento público é aceito SÓ À VISTA
      // (uma parcela) e só cartão brasileiro — o portal não oferece parcelamento, e a fonte resolve
      // a dimensão única (doméstico, 1 parcela). Qualquer outra dimensão (mais parcelas ou cartão
      // de fora) não tem tarifa nesta fonte e é recusada com motivo claro da lista fechada
      // (LEDGER_REFUSAL_REASONS): `provider_tariff_dimensions_unresolved`/`provider_tariff_not_configured`.
      if (method !== "pix" && method !== "credit_card") return { ok: false, reason: "provider_tariff_dimensions_unresolved" };
      const tariffDimensions = method === "pix"
        ? { cardRegion: "not_applicable", installmentCount: 0 } as const
        : { cardRegion: "domestic", installmentCount: 1 } as const;
      try {
        const tariff = await tariffs.resolve({
          provider: "stripe", currency: "BRL", paymentMethod: method, ...tariffDimensions,
        }, at);

        const store = new PrismaPayoutRepository(tx);
        const where = { tenant_id: tenantId, yard_id: yardId };
        const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId }, select: { active: true } });
        if (!yard) return { ok: false, reason: "ledger_yard_unset" };

        const taxPeriod = { valid_from: { lte: at }, OR: [{ valid_to: null }, { valid_to: { gt: at } }] };
        const [rules, orgTaxes, yardTaxes, margins, destinations] = await Promise.all([
          store.listRuleHistory(tenantId, yardId),
          tx.tenantPayoutSetting.findMany({ where: { tenant_id: tenantId, ...taxPeriod } }),
          tx.yardPayoutTaxSetting.findMany({ where: { ...where, ...taxPeriod } }),
          tx.platformPayoutShareRate.findMany({ where: { tenant_id: tenantId, status: "ACTIVE",
            effective_from: { lte: at },
            OR: [{ effective_to: null }, { effective_to: { gt: at } }] } }),
          tx.payoutRecipient.findMany({ where: { tenant_id: tenantId, kind: { in: ["ORGANIZATION", "PLATFORM"] }, status: "ACTIVE" },
            orderBy: { id: "asc" } }),
        ]);
        const selected = resolveEffectivePayoutRule(rules, yardId, null, at);
        let rule: PayoutCalculationRule | null = null;
        let profileShares: PayoutProfileShare[] = [];
        if (selected?.profileId) {
          const profile = await tx.yardPayoutProfile.findFirst({
            where: { ...where, id: selected.profileId, receipt_mode: "PLATFORM_ACCOUNT", version: { gt: 0 } },
            include: { shares: { where: { tenant_id: tenantId }, include: { recipient: true } } },
          });
          if (!profile || profile.shares.some(share => share.recipient.tenant_id !== tenantId ||
              share.recipient.yard_id !== yardId || share.recipient.kind !== "YARD")) {
            return { ok: false, reason: "recipient_resolution_failed" };
          }
          rule = { kind: "PROFILE", id: selected.id, version: selected.version, profileId: profile.id, profileVersion: profile.version, yardPercentage: selected.yardPercentage };
          profileShares = profile.shares.map(share => ({
            recipientId: share.recipient_id, percentage: share.percentage.toString(),
            enteredProfileAt: share.entered_profile_at, entrySeq: share.entry_seq, recipient: account(share.recipient),
          }));
        } else if (selected) {
          const recipient = selected.recipientId && await tx.payoutRecipient.findFirst({
            where: { ...where, id: selected.recipientId, kind: "YARD" },
          });
          if (!recipient || selected.percentage === undefined) return { ok: false, reason: "recipient_resolution_failed" };
          rule = { kind: "DIRECT", id: selected.id, version: selected.version,
            recipientId: recipient.id, percentage: selected.percentage, recipient: account(recipient) };
        }

        const mapTax = (row: Pick<(typeof yardTaxes)[number], "id" | "municipal_tax_rate" | "valid_from" | "valid_to">) => ({
          id: row.id, municipalTaxRate: row.municipal_tax_rate.toString(), validFrom: row.valid_from, validTo: row.valid_to,
        });
        const tax = resolvePayoutTaxSnapshot(orgTaxes.map(row => ({ ...mapTax(row), invoiceTaxRate: row.invoice_tax_rate.toString() })),
          yardTaxes.map(mapTax), at);
        const { platformMarginRate, platformMarginRuleId } = resolvePlatformMarginSnapshot(margins.flatMap(row => {
          if (row.effective_from === null) return [];
          return [{
            id: row.id, version: row.version, status: "ACTIVE" as const,
            percentage: row.rate_percent.toFixed(6),
            validFrom: row.effective_from, validTo: row.effective_to, contractApprovedAt: row.contract_approved_at,
          }];
        }), at);
        if (platformMarginRuleId === null) return { ok: false, reason: "platform_margin_not_configured" };
        const plan = calculatePayoutPlan({ ...tax, platformMarginRate, rule, profileShares,
          yardActive: yard.active, serviceDueCents: BigInt(serviceDueCents), gatewayFeeCents: 0n });
        const manager = destinations.find(row => row.kind === "ORGANIZATION" &&
          row.account_confirmed_at !== null && row.payment_account_ref?.trim());
        const platform = destinations.find(row => row.kind === "PLATFORM" &&
          row.account_confirmed_at === null && row.payment_account_ref === null);
        if (!manager || (plan.platformMarginCents > 0n && !platform)) return { ok: false, reason: "recipient_resolution_failed" };

        const managerAmountCents = Number(plan.allocations.find(part => part.kind === "RESIDUAL")?.amountCents ?? 0n);
        return {
          ok: true,
          payout: { yardActive: yard.active, rule: rule ? { id: rule.id, profileId: rule.kind === "PROFILE" ? rule.profileId : undefined } : null, plan },
          value: { yardId, serviceDueCents, tariff, chargeBusinessAt: at,
            platformMarginPercentage: platformMarginRate, yardRecipientRef: yardId, managerRecipientRef: manager.id,
            yardAmountCents: serviceDueCents - managerAmountCents, managerAmountCents },
        };
      } catch (error) {
        if (error instanceof ProviderTariffError) return { ok: false, reason: error.reason };
        if (error instanceof PayoutError) return { ok: false, reason: error.reason };
        throw error;
      }
    },
  };
}
