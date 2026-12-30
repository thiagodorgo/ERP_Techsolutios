
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import express from "express";

import { env } from "../src/config/env.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaCteReservationRepository } from "../src/modules/fiscal/cte-reservation.repository.js";
import { PrismaCteCancelRepository } from "../src/modules/fiscal/cte-cancel-prisma.repository.js";
import { CteCancellationService } from "../src/modules/fiscal/cte-cancel.service.js";
import { ClosedCTeIssuer } from "../src/modules/fiscal/cte-issuer.port.js";
import { assertFiscalRitoInTx } from "../src/modules/fiscal/fiscal-reversal.guard.js";
import { openPrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { dropDisposableGlobalRoles, ensureSharedGlobalRole, withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const issuerDocument = "00000000000000";
const environment = "HOMOLOGATION";
async function seedFixture(db: PrismaClient, tenantId?: string) {
  const tag = randomUUID();
  const tenant_id = tenantId ?? (await db.tenant.create({
    data: { name: "Matriz sintética", slug: `cte-cancel-${tag}`, status: "active", modules: ["patios"] },
  })).id;
  const series = tenantId ? "008" : "007";
  const user = await db.user.create({ data: { tenant_id, name: "Operador", email: `${tag}@test.invalid`, status: "active" } });
  const branch_id = await insertFilialSql(db, tenant_id);
  const yard = await db.yard.create({ data: { tenant_id, branch_id, name: `Pátio ${series}`, address: "Rua X, 1", city_ibge_code: "3550308" } });
  const p = await db.jurisdictionProfile.create({
    data: { tenant_id, name: `Perfil ${series}`, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS" },
  });
  const [process] = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status)
    VALUES (${tenant_id}::uuid, ${p.id}::uuid, ${yard.id}::uuid, 'Autoridade sintética', true, 'Placa adulterada', 'ACTIVE_CUSTODY')
    RETURNING id
  `;
  assert.ok(process);
  const process_id = process.id;
  const issuer = await db.tenantFiscalSetting.create({ data: {
    tenant_id, scope_type: "TENANT", issuer_document: issuerDocument, issuer_municipality_code: "3550308",
    credential_secret_ref: "synthetic-not-a-secret", created_by: user.id, status: "DRAFT",
  } });
  const profile = await db.fiscalCteProfile.create({ data: {
    tenant_id, issuer_setting_id: issuer.id, version: tenantId ? 2 : 1, model: 57, uf: "SP", cfop: "9999",
    nature: "Operação sintética", series, environment, source_ref: "fixtures/cte-synthetic.txt:12", created_by: user.id,
  } });
  const confirmation = await db.fiscalCteTransportConfirmation.create({ data: {
    tenant_id, process_id, version: 1, confirmed_by_user_id: user.id, confirmed_at: new Date(),
    origin_city: "São Paulo", origin_uf: "SP", origin_ibge: "3550308",
    destination_city: "Santos", destination_uf: "SP", destination_ibge: "3548500",
  } });
  const classification = await db.fiscalServiceClassification.create({ data: {
    tenant_id, service_code: tenantId ? "06.06" : "06.04", description: "Transporte sintético", is_cte: true,
    created_by: user.id, updated_by: user.id,
  } });
  const municipalClass = await db.fiscalServiceClassification.create({ data: {
    tenant_id, service_code: tenantId ? "06.07" : "06.05", description: "Serviço sintético", is_cte: false,
    created_by: user.id, updated_by: user.id,
  } });
  const rule = await db.fiscalTaxRule.create({ data: {
    tenant_id, yard_id: yard.id, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS",
    rate_percent: "5.000000", regime: "1", created_by: user.id,
  } });
  const sequence = await db.fiscalSequence.create({ data: {
    tenant_id, issuer_document: issuerDocument, series, environment, next_number: 8,
    confirmed_last_number: 6, confirmed_by: user.id,
  } });
  const addCharge = (kind: "REMOVAL" | "ADDITIONAL") => db.processCharge.create({ data: {
    tenant_id, process_id, kind, unit_amount: "100.00", total_amount: "100.00", settled_at: new Date(),
  } });
  const charge = await addCharge("REMOVAL");
  const otherCharge = await addCharge("ADDITIONAL");
  const document = await db.fiscalCteDocument.create({ data: {
    tenant_id, process_id, yard_id: yard.id, issuer_document: issuerDocument, series, environment,
    profile_version: profile.version, confirmation_version: confirmation.version, number: 7, total_amount: "100.00",
    recipient_role: "OWNER",
    recipient_snapshot: { displayName: "Tomador Exemplo", documentKey: "sintetico" }, service_snapshot: {},
    actor_id: user.id, client_action_id: randomUUID(), payload_digest: "d".repeat(64),
  } });
  await db.fiscalCteItem.create({ data: {
    tenant_id, document_id: document.id, charge_id: charge.id, classification_id: classification.id, amount_snapshot: "100.00",
  } });
  await db.fiscalCteDocument.update({ where: { id: document.id }, data: {
    status: "CONFIRMED", access_key: "0".repeat(44), confirmed_at: new Date(), dispatch_state: "DONE",
  } });
  const createNfse = (chargeId: string) => db.fiscalDocument.create({ data: {
    tenant_id, process_id, charge_id: chargeId, yard_id: yard.id, classification_id: municipalClass.id,
    tax_rule_id: rule.id, issuer_setting_id: issuer.id, total_amount: "100.00",
    recipient_role: "OWNER", recipient_snapshot: {}, service_snapshot: {},
    actor_id: user.id, client_action_id: randomUUID(), payload_digest: "d".repeat(64), created_by: user.id, updated_by: user.id,
  } });
  const reason = "Documento emitido em duplicidade";
  const action = {
    tenant_id, actor_id: user.id, document_id: document.id, client_action_id: randomUUID(), reason,
  };
  return { tenant_id, process_id, document, charge, otherCharge, sequence, createNfse, action, classification, yard };
}

test("04b PostgreSQL: intenção durável, ocupação, D7 e sequência na mesma base", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  const kit = await openPrismaKit(url, "cte_cancel");
  try {
    const owner: PrismaClient = kit.owner;
    const runtime = kit.role.client;
    const fixture = await seedFixture(owner);
    const { action, charge, otherCharge, sequence, tenant_id, process_id } = fixture;
    const repo = new PrismaCteCancelRepository(runtime);
    const read = () => owner.fiscalCteDocument.findUniqueOrThrow({ where: { id: action.document_id } });
    const readIntent = (identity: typeof action) => owner.fiscalCteCancelAction.findUniqueOrThrow({
      where: { tenant_id_actor_id_client_action_id: {
        tenant_id, actor_id: identity.actor_id, client_action_id: identity.client_action_id,
      } },
    });
    const rito = () => withTenantRls(runtime, tenant_id, (tx) => assertFiscalRitoInTx(tx, tenant_id, process_id));

    await t.test("P4 apresenta valor, tomador, trajeto confirmado e pátio do CT-e", async () => {
      const [item] = await repo.listForProcess(tenant_id, process_id, fixture.yard.id);
      assert.deepEqual(item?.details, {
        totalAmount: "100.00", currency: "BRL", recipientName: "Tomador Exemplo",
        origin: "São Paulo/SP", destination: "Santos/SP", accessKey: "0".repeat(44), yardName: fixture.yard.name,
      });
    });

    await t.test("T04B-11 D7 recusa estorno com CT-e vivo", async () => {
      await assert.rejects(rito(), { statusCode: 422, reason: "fiscal_rito_required" });
    });

    await t.test("T04B-04 erro do emissor não muda o CT-e", async () => {
      const before = await read();
      const refusal = new CteCancellationService(repo, Object.assign(new ClosedCTeIssuer(), {
        cancel: async () => ({ kind: "rejected", code: "501" } as const),
      }));
      await assert.rejects(refusal.cancel(action), { statusCode: 422, reason: "cte_cancel_refused" });
      assert.deepEqual(await read(), before);
      assert.equal((await readIntent(action)).state, "FAILED");
    });

    await t.test("T-13b uma NFS-e não ocupa um encargo que já pertence ao CT-e", async () => {
      await assert.rejects(fixture.createNfse(charge.id), { code: "P2002" });
      assert.equal(await owner.fiscalDocument.count({ where: { tenant_id, charge_id: charge.id } }), 0);
    });

    await t.test("T04B-08 leitura do repositório respeita a organização do ator", async () => {
      const other = await owner.tenant.create({ data: { name: "Outra matriz sintética", slug: `cte-other-${randomUUID()}` } });
      assert.equal(await repo.findById(other.id, action.document_id), null);
      assert.equal(await repo.findById(tenant_id, randomUUID()), null);
      assert.equal((await repo.findById(tenant_id, action.document_id))?.id, action.document_id);
    });

    await t.test("T04B-06 replay, conflito de chave e intenção aberta", async (t) => {
      let calls = 0;
      let lookupCalls = 0;
      const requests = [action, action].map((intent) => ({ ...intent, client_action_id: randomUUID() }));
      const success = new CteCancellationService(repo, Object.assign(new ClosedCTeIssuer(), {
        cancel: async () => { calls += 1; return { kind: "unknown" } as const; },
        lookupCancel: async () => { lookupCalls += 1; return { kind: "accepted" } as const; },
      }));
      const results = await Promise.allSettled(requests.map((request) => success.cancel(request)));
      const winner = results.findIndex((result) => result.status === "fulfilled");
      const pending = results[winner];
      assert.ok(pending?.status === "fulfilled");
      assert.equal(pending.value.cancelPending, true);
      assert.equal(pending.value.document.status, "CONFIRMED");
      const rejected = results[1 - winner];
      assert.ok(rejected?.status === "rejected");
      assert.equal(rejected.reason?.reason, "cte_cancel_in_flight");
      const current = requests[winner]!;
      assert.equal((await readIntent(current)).state, "UNKNOWN");
      await assert.rejects(success.cancel({ ...current, reason: "Motivo diferente de cancelamento" }), {
        statusCode: 409, reason: "idempotency_conflict",
      });
      const nfse = await fixture.createNfse(otherCharge.id);
      assert.equal((await success.cancel(current)).document.status, "CANCELLED");
      assert.equal((await success.cancel(current)).replayed, true);
      assert.equal(calls, 1);
      assert.equal(lookupCalls, 1);
      assert.equal((await readIntent(current)).state, "COMPLETED");

      await t.test("T04B-09 cancelar não devolve número e libera só os itens do CT-e", async () => {
        const state = await read();
        assert.equal(state.number, fixture.document.number);
        assert.equal(state.access_key, "0".repeat(44));
        assert.equal(state.cancel_reason, current.reason);
        assert.equal(state.cancel_action_id, (await readIntent(current)).id);
        const sequenceNow = await owner.fiscalSequence.findFirstOrThrow({ where: { tenant_id } });
        assert.deepEqual(sequenceNow, sequence);
        assert.equal(await owner.fiscalChargeUse.count({ where: { tenant_id, charge_id: charge.id, released_at: null } }), 0);
        assert.equal(await owner.fiscalChargeUse.count({ where: { tenant_id, charge_id: charge.id, released_at: { not: null } } }), 1);
        assert.equal(await owner.fiscalChargeUse.count({ where: { tenant_id, charge_id: otherCharge.id, released_at: null } }), 1);
        assert.deepEqual(await owner.fiscalDocument.findUnique({ where: { id: nfse.id } }), nfse);
        await owner.fiscalDocument.update({ where: { id: nfse.id }, data: { status: "REJECTED" } });
        await rito();
        await owner.fiscalDocument.update({ where: { id: nfse.id }, data: { status: "DRAFT" } });
        const reserve = new PrismaCteReservationRepository(runtime);
        const identity = {
          tenantId: tenant_id, processId: process_id, actorId: current.actor_id,
          clientActionId: randomUUID(), payloadDigest: "e".repeat(64),
        };
        const now = new Date();
        const recipient = {
          id: randomUUID(), tenantId: tenant_id, processId: process_id, partyId: randomUUID(),
          role: "OWNER", source: "test", effectiveAt: now, createdAt: now,
          snapshot: {
            displayName: "Tomador sintético", documentType: "CNPJ" as const, documentKey: "11222333000181",
            recordedAt: now.toISOString(), documents: [],
            contacts: [
              { kind: "ADDRESS" as const, source: "test", street: "Rua Exemplo", city: "Campinas",
                state: "SP", neighborhood: "Centro", postalCode: "13010000", ibgeCode: "3509502" },
              { kind: "PHONE" as const, source: "test", phone: "1930000000" },
            ],
          },
        };
        const steps = (chargeId: string, confirmationVersion = 1, stateRegistration: string | null = "123456789") => ({
          authorize: async (_tx: Prisma.TransactionClient, yardId: string | null) => assert.equal(yardId, fixture.document.yard_id),
          prepare: async () => ({
            sequence: { issuerDocument, series: fixture.document.series, environment }, yardId: fixture.document.yard_id,
            profileVersion: 1, confirmationVersion, recipient,
            stateRegistration: stateRegistration ?? undefined, serviceSnapshot: {},
            items: [{ chargeId, classificationId: fixture.classification.id }],
          }),
        });
        await assert.rejects(reserve.reserve(identity, steps(charge.id)), {
          statusCode: 422, reason: "process_not_released",
        });
        await owner.impoundProcess.update({ where: { id: process_id }, data: { status: "RELEASED" } });
        await owner.processCharge.update({ where: { id: charge.id }, data: { settled_at: null } });
        await assert.rejects(reserve.reserve(identity, steps(charge.id)), {
          statusCode: 422, reason: "charge_not_settled",
        });
        assert.deepEqual(await owner.fiscalSequence.findFirstOrThrow({ where: { tenant_id } }), sequence);
        await owner.processCharge.update({ where: { id: charge.id }, data: { settled_at: new Date() } });
        await assert.rejects(reserve.reserve(identity, steps(otherCharge.id)), {
          statusCode: 409, reason: "cte_reservation_conflict",
        });
        assert.deepEqual(await owner.fiscalSequence.findFirstOrThrow({ where: { tenant_id } }), sequence);
        assert.equal(await owner.fiscalCteDocument.count({ where: { tenant_id, client_action_id: identity.clientActionId } }), 0);
        await assert.rejects(reserve.reserve(identity, steps(charge.id, 2)), {
          statusCode: 422, reason: "cte_route_confirmation_mismatch",
        });
        assert.deepEqual(await owner.fiscalSequence.findFirstOrThrow({ where: { tenant_id } }), sequence);
        await assert.rejects(reserve.reserve(identity, steps(charge.id, 1, null)), {
          statusCode: 422, reason: "recipient_fields_missing",
        });
        assert.deepEqual(await owner.fiscalSequence.findFirstOrThrow({ where: { tenant_id } }), sequence);
        assert.equal(await owner.fiscalCteDocument.count({ where: { tenant_id, client_action_id: identity.clientActionId } }), 0);
        const replacement = await reserve.reserve(identity, steps(charge.id));
        assert.equal(replacement.document.recipient_role, "OWNER");
        assert.equal((replacement.document.recipient_snapshot as { stateRegistration?: string }).stateRegistration, "123456789");
        assert.equal(replacement.document.number, 8);
        assert.equal(replacement.document.total_amount.toFixed(2), "100.00");
        assert.equal(replacement.document.dispatch_state, "PENDING");
        const replay = await reserve.reserve(identity, steps(charge.id));
        assert.equal(replay.replayed, true);
        assert.equal(replay.document.id, replacement.document.id);
        assert.equal((await owner.fiscalSequence.findFirstOrThrow({ where: { tenant_id } })).next_number, 9);
        await owner.fiscalCteDocument.update({
          where: { id: replacement.document.id },
          data: { status: "PROCESSING", dispatch_state: "SENT", dispatch_generation: 1 },
        });
        const rejection = {
          tenantId: tenant_id, processId: process_id, documentId: replacement.document.id,
          generation: 1, failureCode: "501",
        };
        assert.deepEqual(await reserve.recordDefinitiveRejection(rejection), { rejected: true, numberReturned: true });
        const reused = await reserve.reserve({ ...identity, clientActionId: randomUUID() }, steps(charge.id));
        assert.equal(reused.document.number, 8);
        assert.deepEqual(await reserve.recordDefinitiveRejection(rejection), { rejected: false, numberReturned: false });
        assert.equal((await owner.fiscalSequence.findFirstOrThrow({ where: { tenant_id } })).next_number, 9);

      });
    });
  } finally {
    await kit.close();
  }
});

test("04b PostgreSQL: cancelamento CT-e por HTTP com sessão e autorização persistidas", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  const kit = await openPrismaKit(url, "cte_cancel_http");
  const owner: PrismaClient = kit.owner;
  const runtime = kit.role.client;
  const globalPrisma = globalThis as { prisma?: PrismaClient };
  const previousPrisma = globalPrisma.prisma;
  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  globalPrisma.prisma = runtime;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  let server: Server | undefined;
  try {
    const [
      { attachAuthenticatedActor }, { signAccessToken }, { createFiscalRouter },
      { FiscalDocumentService, FiscalPersonalYardScope, AllowMemoryFiscalYardAuthorizer }, { PrismaFiscalDocumentRepository },
      { RlsUserAccessScopeRepository }, { JobQueue }, { prisma },
    ] = await Promise.all([
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/fiscal/fiscal.routes.js"),
      import("../src/modules/fiscal/fiscal-document.service.js"),
      import("../src/modules/fiscal/fiscal-document-prisma.repository.js"),
      import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
      import("../src/infra/jobs/job.queue.js"),
      import("../src/database/prisma.js"),
    ]);
    assert.equal(prisma, runtime, "a sessão, o RBAC e a auditoria usam o mesmo cliente do teste");
    t.mock.method(JobQueue.prototype, "enqueue", async () => ({ id: randomUUID() }));

    let calls = 0;
    const cte = new CteCancellationService(new PrismaCteCancelRepository(runtime), Object.assign(new ClosedCTeIssuer(), {
      async cancel() { calls += 1; return { kind: "accepted" } as const; },
    }));
    const service = new FiscalDocumentService(
      new PrismaFiscalDocumentRepository(runtime), {} as never, {} as never, new AllowMemoryFiscalYardAuthorizer(),
      undefined, undefined, new FiscalPersonalYardScope(new RlsUserAccessScopeRepository(runtime)), undefined, cte,
    );
    const app = express();
    app.use(express.json());
    app.use("/api/v1", attachAuthenticatedActor(), createFiscalRouter(undefined, async () => service));
    server = app.listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);
    const post = async (token: string, documentId: string) => {
      const response = await fetch(`${baseUrl}/api/v1/fiscal/documents/${documentId}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ client_action_id: randomUUID(), reason: "Documento emitido em duplicidade" }),
      });
      return {
        status: response.status,
        body: await response.json() as { data?: { id: string; status: string }; error?: { reason: string } },
      };
    };
    async function session(
      fixture: Awaited<ReturnType<typeof seedFixture>>,
      roleKey: string,
      delegatedPermissions: readonly string[],
      registerPlatformFixture?: (userId: string, roleId: string, created: boolean) => void,
    ) {
      const { tenant_id, document } = fixture;
      const user = await owner.user.create({
        data: { tenant_id, name: "Operador HTTP", email: `${randomUUID()}@test.invalid`, status: "active" },
      });
      const role = await ensureSharedGlobalRole(owner, { key: roleKey, scope: roleKey === "platform_admin" ? "system" : "tenant" });
      registerPlatformFixture?.(user.id, role.id, role.created);
      await owner.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: role.id } });
      await owner.userAccessScope.create({
        data: { tenant_id, user_id: user.id, scope_type: "YARD", yard_id: document.yard_id, created_by: user.id, updated_by: user.id },
      });
      const expires_at = new Date(Date.now() + 3_600_000);
      for (const key of delegatedPermissions) {
        const permission = await ensurePermission(owner, key);
        await owner.userPermissionGrant.create({
          data: { tenant_id, user_id: user.id, permission_id: permission.id, effect: "allow",
            reason: "Prova fiscal sintética", expires_at, created_by: user.id, updated_by: user.id },
        });
      }
      const stored = await owner.authSession.create({
        data: { tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at },
      });
      return signAccessToken({ tenant_id, user_id: user.id, email: user.email, roles: [roleKey], session_id: stored.id });
    }
    const successfulAudits = (ids: string[]) => owner.auditLog.count({
      where: { entity_id: { in: ids }, action: "fiscal.cte.cancelled" },
    });
    const intents = (ids: string[]) => owner.fiscalCteCancelAction.count({ where: { document_id: { in: ids } } });

    await t.test("T04B-07 cancelar CT-e exige a permissão delegada", async () => {
      const fixture = await seedFixture(owner);
      const documentId = fixture.document.id;
      const before = calls;
      for (const [role, grants] of [
        ["manager", []],
        ["manager", ["fiscal_documents:read", "fiscal_documents:refresh"]],
        ["tenant_admin", []],
        ["super_admin", []],
      ] as const) {
        const denied = await post(await session(fixture, role, grants), documentId);
        assert.equal(denied.status, 403, JSON.stringify(denied.body));
        assert.equal(denied.body.error?.reason, "permission_required");
      }
      await withPlatformAdminFixtureLock(owner, async () => {
        let platformFixture: { userId: string; roleId: string; created: boolean } | undefined;
        try {
          const token = await session(fixture, "platform_admin", [], (userId, roleId, created) => {
            platformFixture = { userId, roleId, created };
          });
          const denied = await post(token, documentId);
          assert.equal(denied.status, 403, JSON.stringify(denied.body));
          assert.equal(denied.body.error?.reason, "permission_required");
        } finally {
          if (platformFixture) {
            const { userId, roleId, created } = platformFixture;
            await owner.userRoleAssignment.deleteMany({ where: {
              tenant_id: fixture.tenant_id, user_id: userId, role_id: roleId,
            } });
            if (created) await dropDisposableGlobalRoles(owner, [roleId]);
          }
        }
      });
      assert.equal(calls, before);
      assert.equal(await intents([documentId]), 0);
      const allowed = await post(await session(fixture, "manager", ["fiscal_documents:cancel"]), documentId);
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      assert.deepEqual(allowed.body.data, { id: documentId, status: "CANCELLED" });
      assert.equal(calls, before + 1);
    });

    await t.test("T04B-08 cancela no próprio pátio e mantém 404 uniforme fora do escopo", async () => {
      const own = await seedFixture(owner);
      const otherYard = await seedFixture(owner, own.tenant_id);
      const otherTenant = await seedFixture(owner);
      const token = await session(own, "manager", ["fiscal_documents:cancel"]);
      const before = calls;
      const positive = await post(token, own.document.id);
      assert.equal(positive.status, 200, JSON.stringify(positive.body));
      assert.deepEqual(positive.body.data, { id: own.document.id, status: "CANCELLED" });
      assert.equal(calls, before + 1);
      assert.equal(await intents([own.document.id]), 1);
      assert.equal(await successfulAudits([own.document.id]), 1);

      const foreignIds = [otherYard.document.id, otherTenant.document.id];
      const missing = await post(token, randomUUID());
      assert.equal(missing.status, 404);
      for (const id of foreignIds) assert.deepEqual(await post(token, id), missing);
      assert.equal(calls, before + 1);
      assert.equal(await intents(foreignIds), 0);
      assert.equal(await successfulAudits(foreignIds), 0);
    });
  } finally {
    if (server) await closeServer(server);
    env.CORE_SAAS_PERSISTENCE = previousPersistence;
    globalPrisma.prisma = previousPrisma;
    await kit.close();
  }
});
