import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const databaseUrl = process.env.DATABASE_URL;
const checkedAt = new Date("2026-12-28T15:20:00Z");
const statusDate = "2026-12-27";

test("T-R17/R19/R20/R21/R22/R24: aplicação da consulta por POST e PATCH e recusa atômica", {
  skip: !databaseUrl,
}, async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const [
    { montarSessaoReal, desmontarSessaoReal, novaOrganizacao },
    { novaPessoa },
    { requestJson },
    { FILIAL_COMPLETA },
  ] = await Promise.all([
    import("./helpers/users-seg-desativado-sessao.js"),
    import("./helpers/work-order-yard.js"),
    import("./helpers/auth-identity-fixture.js"),
    import("./helpers/filial-completa.js"),
  ]);

  const h = await montarSessaoReal(databaseUrl!);
  t.after(() => desmontarSessaoReal(h));
  const { tenantId } = await novaOrganizacao(h, "receita-filial");
  await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["master_data"] } });
  const { userId, headers } = await novaPessoa(h, tenantId, "tenant_admin", "empresa");

  const valid = randomUUID();
  const pending = randomUUID();
  await h.admin.$executeRaw`
    INSERT INTO branch_receita_lookups
      (id, tenant_id, performed_by, cnpj, status, billed, situation_status, situation_status_date, created_at)
    VALUES
      (${valid}::uuid, ${tenantId}::uuid, ${userId}::uuid, ${FILIAL_COMPLETA.cnpj}, 'FOUND', true, 'BAIXADA', ${statusDate}::date, ${checkedAt}),
      (${pending}::uuid, ${tenantId}::uuid, ${userId}::uuid, ${FILIAL_COMPLETA.cnpj}, 'PENDING', true, NULL, NULL, ${checkedAt})
  `;

  const call = (method: string, path: string, body?: Record<string, unknown>) =>
    requestJson(h.baseUrl, `/api/v1${path}`, { method, headers, body });

  const manual = await call("POST", "/branches", { ...FILIAL_COMPLETA, name: "Filial manual", code: "MANUAL" });
  assert.equal(manual.status, 201, JSON.stringify(manual.body));
  const manualBranch = manual.body.data as Record<string, unknown>;
  assert.equal(manualBranch.receitaStatus, null);
  assert.equal(manualBranch.receitaStatusDate, null);
  assert.equal(manualBranch.receitaCheckedAt, null);
  const branchId = String(manualBranch.id);
  const branchPath = `/branches/${branchId}`;

  const withReceipt = await call("POST", "/branches", {
    ...FILIAL_COMPLETA, name: "Filial consultada", code: "CONSULTADA", receitaLookupId: valid,
  });
  assert.equal(withReceipt.status, 201, JSON.stringify(withReceipt.body));

  const patched = await call("PATCH", branchPath, { receitaLookupId: valid, tradeName: "Fantasia revisada" });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  for (const { body } of [withReceipt, patched]) {
    const data = body.data as Record<string, unknown>;
    assert.equal(data.receitaStatus, "BAIXADA");
    assert.equal(data.receitaStatusDate, statusDate);
    assert.equal(data.receitaCheckedAt, checkedAt.toISOString());
    for (const key of ["receitaLookupId", "tenantId", "tenant_id", "billed", "result"]) assert.ok(!(key in data), key);
    const saved = await h.admin.branch.findUniqueOrThrow({ where: { id: String(data.id) } });
    assert.equal(saved.receita_lookup_id, valid);
  }
  assert.equal((patched.body.data as Record<string, unknown>).tradeName, "Fantasia revisada");

  const unchanged = await call("PATCH", branchPath, { name: "Nome revisado" });
  assert.equal(unchanged.status, 200);
  assert.equal((unchanged.body.data as Record<string, unknown>).receitaStatus, "BAIXADA");
  const snapshot = await h.admin.branch.findUniqueOrThrow({ where: { id: branchId } });
  const listLookups = () => h.admin.$queryRaw`
    SELECT to_jsonb(lookup) AS lookup FROM branch_receita_lookups AS lookup
    WHERE tenant_id = ${tenantId}::uuid ORDER BY id
  `;
  const lookups = await listLookups();
  for (const refusal of [
    { input: { receitaLookupId: valid, cnpj: "12345678000195" }, reason: "receita_lookup_mismatch" },
    { input: { receitaLookupId: pending }, reason: "receita_lookup_mismatch" },
    { input: { receitaStatus: "ATIVA" }, reason: "field_not_accepted" },
  ]) {
    const response = await call("PATCH", branchPath, { ...refusal.input, name: "Rascunho recusado" });
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.equal(response.body.error?.reason, refusal.reason);
    assert.deepEqual(await h.admin.branch.findUniqueOrThrow({ where: { id: branchId } }), snapshot);
    assert.deepEqual(await listLookups(), lookups);
  }
});

test("T-R23: o PostgreSQL registra a FK composta e os quatro campos anuláveis", {
  skip: !databaseUrl,
}, async (t) => {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(databaseUrl!);
  t.after(() => admin.$disconnect());
  const [fk] = await admin.$queryRaw<{ definition: string }[]>`
    SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = 'public.branches'::regclass AND conname = 'branches_receita_lookup_fk'
  `;
  assert.equal(fk?.definition,
    "FOREIGN KEY (tenant_id, receita_lookup_id) REFERENCES branch_receita_lookups(tenant_id, id) ON DELETE RESTRICT");
  const columns = await admin.$queryRaw<{ column_name: string; data_type: string; is_nullable: string }[]>`
    SELECT column_name, data_type, is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'branches' AND column_name LIKE 'receita_%'
    ORDER BY column_name
  `;
  assert.deepEqual(columns, [
    { column_name: "receita_checked_at", data_type: "timestamp with time zone", is_nullable: "YES" },
    { column_name: "receita_lookup_id", data_type: "uuid", is_nullable: "YES" },
    { column_name: "receita_status", data_type: "text", is_nullable: "YES" },
    { column_name: "receita_status_date", data_type: "date", is_nullable: "YES" },
  ]);
});
