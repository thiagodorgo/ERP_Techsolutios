import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";

import { insertFilialSql } from "./yard-branch-seed.js";

export async function seedPaymentProviderConnection(
  tx: Prisma.TransactionClient,
  tenantId: string,
  provider: "asaas" | "stripe",
  id: string = randomUUID(),
): Promise<string> {
  await tx.providerConnection.create({ data: {
    tenant_id: tenantId, id, provider, kind: "payment", environment: "sandbox",
    label: "Conexão de teste", status: "active", created_by: randomUUID(),
  } });
  return id;
}

export async function seedReferencedPaymentIntent(
  tx: Prisma.TransactionClient,
  tenantId: string,
  connectionId: string,
  intentId: string,
  provider: "asaas" | "stripe" = "stripe",
): Promise<void> {
  const tenant = { tenant_id: tenantId };
  const branchId = await insertFilialSql(tx, tenantId);
  const yard = await tx.yard.create({
    data: { ...tenant, branch_id: branchId, name: "Pátio sintético", address: "Rua sintética" },
  });
  const profile = await tx.jurisdictionProfile.create({
    data: { ...tenant, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT" },
  });
  const process = await tx.impoundProcess.create({ data: {
    ...tenant, yard_id: yard.id, profile_id: profile.id, origin_authority: "Autoridade",
    vehicle_unidentified: true, unidentified_reason: "Em identificação", status: "ACTIVE_CUSTODY",
    entered_at: new Date(), regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
    regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
    regime_auction_edict_business_days: profile.auction_edict_business_days,
    regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
  } });
  await seedPaymentProviderConnection(tx, tenantId, provider, connectionId);
  await tx.impoundPaymentIntent.create({ data: {
    ...tenant, id: intentId, process_id: process.id, provider, payment_connection_id: connectionId,
    amount: 100, methods: ["pix"], payer_name: "Pagador sintético", payer_document: "00000000000",
    expires_at: new Date(Date.now() + 3600000), settled_charge_ids: [],
  } });
}
