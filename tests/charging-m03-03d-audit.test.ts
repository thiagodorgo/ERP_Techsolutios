import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("T-41 requires DATABASE_URL", { skip: "PostgreSQL fixture required" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  const [{ createPgAdapter }, { PrismaClient }, { ChargeController }, { setChargeScopeHooksForTests }, { ImpoundService }, { RlsPrismaImpoundRepository }] = await Promise.all([
    import("../src/database/pg-connection.js"), import("@prisma/client"), import("../src/modules/charging/charge.controller.js"),
    import("../src/modules/charging/charge.process-access.js"), import("../src/modules/impound/impound.service.js"), import("../src/modules/impound/impound-prisma.repository.js"),
  ]);
  const admin = new PrismaClient({ adapter: createPgAdapter(connectionString) });
  // B-LEG-M03-03r — o `ChargeController` monta o `ChargeCommentsService` com o leitor padrão env-gated, que não
  // enxerga esta semente `admin.impoundProcess.create`. Aqui o gancho injeta um leitor FIEL sobre o MESMO Prisma
  // da semente (`ImpoundService.get` → `getWithScope` → `canAccessScopedResource`), sem depender do env-gate.
  const impound = new ImpoundService(new RlsPrismaImpoundRepository(admin));
  setChargeScopeHooksForTests({ processReader: (actor, processId) => impound.get(actor, processId) });

  test("T-41/A-33: controller registra charging.comment.created sem texto, valor ou tenant externo", async () => {
    const slug = `m0303d-audit-${randomUUID().slice(0, 8)}`;
    const tenant = await admin.tenant.create({ data: { name: slug, slug } });
    let foreignTenantId: string | undefined;
    try {
      const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Auditor", email: `${slug}@example.com` } });
      // B-LEG-M03-03r — recorte-patio-03r "falha fechado": o assign leitor do portão passa no pre-gate, mas
      // ChargeCommentsService.create também roda assertChargeProcessInScopeInTx (leitura canônica user_access_scopes).
      await admin.userAccessScope.create({
        data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
      });
      const profile = await admin.jurisdictionProfile.create({ data: {
        tenant_id: tenant.id, name: slug, scope: "PUBLIC_AGREEMENT", owner_notif_days: 5,
        notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15,
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
      } });
      const process = await admin.impoundProcess.create({ data: {
        tenant_id: tenant.id, profile_id: profile.id, origin_authority: "Autoridade", status: "IN_REMOVAL",
        vehicle_plate: "ABC1D23", vehicle_model: "Uno", vehicle_color: "Prata", owner_name: "Proprietario Teste",
        vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      // M-EM-C9-STUB-2 — controle local de recorte de ORGANIZAÇÃO: semente de outra organização, para provar
      // que o portão de pátio devolve 404 (nunca 400 de validação de corpo) a um ator de organização alheia.
      const foreignTenant = await admin.tenant.create({ data: { name: `f-${slug}`, slug: `f-${slug}` } });
      foreignTenantId = foreignTenant.id;
      const foreignProfile = await admin.jurisdictionProfile.create({ data: {
        tenant_id: foreignTenant.id, name: `f-${slug}`, scope: "PUBLIC_AGREEMENT",
        daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", release_requirements: [],
      } });
      const foreignProcess = await admin.impoundProcess.create({ data: {
        tenant_id: foreignTenant.id, profile_id: foreignProfile.id, origin_authority: "Autoridade", status: "IN_REMOVAL",
        vehicle_plate: "ABC1D23", vehicle_model: "Uno", vehicle_color: "Prata", owner_name: "Proprietario Teste",
        vehicle_unidentified: true, unidentified_reason: "Aguardando vistoria",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } });
      const sentinel = `comment-private-${randomUUID()}`;
      const moneySentinel = `91377.${randomUUID().slice(0, 2)}`;
      const request = {
        params: { processId: process.id },
        body: { body: sentinel, alert: true, amount: moneySentinel, tenant_id: randomUUID() },
        tenantContext: { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: ["charging:create"] },
        header: () => undefined,
        ip: "127.0.0.1",
      } as unknown as Request;
      const controller = new ChargeController(async () => { throw new Error("charge service not used"); });
      const result = await controller.createComment(request);
      assert.equal(result.status, 201);
      assert.equal(result.data.body, sentinel);
      const audits = await admin.auditLog.findMany({ where: { tenant_id: tenant.id, action: "charging.comment.created" } });
      assert.equal(audits.length, 1);
      const metadata = audits[0]!.metadata as Record<string, unknown>;
      assert.equal(metadata.hasChargeId, false);
      assert.equal(metadata.alert, true);
      assert.equal(JSON.stringify(audits).includes(sentinel), false);
      assert.equal(JSON.stringify(audits).includes(moneySentinel), false);
      assert.equal(JSON.stringify(audits).includes(String(request.body.tenant_id)), false);
      // M-EM-C9-STUB-2 — controle local (recorte de organização): processo de organização alheia é opaco em 404.
      // Corpo vazio de propósito: com o leitor fiel, o portão dispara ANTES da validação de corpo (404, nunca 400).
      await assert.rejects(
        controller.createComment({ ...request, params: { processId: foreignProcess.id }, body: {} } as unknown as Request),
        (error: unknown) => (error as { code?: string })?.code === "CHARGE_PROCESS_NOT_FOUND",
        "processo de outra organização deve resultar em 404 CHARGE_PROCESS_NOT_FOUND, não em 400 de corpo",
      );
    } finally {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const tid of [tenant.id, foreignTenantId]) {
          if (!tid) continue;
          for (const table of ["process_charge_comments", "audit_logs", "impound_processes", "jurisdiction_profiles", "user_access_scopes", "users"]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tid);
          }
          await tx.$executeRaw`DELETE FROM tenants WHERE id = ${tid}::uuid`;
        }
      });
      await admin.$disconnect();
      // B-LEG-M03-03r — gancho de módulo: reset obrigatório para não vazar para outros casos no mesmo processo.
      setChargeScopeHooksForTests({});
    }
  });
}
