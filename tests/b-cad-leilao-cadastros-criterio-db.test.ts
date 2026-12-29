import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { InMemoryAuthorityUnitRepository, PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { PrismaLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros-prisma.repository.js";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { createLetterCadastrosRouter } from "../src/modules/letter-cadastros/letter-cadastros.routes.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

const auctioneers = "auctioneers";
const signatories = "signatories";

type PostResult = { status: number; body: { error: { code: string; field: string }; data: Record<string, unknown> } };

async function fixture(t: TestContext, persistence: "memória" | "Postgres", scoped = false) {
  const stamp = randomUUID();
  let tenantId = randomUUID();
  let userId = randomUUID();
  let branchId = randomUUID();
  let otherBranchId = randomUUID();
  let yardId: string | null = null;
  const memory = new InMemoryLetterCadastrosRepository();
  let repository: InMemoryLetterCadastrosRepository | PrismaLetterCadastrosRepository = memory;
  let units: InMemoryAuthorityUnitRepository | PrismaAuthorityUnitRepository = new InMemoryAuthorityUnitRepository();
  let count = async () => ({
    auctioneers: (await memory.listAuctioneers(tenantId)).length,
    signatories: (await memory.listSignatories(tenantId)).length,
  });

  if (persistence === "Postgres") {
    assert.ok(process.env.DATABASE_URL, "T-34 exige Postgres para comprovar persistência");
    const db = createPrismaClient(process.env.DATABASE_URL);
    t.after(() => db.$disconnect());
    ({ id: tenantId } = await db.tenant.create({ data: { slug: stamp, name: "F13 cadastros" } }));
    ({ id: userId } = await db.user.create({ data: { tenant_id: tenantId, name: "Pessoa de teste", email: stamp + "@example.test" } }));
    ({ id: branchId } = await db.branch.create({ data: { tenant_id: tenantId, name: "Filial local", code: "LOCAL" } }));
    ({ id: otherBranchId } = await db.branch.create({ data: { tenant_id: tenantId, name: "Outra filial", code: "OUTRA" } }));
    ({ id: yardId } = await db.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: "Pátio local", address: "Rua de teste" } }));
    repository = new PrismaLetterCadastrosRepository(db);
    units = new PrismaAuthorityUnitRepository(db);
    count = async () => ({
      auctioneers: await db.officialAuctioneer.count({ where: { tenant_id: tenantId } }),
      signatories: await db.officialSignatory.count({ where: { tenant_id: tenantId } }),
    });
  }

  const unit = await units.create({
    tenantId, kind: "ORGAO", name: "Unidade de teste", parentUnitId: null, defaultYardId: yardId, createdBy: userId,
  });
  const scope = scoped
    ? resolveUserAccessScope([{ type: "BRANCH", resourceId: branchId }])
    : resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]);
  const service = new LetterCadastrosService(repository, undefined, async () => scope, undefined, units);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createLetterCadastrosRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const { port } = server.address() as AddressInfo;
  const post = async (route: string, payload: object): Promise<PostResult> => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/letter-cadastros/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "tenant_admin" },
      body: JSON.stringify(payload),
    });
    return { status: response.status, body: await response.json() };
  };

  return {
    post, count, otherBranchId, branchId, unitId: unit.id,
    auctioneer: { branch_id: branchId, name: "Leiloeiro de teste", registration_number: "REG-01" },
    signatory: {
      branch_id: branchId, authority_unit_id: unit.id, signatory_role: "AUTHORITY",
      full_name: "Signatário de teste", position: "Autoridade", valid_from: "2027-01-01", valid_until: "2027-12-31",
    },
  };
}

function assertMissing(response: PostResult, field: string) {
  assert.equal(response.status, 422, JSON.stringify(response.body));
  assert.equal(response.body.error.code, "creation_requirement_missing");
  assert.equal(response.body.error.field, field);
}

const empty = { auctioneers: 0, signatories: 0 };
for (const persistence of ["memória", "Postgres"] as const) {
  test(`T-34 cadastros de leilão em ${persistence}`, async t => {
    await t.test("leiloeiro sem filial recebe 422 e não grava", async t => {
      const { auctioneer, post, count } = await fixture(t, persistence);
      assertMissing(await post(auctioneers, { ...auctioneer, branch_id: undefined }), "branch_id");
      assert.deepEqual(await count(), empty);
    });

    await t.test("leiloeiro sem registro recebe 422 e não grava", async t => {
      const { auctioneer, post, count } = await fixture(t, persistence);
      for (const registration_number of [undefined, "   "]) {
        assertMissing(await post(auctioneers, { ...auctioneer, registration_number }), "registration_number");
        assert.deepEqual(await count(), empty);
      }
    });

    await t.test("signatário sem unidade ou com unidade inválida recebe 422 e não grava", async t => {
      const { signatory, post, count } = await fixture(t, persistence);
      assertMissing(await post(signatories, { ...signatory, authority_unit_id: undefined }), "authority_unit_id");
      assert.deepEqual(await count(), empty);
      for (const authority_unit_id of ["inválida", randomUUID()]) {
        const response = await post(signatories, { ...signatory, authority_unit_id });
        assert.equal(response.status, 422, JSON.stringify(response.body));
        assert.deepEqual(await count(), empty);
      }
    });

    await t.test("filial sem escrita recusa leiloeiro com 404 e signatário com 403; cadastros válidos gravam com 201", async t => {
      const { auctioneer, signatory, post, count, otherBranchId, branchId, unitId } = await fixture(t, persistence, true);
      const hiddenAuctioneer = await post(auctioneers, { ...auctioneer, branch_id: otherBranchId });
      assert.equal(hiddenAuctioneer.status, 404, JSON.stringify(hiddenAuctioneer.body));
      assert.deepEqual(await count(), empty);
      const forbiddenSignatory = await post(signatories, { ...signatory, branch_id: otherBranchId });
      assert.equal(forbiddenSignatory.status, 403, JSON.stringify(forbiddenSignatory.body));
      assert.equal(forbiddenSignatory.body.error.reason, "branch_write_forbidden");
      assert.deepEqual(await count(), empty);
      const createdAuctioneer = await post(auctioneers, {
        name: auctioneer.name, branchId, registrationNumber: "  REG-01  ",
      });
      assert.equal(createdAuctioneer.status, 201, JSON.stringify(createdAuctioneer.body));
      assert.equal(createdAuctioneer.body.data.branchId, branchId);
      assert.equal(createdAuctioneer.body.data.registrationNumber, "REG-01");
      const createdSignatory = await post(signatories, {
        ...signatory, authority_unit_id: undefined, authorityUnitId: unitId,
      });
      assert.equal(createdSignatory.status, 201, JSON.stringify(createdSignatory.body));
      assert.equal(createdSignatory.body.data.authorityUnitId, unitId);
      assert.deepEqual(await count(), { auctioneers: 1, signatories: 1 });
    });
  });
}
