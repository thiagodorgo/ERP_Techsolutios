import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
  const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");

  test("T-03 cancel -db: intento visível antes da porta e 503 não grava efeito", async () => {
    const admin = createPrismaClient(connectionString);
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Fiscal cancel DB", slug: `fiscal-cancel-${suffix}` } });
    let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
    try {
      const ids = await withTenantRls(admin, tenant.id, async (tx) => {
        const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
          VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
        const [user] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO users (tenant_id, name, email, status)
          VALUES (${tenant.id}::uuid, 'Emissor', ${`cancel-${suffix}@example.invalid`}, 'active') RETURNING id`;
        const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO yards (tenant_id, name, address, city_ibge_code)
          VALUES (${tenant.id}::uuid, 'Patio', 'Rua X, 1', '3550308') RETURNING id`;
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
        for (let index = 0; index < 2; index++) {
          const targetProcessId = index === 0 ? process!.id : (await tx.$queryRaw<Array<{ id: string }>>`
            INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified,
              unidentified_reason, status, entered_at, yard_id, removal_document_number, custody_seq_head)
            VALUES (${tenant.id}::uuid, ${profile!.id}::uuid, 'Autoridade', true, 'Placa adulterada',
              'RELEASED', now(), ${yard!.id}::uuid, 'RM-TEST-2', 0) RETURNING id`)[0]!.id;
          const [charge] = await tx.$queryRaw<Array<{ id: string }>>`
            INSERT INTO process_charges (tenant_id, process_id, kind, description, quantity,
              unit_amount, total_amount, currency, settled_at)
            VALUES (${tenant.id}::uuid, ${targetProcessId}::uuid, 'REMOVAL', 'Encargo', 1, 150, 150, 'BRL', now()) RETURNING id`;
          const documentId = randomUUID();
          await tx.$executeRaw`
            INSERT INTO fiscal_documents (id, tenant_id, process_id, charge_id, yard_id, document_type,
              status, number, confirmed_at, total_amount, currency, recipient_role, recipient_snapshot,
              classification_id, tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id,
              payload_digest, dispatch_state, external_id, created_by, updated_by)
            VALUES (${documentId}::uuid, ${tenant.id}::uuid, ${targetProcessId}::uuid, ${charge!.id}::uuid,
              ${yard!.id}::uuid, 'NFSE', 'CONFIRMED', ${`NF-${index}`}, now(), 150, 'BRL', 'OWNER', '{}'::jsonb,
              ${classification!.id}::uuid, ${tax!.id}::uuid, ${setting!.id}::uuid, '{}'::jsonb,
              ${user!.id}::uuid, ${`cancel-${suffix}-${index}`}, repeat('a',64), 'DONE', ${`ext-${index}`},
              ${user!.id}::uuid, ${user!.id}::uuid)`;
          documentIds.push(documentId);
        }
        return { userId: user!.id, settingId: setting!.id, documentIds };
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
      await assert.rejects(closedService.cancel(actor, ids.documentIds[1]!, {
        client_action_id: randomUUID(), reason: "Motivo DB",
      }), (error: unknown) => typeof error === "object" && error !== null && "statusCode" in error &&
        error.statusCode === 503 && "reason" in error && error.reason === "nfse_dispatch_closed");
      const after = await withTenantRls(role.client, tenant.id, async (tx) => ({
        document: await tx.fiscalDocument.findFirst({ where: { tenant_id: tenant.id, id: ids.documentIds[1]! } }),
        actions: await tx.fiscalDocumentAction.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[1]! } }),
        events: await tx.fiscalDocumentEvent.count({ where: { tenant_id: tenant.id, document_id: ids.documentIds[1]! } }),
      }));
      assert.deepEqual(after.document, before);
      assert.equal(after.actions, 0);
      assert.equal(after.events, 0);
    } finally {
      await role?.drop();
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const table of ["fiscal_document_events", "fiscal_document_actions", "fiscal_documents",
          "process_charges", "impound_processes", "fiscal_service_classifications", "fiscal_tax_rules",
          "tenant_fiscal_settings", "yards", "jurisdiction_profiles", "users"]) {
          await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenant.id);
        }
        await tx.tenant.delete({ where: { id: tenant.id } });
      });
      await admin.$disconnect();
    }
  });
}
