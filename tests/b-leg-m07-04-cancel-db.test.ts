import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("b-leg-m07-04-cancel-db exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { PrismaFiscalDocumentRepository } = await import("../src/modules/fiscal/fiscal-document-prisma.repository.js");
  const { PrismaFiscalDocumentActionRepository } = await import("../src/modules/fiscal/fiscal-document-action-prisma.repository.js");
  const { FiscalDocumentService } = await import("../src/modules/fiscal/fiscal-document.service.js");
  const { ClosedNfseIssuer } = await import("../src/modules/fiscal/nfse-issuer.port.js");
  const { FiscalDocumentController } = await import("../src/modules/fiscal/fiscal-document.controller.js");
  const { handleAsyncRoute } = await import("../src/modules/core-saas/routes/http.js");
  const { default: express } = await import("express");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  test("T-03 cancel -db: intento visível antes da porta e 503 não grava efeito", async (t) => {
    const admin = createPrismaClient(connectionString);
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Fiscal cancel DB", slug: `fiscal-cancel-${suffix}` } });
    let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
    try {
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
      const ids = await withTenantRls(admin, tenant.id, async (tx) => {
        const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
          VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
        const [user] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO users (tenant_id, name, email, status)
          VALUES (${tenant.id}::uuid, 'Emissor', ${`cancel-${suffix}@example.invalid`}, 'active') RETURNING id`;
        const [otherUser] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO users (tenant_id, name, email, status)
          VALUES (${tenant.id}::uuid, 'Outro emissor', ${`cancel-other-${suffix}@example.invalid`}, 'active') RETURNING id`;
        const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO yards (tenant_id, branch_id, name, address, city_ibge_code)
          VALUES (${tenant.id}::uuid, ${branchId}::uuid, 'Patio', 'Rua X, 1', '3550308') RETURNING id`;
        const [process] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified,
            unidentified_reason, status, entered_at, yard_id, removal_document_number, custody_seq_head)
          VALUES (${tenant.id}::uuid, ${profile!.id}::uuid, 'Autoridade', true, 'Placa adulterada',
            'RELEASED', now(), ${yard!.id}::uuid, 'RM-TEST', 0) RETURNING id`;
        const [classification] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld,
            is_cte, status, approved_by, approved_at, created_by, updated_by)
          VALUES (${tenant.id}::uuid, '06.04', 'Serviço', false, false, 'ACTIVE',
            ${user!.id}::uuid, now(), ${user!.id}::uuid, ${user!.id}::uuid) RETURNING id`;
        const [tax] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code,
            rate_percent, regime, status, approved_by, approved_at, created_by)
          VALUES (${tenant.id}::uuid, ${yard!.id}::uuid, 'YARD', 'MUNICIPAL', 'ISS',
            5, '1', 'ACTIVE', ${user!.id}::uuid, now(), ${user!.id}::uuid) RETURNING id`;
        const [setting] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document,
            issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by)
          VALUES (${tenant.id}::uuid, 'TENANT', '12345678000190', '3550308',
            'secret://fiscal/test', 'ACTIVE', ${user!.id}::uuid, now(), ${user!.id}::uuid) RETURNING id`;
        const documentIds: string[] = [];
        for (let index = 0; index < 10; index++) {
          const targetProcessId = index === 0 ? process!.id : (await tx.$queryRaw<Array<{ id: string }>>`
            INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified,
              unidentified_reason, status, entered_at, yard_id, removal_document_number, custody_seq_head)
            VALUES (${tenant.id}::uuid, ${profile!.id}::uuid, 'Autoridade', true, 'Placa adulterada',
              'RELEASED', now(), ${yard!.id}::uuid, ${`RM-TEST-${index}`}, 0) RETURNING id`)[0]!.id;
          const [charge] = await tx.$queryRaw<Array<{ id: string }>>`
            INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity,
              unit_amount, total_amount, currency, settled_at)
            VALUES (${tenant.id}::uuid, ${targetProcessId}::uuid, 'REMOVAL', 'Encargo', 1, 150, 150, 'BRL', now()) RETURNING id`;
          const documentId = randomUUID();
          const fiscalStatus = index === 5 ? "REJECTED" : "CONFIRMED";
          await tx.$executeRaw`
            INSERT INTO fiscal_documents (id, tenant_id, process_id, charge_id, yard_id, document_type,
              status, number, confirmed_at, total_amount, currency, recipient_role, recipient_snapshot,
              classification_id, tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id,
              payload_digest, dispatch_state, external_id, created_by, updated_by, provider_code, access_key)
            VALUES (${documentId}::uuid, ${tenant.id}::uuid, ${targetProcessId}::uuid, ${charge!.id}::uuid,
              ${yard!.id}::uuid, 'NFSE', ${fiscalStatus}, ${`NF-${index}`}, now(), 150, 'BRL', 'OWNER', '{}'::jsonb,
              ${classification!.id}::uuid, ${tax!.id}::uuid, ${setting!.id}::uuid, '{}'::jsonb,
              ${user!.id}::uuid, ${`cancel-${suffix}-${index}`}, repeat('a',64), 'DONE', ${`ext-${index}`},
              ${user!.id}::uuid, ${user!.id}::uuid, ${index === 9 ? "NATIONAL" : null},
              ${index === 9 ? "1".repeat(50) : null})`;
          documentIds.push(documentId);
        }
        return { userId: user!.id, otherUserId: otherUser!.id, settingId: setting!.id, documentIds };
      });

      role = await createEphemeralRole(admin, connectionString);
      const flags = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
      assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
      const repository = new PrismaFiscalDocumentRepository(role.client);
      const actions = new PrismaFiscalDocumentActionRepository(role.client);
      const actor = { tenantId: tenant.id, userId: ids.userId, roles: ["manager"], permissions: [] };
      let calls = 0;
      const acceptedService = new FiscalDocumentService(repository,
        { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({ issuerSettingId: settingId,
          document: "12345678000190", municipalityCode: "3550308", credentialSecretRef: "secret://fiscal/test" }) } as never,
        {} as never, { assertAccess: async () => {} },
        { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
          cancel: async (request: { reason: string; issuer: { issuerSettingId: string } }) => {
            calls++;
            assert.equal(request.reason, "Motivo DB");
            assert.equal(request.issuer.issuerSettingId, ids.settingId);
            const during = await withTenantRls(admin, tenant.id, async (tx) => ({
              document: await tx.fiscalDocument.findFirst({ where: { tenant_id: tenant.id, id: ids.documentIds[0]! } }),
              actions: await tx.fiscalDocumentAction.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[0]! } }),
            }));
            assert.equal(during.document?.status, "CONFIRMED");
            assert.equal(during.document?.cancel_dispatch_state, "SENT");
            assert.equal(during.document?.cancel_reason, "Motivo DB");
            assert.ok(during.document?.cancel_requested_at);
            assert.equal(during.actions, 1);
            return { kind: "accepted" };
          } } as never, actions);
      const result = await acceptedService.cancel(actor, ids.documentIds[0]!, { client_action_id: randomUUID(), reason: "Motivo DB" });
      assert.equal(result.document.status, "CANCELLING");
      assert.equal(calls, 1);
      const acceptedCounts = await withTenantRls(role.client, tenant.id, async (tx) => ({
        actions: await tx.fiscalDocumentAction.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[0]! } }),
        events: await tx.fiscalDocumentEvent.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[0]! } }),
      }));
      assert.deepEqual(acceptedCounts, { actions: 1, events: 1 });

      const closedService = new FiscalDocumentService(repository,
        { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({ issuerSettingId: settingId,
          document: "12345678000190", municipalityCode: "3550308", credentialSecretRef: "secret://fiscal/test" }) } as never,
        {} as never, { assertAccess: async () => {} }, new ClosedNfseIssuer(), actions);
      const before = await withTenantRls(role.client, tenant.id, (tx) => tx.fiscalDocument.findFirst({
        where: { tenant_id: tenant.id, id: ids.documentIds[1]! },
      }));
      const privateApp = express();
      privateApp.use(express.json());
      privateApp.use((request, _response, next) => {
        request.tenantContext = { ...actor, explicitPermissions: false } as never;
        next();
      });
      const privateController = new FiscalDocumentController(async () => closedService);
      privateApp.post("/fiscal/documents/:documentId/cancel", handleAsyncRoute(async (request, response) => {
        const result = await privateController.cancel(request);
        response.status(result.status).json({ data: result.data });
      }));
      const privateServer: Server = privateApp.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => privateServer.once("listening", resolve));
      try {
        const privateUrl = `http://127.0.0.1:${(privateServer.address() as AddressInfo).port}`;
        const closedResponse = await fetch(`${privateUrl}/fiscal/documents/${ids.documentIds[1]!}/cancel`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ client_action_id: randomUUID(), reason: "Motivo DB" }),
          signal: AbortSignal.timeout(15_000),
        });
        assert.equal(closedResponse.status, 503);
        assert.equal((await closedResponse.json() as { error: { reason: string } }).error.reason, "nfse_dispatch_closed");
      } finally {
        await new Promise<void>((resolve, reject) => privateServer.close((error) => error ? reject(error) : resolve()));
      }
      const after = await withTenantRls(role.client, tenant.id, async (tx) => ({
        document: await tx.fiscalDocument.findFirst({ where: { tenant_id: tenant.id, id: ids.documentIds[1]! } }),
        actions: await tx.fiscalDocumentAction.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[1]! } }),
        events: await tx.fiscalDocumentEvent.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[1]! } }),
      }));
      assert.deepEqual(after.document, before);
      assert.equal(after.actions, 0);
      assert.equal(after.events, 0);

      await t.test("T-07 mesma chave por atores distintos e digest de replay no banco", async () => {
        let actionCalls = 0;
        const independentService = new FiscalDocumentService(repository,
          { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({ issuerSettingId: settingId,
            document: "12345678000190", municipalityCode: "3550308", credentialSecretRef: "secret://fiscal/test" }) } as never,
          {} as never, { assertAccess: async () => {} },
          { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
            cancel: async () => { actionCalls++; return { kind: "accepted" }; } } as never, actions);
        const clientActionId = randomUUID();
        const payload = { client_action_id: clientActionId, reason: "Motivo DB" };
        const first = await independentService.cancel(actor, ids.documentIds[6]!, payload);
        assert.equal(first.document.status, "CANCELLING");
        const replay = await independentService.cancel(actor, ids.documentIds[6]!, payload);
        assert.equal(replay.replayed, true);
        await assert.rejects(independentService.cancel(actor, ids.documentIds[6]!, {
          ...payload, reason: "Outro motivo",
        }), (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error &&
          error.statusCode === 409 && "reason" in error && error.reason === "idempotency_conflict");
        const other = await independentService.cancel({ ...actor, userId: ids.otherUserId }, ids.documentIds[7]!, payload);
        assert.equal(other.document.status, "CANCELLING");
        assert.equal(actionCalls, 2);
        const rows = await withTenantRls(role!.client, tenant.id, async (tx) => ({
          actions: await tx.fiscalDocumentAction.findMany({ where: { tenant_id: tenant.id,
            document_id: { in: [ids.documentIds[6]!, ids.documentIds[7]!] } } }),
          events: await tx.fiscalDocumentEvent.findMany({ where: { tenant_id: tenant.id,
            document_id: { in: [ids.documentIds[6]!, ids.documentIds[7]!] } } }),
        }));
        assert.equal(rows.actions.length, 2);
        assert.equal(rows.events.length, 2);
        assert.deepEqual(new Set(rows.actions.map((row) => row.actor_id)), new Set([ids.userId, ids.otherUserId]));
      });

      await t.test("T-23 cancelamentos distintos disputam a mesma nota", async () => {
      let entered!: () => void;
      let release!: () => void;
      const atPort = new Promise<void>((resolve) => { entered = resolve; });
      const allowPort = new Promise<void>((resolve) => { release = resolve; });
      let raceCalls = 0;
      const racingService = new FiscalDocumentService(repository,
        { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({ issuerSettingId: settingId,
          document: "12345678000190", municipalityCode: "3550308", credentialSecretRef: "secret://fiscal/test" }) } as never,
        {} as never, { assertAccess: async () => {} },
        { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
          cancel: async () => {
            raceCalls++;
            if (raceCalls > 1) return { kind: "accepted" };
            entered(); await allowPort; return { kind: "accepted" };
          } } as never, actions);
      const winner = racingService.cancel(actor, ids.documentIds[2]!, { client_action_id: randomUUID(), reason: "Vencedor" });
      await atPort;
      try {
        await assert.rejects(racingService.cancel({ ...actor, userId: ids.otherUserId }, ids.documentIds[2]!, {
          client_action_id: randomUUID(), reason: "Perdedor",
        }), (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error &&
          error.statusCode === 409 && "reason" in error && error.reason === "cancel_in_progress");
      } finally {
        release();
      }
      assert.equal((await winner).document.status, "CANCELLING");
      assert.equal(raceCalls, 1);
      const raceRows = await withTenantRls(role.client, tenant.id, async (tx) => ({
        actions: await tx.fiscalDocumentAction.findMany({ where: { tenant_id: tenant.id, document_id: ids.documentIds[2]! } }),
        events: await tx.fiscalDocumentEvent.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[2]! } }),
        document: await tx.fiscalDocument.findFirst({ where: { tenant_id: tenant.id, id: ids.documentIds[2]! } }),
      }));
      assert.equal(raceRows.actions.length, 1);
      assert.equal(raceRows.events, 1);
      assert.equal(raceRows.document?.cancel_reason, "Vencedor");
      const replay = await actions.completeAction({ tenantId: tenant.id, actionId: raceRows.actions[0]!.id,
        generation: raceRows.actions[0]!.generation - 1, outcome: "rejected", now: new Date() });
      assert.equal(replay?.status, "CANCELLING");
      assert.equal(await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocumentEvent.count({
        where: { tenant_id: tenant.id, document_id: ids.documentIds[2]! },
      })), 1);
      });

      await t.test("T-23 posse vencida não conclui ação da geração nova", async () => {
        const intent = await actions.reserveAction({ tenantId: tenant.id, actorId: ids.userId,
          documentId: ids.documentIds[1]!, clientActionId: randomUUID(), action: "cancel",
          reason: "Motivo de posse", now: new Date(), leaseMs: 30_000 });
        const nextGeneration = intent.action.generation + 1;
        await withTenantRls(role!.client, tenant.id, async (tx) => {
          await tx.fiscalDocument.updateMany({ where: { tenant_id: tenant.id, id: ids.documentIds[1]! },
            data: { cancel_generation: nextGeneration } });
          await tx.fiscalDocumentAction.update({ where: { id: intent.action.id }, data: { generation: nextGeneration } });
        });
        const stale = await actions.completeAction({ tenantId: tenant.id, actionId: intent.action.id,
          generation: intent.action.generation, outcome: "accepted", now: new Date() });
        assert.equal(stale, undefined);
        const beforeValid = await withTenantRls(role!.client, tenant.id, async (tx) => ({
          document: await tx.fiscalDocument.findFirst({ where: { tenant_id: tenant.id, id: ids.documentIds[1]! } }),
          events: await tx.fiscalDocumentEvent.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[1]! } }),
        }));
        assert.equal(beforeValid.document?.status, "CONFIRMED");
        assert.equal(beforeValid.document?.cancel_dispatch_state, "SENT");
        assert.equal(beforeValid.events, 0);
        const valid = await actions.completeAction({ tenantId: tenant.id, actionId: intent.action.id,
          generation: nextGeneration, outcome: "accepted", now: new Date() });
        assert.equal(valid?.status, "CANCELLING");
      });

      await t.test("T-24 queda após aceite resolve pela mesma chave e conserva motivo", async () => {
        let stableKey = "";
        let lookupCalls = 0;
        let resendCalls = 0;
        const issuer = {
          cancelIdempotent: true,
          issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
          cancel: async (request: { stableKey: string; reason: string }) => {
            resendCalls++;
            stableKey = request.stableKey;
            assert.equal(request.reason, "Motivo durável");
            return { kind: "accepted" };
          },
          lookupCancel: async (context: { issuerSettingId: string }, key: string) => {
            lookupCalls++;
            assert.equal(context.issuerSettingId, ids.settingId);
            assert.equal(key, stableKey);
            return { found: true, outcome: "accepted" };
          },
        } as never;
        const fiscal = { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({
          issuerSettingId: settingId, document: "12345678000190", municipalityCode: "3550308",
          credentialSecretRef: "secret://fiscal/test",
        }) } as never;
        const crashingActions = {
          reserveAction: actions.reserveAction.bind(actions),
          completeAction: async () => { throw new Error("simulated_crash_after_external_acceptance"); },
          undoClosedIntent: actions.undoClosedIntent.bind(actions),
          claimNextStalledCancel: actions.claimNextStalledCancel.bind(actions),
        } as never;
        const crashingService = new FiscalDocumentService(repository, fiscal, {} as never,
          { assertAccess: async () => {} }, issuer, crashingActions);
        await assert.rejects(crashingService.cancel(actor, ids.documentIds[3]!, {
          client_action_id: randomUUID(), reason: "Motivo durável",
        }), /simulated_crash_after_external_acceptance/);
        const stranded = await withTenantRls(admin, tenant.id, async (tx) => ({
          document: await tx.fiscalDocument.findFirst({ where: { tenant_id: tenant.id, id: ids.documentIds[3]! } }),
          actions: await tx.fiscalDocumentAction.findMany({ where: { tenant_id: tenant.id, document_id: ids.documentIds[3]! } }),
          events: await tx.fiscalDocumentEvent.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[3]! } }),
        }));
        assert.equal(stranded.document?.status, "CONFIRMED");
        assert.equal(stranded.document?.cancel_dispatch_state, "SENT");
        assert.equal(stranded.document?.cancel_reason, "Motivo durável");
        assert.equal(stranded.actions.length, 1);
        assert.equal(stranded.events, 0);
        const restarted = new FiscalDocumentService(repository, fiscal, {} as never,
          { assertAccess: async () => {} }, issuer, actions);
        const result = await restarted.resolveStalledCancel(tenant.id, {
          now: new Date(stranded.document!.cancel_lease_until!.getTime() + 1),
        });
        assert.equal(result.outcome, "resolved");
        assert.equal(result.documentId, ids.documentIds[3]);
        assert.equal(lookupCalls, 1);
        assert.equal(resendCalls, 1, "lookup encontrado impede novo cancel");
        const resolved = await withTenantRls(role!.client, tenant.id, async (tx) => ({
          document: await tx.fiscalDocument.findFirst({ where: { tenant_id: tenant.id, id: ids.documentIds[3]! } }),
          actions: await tx.fiscalDocumentAction.findMany({ where: { tenant_id: tenant.id, document_id: ids.documentIds[3]! } }),
          events: await tx.fiscalDocumentEvent.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[3]! } }),
        }));
        assert.equal(resolved.document?.status, "CANCELLING");
        assert.equal(resolved.document?.cancel_reason, "Motivo durável");
        assert.equal(resolved.actions.length, 1);
        assert.equal(resolved.actions[0]?.state, "COMPLETED");
        assert.equal(resolved.events, 1);
      });

      await t.test("T-24 lookup ausente reenvia somente com adaptador idempotente", async () => {
        let calls = 0;
        let originalKey = "";
        const issuer = {
          cancelIdempotent: true,
          issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
          cancel: async (request: { stableKey: string; reason: string }) => {
            calls++;
            assert.equal(request.reason, "Motivo estável");
            if (calls === 1) { originalKey = request.stableKey; return { kind: "unknown" }; }
            assert.equal(request.stableKey, originalKey);
            return { kind: "accepted" };
          },
          lookupCancel: async (_context: unknown, key: string) => {
            assert.equal(key, originalKey);
            return { found: false };
          },
        } as never;
        const service = new FiscalDocumentService(repository,
          { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({ issuerSettingId: settingId,
            document: "12345678000190", municipalityCode: "3550308", credentialSecretRef: "secret://fiscal/test" }) } as never,
          {} as never, { assertAccess: async () => {} }, issuer, actions);
        const first = await service.cancel(actor, ids.documentIds[4]!, { client_action_id: randomUUID(), reason: "Motivo estável" });
        assert.equal(first.document.status, "CONFIRMED");
        assert.equal(first.document.cancelDispatchState, "UNKNOWN");
        assert.equal(calls, 1);
        const due = first.document.cancelLeaseUntil!;
        const resolved = await service.resolveStalledCancel(tenant.id, { now: new Date(due.getTime() + 1) });
        assert.equal(resolved.outcome, "resolved");
        assert.equal(calls, 2);
        const stored = await repository.findById(tenant.id, ids.documentIds[4]!);
        assert.equal(stored?.status, "CANCELLING");
        assert.equal(stored.cancelReason, "Motivo estável");
      });

      await t.test("T-NAC-05 [CA-05] PostgreSQL filtra NATIONAL antes do lease e conserva a geração", async () => {
        const requestedAt = new Date("2026-12-28T12:00:00Z");
        const now = new Date(requestedAt.getTime() + 60_000);
        const reserve = (documentId: string, leaseMs: number) => actions.reserveAction({
          tenantId: tenant.id, actorId: ids.userId, documentId, clientActionId: randomUUID(),
          action: "cancel", reason: "Motivo da conciliação", now: requestedAt, leaseMs,
        });
        const legacy = await reserve(ids.documentIds[8]!, 15_000);
        const national = await reserve(ids.documentIds[9]!, 30_000);

        const claimed = await actions.claimNextStalledCancel(tenant.id, now, 30_000, "NATIONAL");
        assert.ok(claimed);
        assert.equal(claimed.document.id, national.document.id);
        assert.equal(claimed.action.id, national.action.id);
        assert.equal(claimed.action.generation, national.action.generation + 1);
        assert.equal(claimed.document.cancelGeneration, claimed.action.generation);
        assert.equal(claimed.document.cancelDispatchState, "SENT");
        assert.equal(claimed.document.status, "CANCELLING");
        assert.deepEqual(claimed.document.cancelLeaseUntil, new Date(now.getTime() + 30_000));
        assert.deepEqual(await repository.findById(tenant.id, legacy.document.id), legacy.document);
        const untouched = await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocumentAction.findFirst({
          where: { tenant_id: tenant.id, id: legacy.action.id },
        }));
        assert.equal(untouched?.generation, legacy.action.generation);
        assert.equal(untouched?.state, "PENDING");

        const completed = await actions.completeAction({
          tenantId: tenant.id, actionId: claimed.action.id, generation: claimed.action.generation,
          outcome: "accepted", providerEventId: "EVT" + "1".repeat(50) + "101101001", now,
        });
        assert.equal(completed?.id, national.document.id);
        assert.equal(completed.status, "CANCELLED");
        assert.equal(completed.cancelDispatchState, "DONE");
        assert.equal(completed.cancelLeaseUntil, null);
        const updated = await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocumentAction.findFirst({
          where: { tenant_id: tenant.id, id: national.action.id },
        }));
        assert.equal(updated?.state, "COMPLETED");
        assert.equal(updated?.generation, claimed.action.generation);

        const general = await actions.claimNextStalledCancel(tenant.id, now, 30_000);
        assert.equal(general?.document.id, legacy.document.id);
        assert.equal(general?.action.generation, legacy.action.generation + 1);
      });

      await t.test("T-05 archive -db: documento e evento na mesma transação, replay sem duplicar", async () => {
        const service = new FiscalDocumentService(repository, {} as never, {} as never,
          { assertAccess: async () => {} }, new ClosedNfseIssuer(), actions);
        const key = randomUUID();
        const first = await service.archiveRejected(actor, ids.documentIds[5]!, { client_action_id: key });
        assert.equal(first.document.status, "REJECTED");
        assert.ok(first.document.archivedAt);
        assert.equal(first.replayed, false);
        const second = await service.archiveRejected(actor, ids.documentIds[5]!, { client_action_id: key });
        assert.equal(second.replayed, true);
        assert.equal(second.document.archivedAt?.getTime(), first.document.archivedAt.getTime());
        const rows = await withTenantRls(role!.client, tenant.id, async (tx) => ({
          document: await tx.fiscalDocument.findFirst({ where: { tenant_id: tenant.id, id: ids.documentIds[5]! } }),
          actions: await tx.fiscalDocumentAction.findMany({ where: { tenant_id: tenant.id, document_id: ids.documentIds[5]! } }),
          events: await tx.fiscalDocumentEvent.findMany({ where: { tenant_id: tenant.id, document_id: ids.documentIds[5]! } }),
        }));
        assert.equal(rows.document?.archived_at?.getTime(), first.document.archivedAt.getTime());
        assert.equal(rows.actions.length, 1);
        assert.equal(rows.actions[0]?.state, "COMPLETED");
        assert.equal(rows.events.length, 1);
        assert.equal(rows.events[0]?.action, "archive");
        assert.equal(rows.events[0]?.from_status, "REJECTED");
        assert.equal(rows.events[0]?.to_status, "REJECTED");
        assert.equal(rows.events[0]?.actor_id, actor.userId);
        assert.equal(rows.events[0]?.reason_code, null);
        assert.equal(rows.events[0]?.provider_reference, null);
        await assert.rejects(service.archiveRejected(actor, ids.documentIds[5]!, { client_action_id: randomUUID() }),
          (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error &&
            error.statusCode === 422 && "reason" in error && error.reason === "archive_invalid_state");
      });

      await t.test("T-26 eventos fiscais são imutáveis no banco", async () => {
        const catalog = await role!.client.$queryRaw<Array<{ triggerdef: string; functiondef: string }>>`
          SELECT pg_get_triggerdef(t.oid) AS triggerdef, pg_get_functiondef(p.oid) AS functiondef
            FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
           WHERE t.tgname = 'fiscal_document_events_block_mutation'
             AND t.tgrelid = 'fiscal_document_events'::regclass`;
        const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
        assert.equal(catalog.length, 1);
        assert.equal(normalize(catalog[0]!.triggerdef),
          "CREATE TRIGGER fiscal_document_events_block_mutation BEFORE DELETE OR UPDATE ON public.fiscal_document_events FOR EACH ROW EXECUTE FUNCTION fiscal_document_events_block_mutation()");
        assert.equal(normalize(catalog[0]!.functiondef),
          "CREATE OR REPLACE FUNCTION public.fiscal_document_events_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $function$ BEGIN RAISE EXCEPTION 'Fiscal document events are immutable' USING ERRCODE = '23001'; END; $function$");
        const before = await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocumentEvent.findFirst({
          where: { tenant_id: tenant.id, document_id: ids.documentIds[5]! },
        }));
        assert.ok(before);
        const immutableError = (error: unknown) => {
          if (typeof error !== "object" || error === null) return false;
          const detail = error as { code?: unknown; message?: unknown };
          return detail.code === "P2010" && typeof detail.message === "string" &&
            detail.message.includes("Code: `23001`. Message: `Fiscal document events are immutable`");
        };
        await assert.rejects(withTenantRls(role!.client, tenant.id, (tx) => tx.$executeRaw`
          UPDATE fiscal_document_events SET action = 'changed'
           WHERE tenant_id = ${tenant.id}::uuid AND id = ${before.id}::uuid`), immutableError);
        await assert.rejects(withTenantRls(role!.client, tenant.id, (tx) => tx.$executeRaw`
          DELETE FROM fiscal_document_events
           WHERE tenant_id = ${tenant.id}::uuid AND id = ${before.id}::uuid`), immutableError);
        const after = await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocumentEvent.findFirst({
          where: { tenant_id: tenant.id, id: before.id },
        }));
        assert.deepEqual(after, before);
        await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocumentEvent.create({ data: {
          tenant_id: tenant.id, document_id: ids.documentIds[5]!, action: "probe",
          from_status: "REJECTED", to_status: "REJECTED", actor_id: ids.userId,
        } }));
        assert.equal(await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocumentEvent.count({
          where: { tenant_id: tenant.id, document_id: ids.documentIds[5]! },
        })), 2);
      });
    } finally {
      await role?.drop();
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const table of ["fiscal_document_events", "fiscal_document_actions", "fiscal_documents",
          "process_charges", "impound_processes", "fiscal_service_classifications", "fiscal_tax_rules",
          "tenant_fiscal_settings", "yards", "branches", "jurisdiction_profiles", "users"]) {
          await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenant.id);
        }
        await tx.branch.deleteMany({ where: { tenant_id: tenant.id } });
        await tx.tenant.delete({ where: { id: tenant.id } });
      });
      await admin.$disconnect();
    }
  });
}
