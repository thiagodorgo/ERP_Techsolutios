import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { NfseStatusResult } from "../src/modules/fiscal/nfse-issuer.port.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("b-leg-m07-04-fsm-db exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { PrismaFiscalDocumentRepository } = await import("../src/modules/fiscal/fiscal-document-prisma.repository.js");
  const { FiscalDocumentService } = await import("../src/modules/fiscal/fiscal-document.service.js");
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  test("T-21 despacho atrasado não altera situação confirmada nem cancelamento", async (t) => {
    const admin = createPrismaClient(connectionString);
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Fiscal FSM DB", slug: `fiscal-fsm-${suffix}` } });
    let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
    try {
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
      const ids = await withTenantRls(admin, tenant.id, async (tx) => {
        const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
          VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
        const [user] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO users (tenant_id, name, email, status)
          VALUES (${tenant.id}::uuid, 'Emissor', ${`fsm-${suffix}@example.invalid`}, 'active') RETURNING id`;
        const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO yards (tenant_id, branch_id, name, address, city_ibge_code)
          VALUES (${tenant.id}::uuid, ${branchId}::uuid, 'Patio', 'Rua X, 1', '3550308') RETURNING id`;
        const [process] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified,
            unidentified_reason, status, entered_at, yard_id, removal_document_number, custody_seq_head)
          VALUES (${tenant.id}::uuid, ${profile!.id}::uuid, 'Autoridade', true, 'Placa adulterada',
            'RELEASED', now(), ${yard!.id}::uuid, 'RM-TEST', 0) RETURNING id`;
        const [charge] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity,
            unit_amount, total_amount, currency, settled_at)
          VALUES (${tenant.id}::uuid, ${process!.id}::uuid, 'REMOVAL', 'Encargo', 1, 150, 150, 'BRL', now()) RETURNING id`;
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
        const documentId = randomUUID();
        await tx.$executeRaw`
          INSERT INTO fiscal_documents (id, tenant_id, process_id, charge_id, yard_id, document_type,
            status, total_amount, currency, recipient_role, recipient_snapshot, classification_id,
            tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id,
            payload_digest, dispatch_state, created_by, updated_by)
          VALUES (${documentId}::uuid, ${tenant.id}::uuid, ${process!.id}::uuid, ${charge!.id}::uuid,
            ${yard!.id}::uuid, 'NFSE', 'DRAFT', 150, 'BRL', 'OWNER', '{}'::jsonb,
            ${classification!.id}::uuid, ${tax!.id}::uuid, ${setting!.id}::uuid, '{"municipalServiceCode":"060400"}'::jsonb,
            ${user!.id}::uuid, ${`fsm-${suffix}`}, repeat('a',64), 'PENDING', ${user!.id}::uuid, ${user!.id}::uuid)`;
        return { documentId, userId: user!.id };
      });

      role = await createEphemeralRole(admin, connectionString);
      const flags = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName,
      );
      assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
      const repository = new PrismaFiscalDocumentRepository(role.client);
      const at = new Date();
      const leased = await repository.leaseNextPending(tenant.id, at, 30_000);
      assert.equal(leased?.id, ids.documentId);
      assert.ok(leased?.dispatchGeneration);
      assert.equal(await repository.markSent(tenant.id, ids.documentId, at, 30_000, leased.dispatchGeneration), true);
      await t.test("T-22 despacho SENT bloqueia refresh e o job não consulta o emissor", async () => {
        let queries = 0;
        const service = new FiscalDocumentService(repository,
          { resolveDocumentIssuer: async () => { queries++; throw new Error("unexpected_issuer_lookup"); } } as never,
          {} as never, { assertAccess: async () => {} },
          { queryStatus: async () => { queries++; throw new Error("unexpected_status_query"); } } as never);
        const before = await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocument.findFirst({
          where: { tenant_id: tenant.id, id: ids.documentId },
        }));
        await assert.rejects(service.refresh({ tenantId: tenant.id, userId: ids.userId,
          roles: ["manager"], permissions: [] }, ids.documentId),
        (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error &&
          error.statusCode === 409 && "reason" in error && error.reason === "dispatch_in_flight");
        assert.equal(await repository.claimNextDueRefresh(tenant.id, at, 30_000), undefined);
        assert.equal(queries, 0);
        assert.deepEqual(await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocument.findFirst({
          where: { tenant_id: tenant.id, id: ids.documentId },
        })), before);
      });
      const unknown = await repository.markUnknown(tenant.id, ids.documentId, at, leased.dispatchGeneration);
      assert.equal(unknown?.status, "UNKNOWN");

      const claimed = await repository.claimRefresh(tenant.id, ids.documentId, new Date(at.getTime() + 1), 30_000);
      assert.equal(claimed?.status, "UNKNOWN");
      const confirmed = await repository.finishRefresh(tenant.id, ids.documentId, claimed!.refreshGeneration!, {
        ...claimed!, status: "CONFIRMED", number: "NF-TEST-1", confirmedAt: at,
      }, { action: "refresh", actorId: ids.userId, fromStatus: "UNKNOWN", toStatus: "CONFIRMED", occurredAt: at });
      assert.equal(confirmed?.status, "CONFIRMED");
      assert.equal(confirmed.number, "NF-TEST-1");

      for (const stale of [
        () => repository.markProcessing(tenant.id, ids.documentId, "provider-old", at, leased.dispatchGeneration),
        () => repository.markRejected(tenant.id, ids.documentId, "old_reject", at, leased.dispatchGeneration),
        () => repository.markUnknown(tenant.id, ids.documentId, at, leased.dispatchGeneration),
      ]) {
        assert.equal(await stale(), undefined, "resultado do despacho sem posse não deve atualizar linha");
      }
      const after = await repository.findById(tenant.id, ids.documentId);
      assert.equal(after?.status, "CONFIRMED");
      assert.equal(after.number, "NF-TEST-1");
      assert.equal(after.externalId, null);
      await withTenantRls(admin, tenant.id, (tx) => tx.$executeRaw`
        UPDATE fiscal_documents SET status = 'CANCELLING', cancel_reason = 'Motivo persistido',
          cancel_requested_at = ${at}
        WHERE tenant_id = ${tenant.id}::uuid AND id = ${ids.documentId}::uuid`);
      for (const stale of [
        () => repository.markProcessing(tenant.id, ids.documentId, "provider-old", at, leased.dispatchGeneration),
        () => repository.markRejected(tenant.id, ids.documentId, "old_reject", at, leased.dispatchGeneration),
        () => repository.markUnknown(tenant.id, ids.documentId, at, leased.dispatchGeneration),
      ]) {
        assert.equal(await stale(), undefined, "resultado antigo não deve desfazer CANCELLING");
      }
      const cancelling = await repository.findById(tenant.id, ids.documentId);
      assert.equal(cancelling?.status, "CANCELLING");
      assert.equal(cancelling.cancelReason, "Motivo persistido");
      assert.equal(cancelling.number, "NF-TEST-1");
      const jobClaim = await repository.claimNextDueRefresh(tenant.id, new Date(at.getTime() + 2), 30_000);
      assert.equal(jobClaim?.id, ids.documentId);
      let providerStatus: NfseStatusResult = { kind: "confirmed", number: "NF-TEST-1" };
      const service = new FiscalDocumentService(
        repository,
        { resolveDocumentIssuer: async (_tenant: string, settingId: string) => ({
          issuerSettingId: settingId, document: "12345678000190", municipalityCode: "3550308", credentialSecretRef: "secret://fiscal/test",
        }) } as never,
        {} as never,
        { assertAccess: async () => {} },
        { issue: async () => ({ kind: "unknown" }), lookup: async () => ({ found: false }),
          queryStatus: async (context: { issuerSettingId: string }) => {
            assert.equal(context.issuerSettingId, jobClaim!.issuerSettingId);
            return providerStatus;
          } } as never,
      );
      await t.test("P-NFSE-CANCELLING-CONCLUIDO -db: confirmar a nota não conclui o cancelamento nem grava evento", async () => {
        const pending = await service.refreshClaimed(tenant.id, jobClaim!, null);
        assert.equal(pending.status, "CANCELLING");
        const stored = await repository.findById(tenant.id, ids.documentId);
        assert.equal(stored?.status, "CANCELLING");
        assert.equal(stored.cancelledAt, null);
        assert.equal(stored.cancelReason, "Motivo persistido");
        const events = await withTenantRls(role!.client, tenant.id, (tx) => tx.fiscalDocumentEvent.count({
          where: { tenant_id: tenant.id, document_id: ids.documentId },
        }));
        assert.equal(events, 1);
      });

      providerStatus = { kind: "cancelled" };
      const retryClaim = await repository.claimRefresh(tenant.id, ids.documentId, new Date(), 30_000);
      assert.ok(retryClaim);
      const cancelled = await service.refreshClaimed(tenant.id, retryClaim, null);
      assert.equal(cancelled.status, "CANCELLED");
      assert.ok(cancelled.cancelledAt);
      assert.equal(cancelled.cancelReason, "Motivo persistido");
      assert.equal(cancelled.number, "NF-TEST-1");
      const events = await withTenantRls(role.client, tenant.id, (tx) => tx.fiscalDocumentEvent.count({
        where: { tenant_id: tenant.id, document_id: ids.documentId },
      }));
      assert.equal(events, 2);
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
