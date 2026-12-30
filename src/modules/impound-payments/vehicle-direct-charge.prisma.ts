import { Prisma, type PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { moneyToCents } from "../charging/charge.validators.js";
import { resolveVehicleConnectIssuance, type VehicleConnectScope } from "./vehicle-connect.service.js";
import { lockVehicleConnectBinding } from "./vehicle-connect.prisma.js";
import {
  prepareVehicleDirectAttempt,
  VehicleDirectChargeError,
  type VehicleDirectAttempt,
  type VehicleDirectDispatchStore,
} from "./vehicle-direct-charge.service.js";

type ReadyInput = Pick<Parameters<typeof prepareVehicleDirectAttempt>[0], "method" | "quote" | "release" | "now"> &
  VehicleConnectScope & { intentId: string; expectedVersion: number };

type AttemptRow = Omit<VehicleDirectAttempt, "rate" | "serviceCents" | "marginCents" | "feeCents" | "amountCents"> & {
  rateId: string;
  rateVersion: number;
  ratePercent: string;
  serviceCents: bigint;
  marginCents: bigint;
  feeCents: bigint;
  amountCents: bigint;
  providerIntentId: string | null;
  state: "ready" | "dispatching" | "uncertain" | "sent" | "refused" | "divergent";
};

async function findAttemptForDispatch(tx: Prisma.TransactionClient, scope: VehicleConnectScope, attemptId: string, lock = true) {
  const [row] = await tx.$queryRaw<AttemptRow[]>`
    SELECT a.id, a.tenant_id AS "tenantId", a.environment, a.intent_id AS "intentId", a.yard_id AS "yardId",
           a.version, a.binding_version AS "bindingVersion", v.account_id AS "accountId",
           v.credential_version AS "credentialVersion", a.rate_id AS "rateId", a.rate_version AS "rateVersion",
           a.rate_percent::text AS "ratePercent", a.method, a.issued_at AS "issuedAt", a.expires_at AS "expiresAt",
           a.quote_id AS "quoteId", a.service_cents AS "serviceCents", a.fee_cents AS "feeCents",
           a.margin_cents AS "marginCents", a.amount_cents AS "amountCents", o.state, o.provider_intent_id AS "providerIntentId"
    FROM vehicle_direct_charge_attempts a
    JOIN vehicle_direct_charge_outbox o ON o.tenant_id = a.tenant_id AND o.attempt_id = a.id
    JOIN vehicle_connect_binding_versions v
      ON v.tenant_id = a.tenant_id AND v.environment = a.environment AND v.version = a.binding_version
    WHERE a.tenant_id = ${scope.tenantId}::uuid AND a.environment = ${scope.environment} AND a.id = ${attemptId}::uuid
    ${lock ? Prisma.sql`FOR UPDATE OF o` : Prisma.empty}
  `;
  if (!row) return null;
  const { state, providerIntentId, rateId, rateVersion, ratePercent, serviceCents, feeCents, marginCents, amountCents, ...rest } = row;
  const attempt: VehicleDirectAttempt = {
    ...rest,
    rate: { id: rateId, version: rateVersion, percent: ratePercent },
    serviceCents: Number(serviceCents), feeCents: Number(feeCents), marginCents: Number(marginCents), amountCents: Number(amountCents),
  };
  return { state, attempt, providerIntentId };
}

export async function reserveVehicleDirectChargeInTx(tx: Prisma.TransactionClient, input: ReadyInput) {
  if (!input.release) throw new VehicleDirectChargeError("dispatch_off");
  const [guideLock] = await tx.$queryRaw<{ process_id: string }[]>`
    SELECT p.id AS process_id
    FROM impound_payment_intents i
    JOIN impound_processes p ON p.tenant_id = i.tenant_id AND p.id = i.process_id
    WHERE i.tenant_id = ${input.tenantId}::uuid AND i.id = ${input.intentId}::uuid
    FOR UPDATE OF p
  `;
  if (!guideLock) throw new VehicleDirectChargeError("guide_unavailable");
  const binding = await lockVehicleConnectBinding(tx, input);
  await acquireNamedLockExclusive(tx, `vehicle_direct_charge:${input.tenantId}:${input.intentId}`);
  const [prior] = await tx.$queryRaw<{ id: string; version: number; state: AttemptRow["state"] }[]>`
    SELECT a.id, a.version, o.state
    FROM vehicle_direct_charge_attempts a
    JOIN vehicle_direct_charge_outbox o ON o.tenant_id = a.tenant_id AND o.attempt_id = a.id
    WHERE a.tenant_id = ${input.tenantId}::uuid AND a.intent_id = ${input.intentId}::uuid
    ORDER BY a.version DESC LIMIT 1 FOR SHARE OF o
  `;
  if ((prior?.version ?? 0) !== input.expectedVersion) throw new VehicleDirectChargeError("attempt_conflict");
  if (prior && prior.state !== "refused") throw new VehicleDirectChargeError("attempt_pending");

  const [otherPayable] = await tx.$queryRaw<{ id: string }[]>`
    SELECT a.id FROM vehicle_direct_charge_attempts a
    JOIN vehicle_direct_charge_outbox o ON o.tenant_id = a.tenant_id AND o.attempt_id = a.id
    JOIN impound_payment_intents i ON i.tenant_id = a.tenant_id AND i.id = a.intent_id
    WHERE a.tenant_id = ${input.tenantId}::uuid AND i.process_id = ${guideLock.process_id}::uuid
      AND a.intent_id <> ${input.intentId}::uuid AND o.state <> 'refused'
    LIMIT 1
  `;
  if (otherPayable) throw new VehicleDirectChargeError("attempt_pending");

  // The process lock is already held by the caller. An existing legacy
  // dispatch, even a failed one, may have created a payable guide.
  const legacy = await tx.impoundPaymentLedger.findFirst({
    where: { tenant_id: input.tenantId, intent_id: input.intentId, operation: { startsWith: "charge:" } },
    select: { id: true },
  });
  if (legacy) throw new VehicleDirectChargeError("attempt_conflict");

  const method = input.method === "credit" || input.method === "debit" ? input.method + "_card" : input.method;
  const guide = await tx.impoundPaymentIntent.findFirst({
    where: {
      tenant_id: input.tenantId, id: input.intentId, status: "pending", provider: "stripe",
      external_charge_id: null, currency: "BRL", methods: { equals: [method] },
    },
    select: {
      id: true, amount: true, created_at: true, expires_at: true,
      process: { select: { yard_id: true } },
    },
  });
  if (!guide?.process.yard_id) throw new VehicleDirectChargeError("guide_unavailable");

  const rate = await tx.platformPayoutShareRate.findFirst({
    where: {
      tenant_id: input.tenantId, status: { in: ["ACTIVE", "ARCHIVED"] },
      effective_from: { lte: guide.created_at }, contract_approved_at: { lte: guide.created_at },
      OR: [{ effective_to: null }, { effective_to: { gt: guide.created_at } }],
    },
    orderBy: [{ effective_from: "desc" }, { version: "desc" }],
    select: { id: true, version: true, rate_percent: true },
  });
  const attempt = prepareVehicleDirectAttempt({
    ...input,
    version: (prior?.version ?? 0) + 1,
    binding,
    rate: rate ? { id: rate.id, version: rate.version, percent: rate.rate_percent.toFixed(6) } : null,
    guide: {
      intentId: guide.id, yardId: guide.process.yard_id, issuedAt: guide.created_at,
      expiresAt: guide.expires_at, serviceCents: moneyToCents(guide.amount.toFixed(2)),
    },
  });
  await tx.$executeRaw`
    INSERT INTO vehicle_direct_charge_attempts (
      tenant_id, id, environment, intent_id, yard_id, version, binding_version, rate_id, rate_version, rate_percent,
      method, issued_at, expires_at, quote_id, service_cents, margin_cents, fee_cents, amount_cents
    ) VALUES (
      ${attempt.tenantId}::uuid, ${attempt.id}::uuid, ${attempt.environment}, ${attempt.intentId}::uuid, ${attempt.yardId}::uuid,
      ${attempt.version}, ${attempt.bindingVersion}, ${attempt.rate.id}::uuid, ${attempt.rate.version},
      ${attempt.rate.percent}::numeric, ${attempt.method}, ${attempt.issuedAt}, ${attempt.expiresAt}, ${attempt.quoteId},
      ${attempt.serviceCents}::bigint, ${attempt.marginCents}::bigint, ${attempt.feeCents}::bigint, ${attempt.amountCents}::bigint
    )
  `;
  await tx.$executeRaw`
    INSERT INTO vehicle_direct_charge_outbox (tenant_id, attempt_id)
    VALUES (${attempt.tenantId}::uuid, ${attempt.id}::uuid)
  `;
  return attempt;
}

export function createVehicleDirectDispatchStore(client: PrismaClient): VehicleDirectDispatchStore {
  return {
    claim: (scope, attemptId, now, release) => withTenantRls(client, scope.tenantId, async (tx) => {
      const [guide] = await tx.$queryRaw<{ status: string }[]>`
        SELECT i.status
        FROM vehicle_direct_charge_attempts a
        JOIN impound_payment_intents i ON i.tenant_id = a.tenant_id AND i.id = a.intent_id
        JOIN impound_processes p ON p.tenant_id = i.tenant_id AND p.id = i.process_id
        WHERE a.tenant_id = ${scope.tenantId}::uuid AND a.environment = ${scope.environment} AND a.id = ${attemptId}::uuid
        FOR UPDATE OF p
      `;
      if (!guide) return null;
      const binding = await lockVehicleConnectBinding(tx, scope);
      const work = await findAttemptForDispatch(tx, scope, attemptId);
      if (!work) return null;
      const { state, attempt } = work;
      if (state === "dispatching" || state === "uncertain") return { action: "find", attempt };
      if (state !== "ready" || guide.status !== "pending" || !(now < attempt.expiresAt) ||
          binding?.accountId !== attempt.accountId || binding.credentialVersion !== attempt.credentialVersion ||
          !resolveVehicleConnectIssuance({
            ...scope,
            platformEnabled: release?.homologatedMethods.includes(attempt.method) === true,
            credentialVersion: release?.credentialVersion ?? null,
            snapshot: binding,
            method: attempt.method,
          })) return null;
      await tx.$executeRaw`
        UPDATE vehicle_direct_charge_outbox SET state = 'dispatching', updated_at = ${now}
        WHERE tenant_id = ${scope.tenantId}::uuid AND attempt_id = ${attempt.id}::uuid
      `;
      return { action: "create", attempt };
    }),
    finish: (attempt, outcome) => withTenantRls(client, attempt.tenantId, async (tx) => {
      await tx.$executeRaw`
        UPDATE vehicle_direct_charge_outbox
        SET state = ${outcome.state}, updated_at = CURRENT_TIMESTAMP,
            provider_intent_id = ${outcome.state === "sent" ? outcome.providerIntentId : null},
            refusal_code = ${outcome.state === "refused" ? outcome.code : null}
        WHERE tenant_id = ${attempt.tenantId}::uuid AND attempt_id = ${attempt.id}::uuid
          AND state IN ('dispatching', 'uncertain')
      `;
    }),
  };
}

export async function findConfirmedVehicleDirectAttempt(
  tx: Prisma.TransactionClient, scope: VehicleConnectScope & { accountId: string }, attemptId: string, lock = false,
) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(attemptId)) return null;
  const work = await findAttemptForDispatch(tx, scope, attemptId, lock);
  if (work?.state !== "sent" || !work.providerIntentId || work.attempt.accountId !== scope.accountId) return null;
  return { attempt: work.attempt, providerIntentId: work.providerIntentId };
}
