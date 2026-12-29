import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaCteProfileRepository } from "../src/modules/fiscal/cte-profile.repository.js";
import { openPrismaKit } from "./helpers/ass-08c3-prisma-kit.js";
import { sqlStateOf } from "./helpers/pg-barrier.js";

const input = {
  model: 57, uf: "SP", cfop: "9999", nature: "Operação sintética", series: "007",
  environment: "HOMOLOGATION", sourceRef: "fixtures/cte-synthetic.txt:12",
};

async function seedActor(owner: PrismaClient, name: string) {
  const { id: tenantId } = await owner.tenant.create({
    data: { name, slug: `cte-profile-${randomUUID()}` },
  });
  const { id: userId } = await owner.user.create({
    data: { tenant_id: tenantId, name, email: `${tenantId}@test.invalid` },
  });
  return { tenantId, userId };
}

test("T-Y3-PERFIL-DB grava rascunhos imutáveis sob papel normal e recusa versão zero", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória");
  const kit = await openPrismaKit(url, "cte_profile");
  try {
    const owner: PrismaClient = kit.owner;
    const client = kit.role.client;
    const repo = new PrismaCteProfileRepository(client);
    assert.equal(await owner.fiscalCteProfile.count(), 0);

    const matrix = await seedActor(owner, "Matriz sintética");
    const other = await seedActor(owner, "Outra organização sintética");
    const issuerData = (actor: typeof matrix): Prisma.TenantFiscalSettingUncheckedCreateInput => ({
      tenant_id: actor.tenantId,
      scope_type: "TENANT",
      issuer_document: "00000000000000",
      issuer_municipality_code: "0000000",
      credential_secret_ref: "synthetic-not-a-secret",
      created_by: actor.userId,
      status: "ACTIVE",
      approved_by: actor.userId,
      approved_at: new Date("2001-01-01T00:00:00Z"),
      effective_from: new Date("2001-01-01T00:00:00Z"),
    });

    await owner.tenantFiscalSetting.create({ data: {
      ...issuerData(matrix), status: "DRAFT", approved_by: null, approved_at: null,
    } });
    await owner.tenantFiscalSetting.create({ data: {
      ...issuerData(matrix), effective_to: new Date("2002-01-01T00:00:00Z"),
    } });
    await owner.tenantFiscalSetting.create({ data: {
      ...issuerData(matrix), effective_from: new Date("2999-01-01T00:00:00Z"),
    } });
    const otherIssuer = await owner.tenantFiscalSetting.create({ data: issuerData(other) });
    const otherDraft = await repo.createDraft(other, input);

    await assert.rejects(repo.createDraft(matrix, { ...input, issuerSettingId: otherIssuer.id }),
      { reason: "cte_profile_issuer_required" });

    const issuer = await owner.tenantFiscalSetting.create({ data: issuerData(matrix) });
    const first = await repo.createDraft(matrix, {
      ...input, tenantId: other.tenantId, issuerSettingId: otherIssuer.id, status: "ACTIVE",
    });
    assert.deepEqual(first, {
      ...input, id: first.id, tenantId: matrix.tenantId, issuerSettingId: issuer.id,
      version: 1, status: "DRAFT", createdBy: matrix.userId, createdAt: first.createdAt,
    });
    assert.ok(Number.isFinite(first.createdAt.getTime()));

    const replacement = await owner.tenantFiscalSetting.create({ data: {
      ...issuerData(matrix), supersedes_setting_id: issuer.id,
    } });
    const second = await repo.createDraft(matrix, { ...input, nature: "Correção sintética" });
    assert.equal(second.version, 2);
    assert.equal(second.issuerSettingId, replacement.id);
    assert.deepEqual(await owner.tenantFiscalSetting.findUniqueOrThrow({ where: { id: issuer.id } }), issuer);

    const profiles = (tenantId: string) => withTenantRls(client, tenantId, (tx) => tx.fiscalCteProfile.findMany({
      orderBy: { version: "asc" },
      select: {
        id: true, tenant_id: true, issuer_setting_id: true, version: true, status: true,
        nature: true, source_ref: true, created_by: true, created_at: true,
      },
    }));
    const expectedRow = (draft: typeof first) => ({
      id: draft.id, tenant_id: draft.tenantId, issuer_setting_id: draft.issuerSettingId,
      version: draft.version, status: draft.status, nature: draft.nature, source_ref: draft.sourceRef,
      created_by: draft.createdBy, created_at: draft.createdAt,
    });
    assert.deepEqual(await profiles(matrix.tenantId), [expectedRow(first), expectedRow(second)]);
    assert.deepEqual(await profiles(other.tenantId), [expectedRow(otherDraft)]);

    const insert = (version: number, issuerSettingId = issuer.id, status = "DRAFT") =>
      withTenantRls(client, matrix.tenantId, (tx) => tx.$executeRaw`
        INSERT INTO fiscal_cte_profiles
          (tenant_id, issuer_setting_id, version, status, model, uf, cfop, nature, series, environment, source_ref, created_by)
        VALUES (${matrix.tenantId}::uuid, ${issuerSettingId}::uuid, ${version}::integer, ${status},
          ${input.model}::integer, ${input.uf}, ${input.cfop}, ${input.nature}, ${input.series},
          ${input.environment}, ${input.sourceRef}, ${matrix.userId}::uuid)
      `);
    await assert.rejects(insert(0), (error) => sqlStateOf(error) === "23514", "versão zero deve violar o CHECK");
    await assert.rejects(insert(1), (error) => sqlStateOf(error) === "23505");
    await assert.rejects(insert(3, otherIssuer.id), (error) => sqlStateOf(error) === "23503");
    await assert.rejects(insert(3, issuer.id, "ACTIVE"), (error) => sqlStateOf(error) === "23514");
    await assert.rejects(withTenantRls(client, matrix.tenantId, (tx) => tx.$executeRaw`
      UPDATE fiscal_cte_profiles SET nature = 'Alteração' WHERE tenant_id = ${matrix.tenantId}::uuid AND id = ${first.id}::uuid
    `), (error) => sqlStateOf(error) === "23001");
    await assert.rejects(withTenantRls(client, matrix.tenantId, (tx) => tx.$executeRaw`
      DELETE FROM fiscal_cte_profiles WHERE tenant_id = ${matrix.tenantId}::uuid AND id = ${first.id}::uuid
    `), (error) => sqlStateOf(error) === "23001");
    assert.deepEqual(await profiles(matrix.tenantId), [expectedRow(first), expectedRow(second)]);
  } finally {
    await kit.close();
  }
});
