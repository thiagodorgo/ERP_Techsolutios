import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../src/database/rls.js";
import { seedPaymentProviderConnection } from "./referenced-payment-intent-seed.js";

interface Organization {
  tenantId: string;
  jurisdictionId: string;
  organizationId: string;
  organizationAccountRef: string;
}

interface RuleSeed {
  rule: { id: string };
  profile: { id: string };
  partners: string[];
  eligiblePartnerIndices?: readonly number[];
  providerSplitRef?: string;
}

export async function seedLedgerCharge(
  admin: PrismaClient, client: PrismaClient, org: Organization, yardId: string,
  plate: string, start: Date, businessAt: Date, ruled?: RuleSeed,
  /** Formas aceitas na cobrança (padrão Pix) e a margem de 2,50 da plataforma, quando a organização tem a taxa ativa. */
  options: { methods?: string[]; platformId?: string } = {},
) {
  const process = await admin.impoundProcess.create({ data: {
    tenant_id: org.tenantId, profile_id: org.jurisdictionId, yard_id: yardId, origin_authority: "Autoridade", vehicle_plate: plate, status: "ACTIVE_CUSTODY",
    entered_at: start, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
  } });
  const connectionId = await seedPaymentProviderConnection(admin, org.tenantId, "asaas");
  const intent = await admin.impoundPaymentIntent.create({ data: {
    tenant_id: org.tenantId, process_id: process.id, amount: "100.00", methods: options.methods ?? ["pix"], status: "pending", created_at: businessAt, payer_name: "Pagador sintético",
    payer_document: "00000000000", provider: "asaas", payment_connection_id: connectionId, expires_at: new Date("2030-01-01T00:00:00Z"), settled_charge_ids: [],
  } });
  const chargeId = randomUUID();
  const key = { tenant_id: org.tenantId, charge_id: chargeId, intent_id: intent.id, process_id: process.id };
  await withTenantRls(client, org.tenantId, async (tx) => {
    await tx.payoutCharge.create({ data: {
      id: chargeId, tenant_id: org.tenantId, intent_id: intent.id, process_id: process.id, yard_id: yardId, service_due_amount: 100, platform_margin_amount: options.platformId ? "2.50" : 0,
      gross_amount: options.platformId ? "102.50" : 100, gateway_fee_amount: 0, tax_invoice_amount: 5, tax_municipal_amount: 2, distributable_base_amount: 93, yard_active: true,
      rule_business_at: businessAt, ...(ruled ? { rule_id: ruled.rule.id, profile_id: ruled.profile.id } : {}),
    } });
    if (options.platformId) {
      await tx.payoutAllocation.create({ data: { ...key, kind: "PLATFORM_MARGIN", recipient_id: options.platformId, amount: "2.50" } });
    }
    const residual = {
      ...key, kind: "RESIDUAL", recipient_id: org.organizationId, amount: 7,
      payment_account_ref: org.organizationAccountRef,
    };
    if (!ruled) {
      await tx.payoutAllocation.create({ data: residual });
      await tx.payoutHold.create({ data: { ...key, due_recipient_id: null, reason: "NO_RULE", amount: 93, remaining_amount: 93 } });
      return;
    }
    const { rule, profile, partners, eligiblePartnerIndices = [0] } = ruled;
    const shares = partners.map((id, index) => ({
      id, index, amount: [46.50, 27.90, 18.60][index]!, rate: [50, 30, 20][index]!,
    }));
    await tx.payoutAllocation.createMany({ data: [
      ...shares.filter(({ index }) => eligiblePartnerIndices.includes(index)).map(({ id, index, amount, rate }) => ({
        ...key, kind: "RULE" as const, recipient_id: id, amount, rate, rule_id: rule.id, rule_version: 1,
        profile_id: profile.id, profile_version: 1, payment_account_ref: `fixture-${index}`,
      })),
      residual,
    ] });
    await tx.payoutHold.createMany({ data: shares.filter(({ index }) => !eligiblePartnerIndices.includes(index)).map(({ id, amount }) => (
      { ...key, due_recipient_id: id, reason: "PENDING_ACCOUNT", amount, remaining_amount: amount, provider_split_ref: ruled.providerSplitRef }
    )) });
  });
  return { chargeId, intentId: intent.id, processId: process.id, settle: (at: string) => admin.impoundPaymentIntent.update({
    where: { id: intent.id }, data: { status: "settled", paid_amount: "100.00", applied_amount: "100.00", settled_at: new Date(at) },
  }) };
}
