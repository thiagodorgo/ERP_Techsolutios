import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { RlsYardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { PrismaLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros-prisma.repository.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

test("pátio confirmado pelo banco lê a filial e o geral sem alterar registros", async () => {
  assert.ok(process.env.DATABASE_URL);
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const slug = randomUUID();
    const { id: tenantId } = await db.tenant.create({ data: { slug, name: "Recorte" } });
    const { id: userId } = await db.user.create({ data: { tenant_id: tenantId, name: "Teste", email: slug + "@example.test" } });
    const actor = { tenantId, userId };
    const branch = (code: string) => db.branch.create({ data: { tenant_id: tenantId, name: code, code } });
    const a = await branch("A"), b = await branch("B");
    const yard = await db.yard.create({ data: { tenant_id: tenantId, branch_id: a.id, name: "Pátio", address: "Rua" } });
    const repo = new PrismaLetterCadastrosRepository(db);
    const units = new PrismaAuthorityUnitRepository(db);
    const unit = await units.create({ tenantId, kind: "ORGAO", name: "Unidade N7", parentUnitId: null, defaultYardId: yard.id, createdBy: userId });
    const admin = new LetterCadastrosService(repo, undefined, async () => resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]), undefined, units);
    const reader = new LetterCadastrosService(repo, undefined, async () => resolveUserAccessScope([{ type: "YARD", resourceId: yard.id }]), new RlsYardBranchReader(db));
    const local = await admin.createAuctioneer(actor, { branch_id: a.id, name: "Local", registration_number: "REG-N7" });
    const general = await repo.createAuctioneer({ tenantId, actorUserId: userId, branchId: null, name: "Geral", registrationNumber: null, status: "ACTIVE" });
    const foreign = await admin.createAuctioneer(actor, { branch_id: b.id, name: "Outro", registration_number: "REG-N7" });
    assert.deepEqual((await reader.listAuctioneers(actor)).map(x => x.id), [general.id, local.id]);
    for (const row of [local, general, foreign]) {
      await assert.rejects(reader.updateAuctioneer(actor, row.id, { name: "Outro nome" }), { statusCode: 404 });
      await assert.rejects(reader.deleteAuctioneer(actor, row.id), { statusCode: 404 });
      assert.deepEqual(await repo.findAuctioneer(tenantId, row.id), row);
    }
    const sign = { branch_id: a.id, authority_unit_id: unit.id, role: "REPRESENTATIVE", full_name: "Representante", position: "Gestão",
      valid_from: "2026-01-01", valid_until: "2027-01-01" };
    const localSign = await admin.createSignatory(actor, sign);
    const otherSign = await admin.createSignatory(actor, { ...sign, branch_id: b.id });
    assert.deepEqual((await reader.listSignatories(actor)).map(x => x.id), [localSign.id]);
    const hidden = { statusCode: 404, reason: "not_found" };
    await assert.rejects(reader.getSignatory(actor, otherSign.id), hidden);
    // CA-14, R3-B.5 distingue a ficha que o pátio pode ler da ficha invisível.
    const writeForbidden = { statusCode: 403, reason: "branch_write_forbidden" };
    for (const [row, denial] of [[localSign, writeForbidden], [otherSign, hidden]] as const) {
      await assert.rejects(reader.updateSignatory(actor, row.id, { full_name: "Outro" }), denial);
      await assert.rejects(reader.deleteSignatory(actor, row.id), denial);
      assert.deepEqual(await repo.findSignatory(tenantId, row.id), row);
    }
    const moved = await admin.updateAuctioneer(actor, local.id, { branch_id: b.id });
    assert.equal(moved.branchId, b.id);
    // A filial mudou entre a autorização e a gravação.
    assert.equal(await repo.updateAuctioneer(tenantId, local.id, { name: "Antigo" }, userId, a.id), undefined);
    assert.equal(await repo.deleteAuctioneer(tenantId, local.id, userId, a.id), undefined);
    assert.deepEqual(await repo.findAuctioneer(tenantId, local.id), moved);
    assert.deepEqual((await reader.listAuctioneers(actor)).map(x => x.id), [general.id]);
  } finally {
    await db.$disconnect();
  }
});
