import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { getMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";
import { LetterCadastrosService } from "../src/modules/letter-cadastros/letter-cadastros.service.js";

const actor = { tenantId: randomUUID(), userId: randomUUID() };
const own = randomUUID(), other = randomUUID(), yard = randomUUID();
const repo = new InMemoryLetterCadastrosRepository();
const yards = { async listYardBranches() { return [{ yardId: yard, branchId: own }]; } };
function service(type: "ORGANIZATION" | "BRANCH" | "YARD", resourceId: string | null) {
  return new LetterCadastrosService(repo, undefined, async () => resolveUserAccessScope([{ type, resourceId }]), yards);
}
const admin = service("ORGANIZATION", null);
const branch = service("BRANCH", own);
const patio = service("YARD", yard);
const foreign = service("BRANCH", other);
// B-SEG-ANEXO-GENERICO CA-14, R3-B.5.
const hidden = { statusCode: 404, reason: "not_found" };
const branchWriteForbidden = { statusCode: 403, reason: "branch_write_forbidden" };
const unit = await getMemoryAuthorityUnitRepository().create({
  tenantId: actor.tenantId, kind: "ORGAO", name: "Unidade N7", parentUnitId: null, defaultYardId: null, createdBy: actor.userId,
});
const sign = { branch_id: own, authority_unit_id: unit.id, role: "REPRESENTATIVE", full_name: "Representante", position: "Gestão",
  valid_from: "2026-01-01", valid_until: "2027-01-01" };

test("sem leitor falha antes da consulta", async () => {
  const s = new LetterCadastrosService(new Proxy(repo, { get() { throw Error("consulta"); } }));
  const id = randomUUID();
  for (const request of [
    () => s.listAuctioneers(actor), () => s.createAuctioneer(actor, { name: "Geral" }),
    () => s.updateAuctioneer(actor, id, {}), () => s.deleteAuctioneer(actor, id),
    () => s.assignAuctioneer(actor, { auction_edict_id: id, official_auctioneer_id: id }),
    () => s.listSignatories(actor), () => s.getSignatory(actor, id),
    () => s.createSignatory(actor, sign), () => s.updateSignatory(actor, id, {}),
    () => s.deleteSignatory(actor, id), () => s.listSeals(actor), () => s.getSeal(actor, id),
    () => s.createSeal(actor, {}), () => s.updateSeal(actor, id, {}), () => s.deleteSeal(actor, id),
  ]) await assert.rejects(async () => request(), { statusCode: 503, reason: "scope_reader_unavailable" });
});

test("leiloeiro: lista, criação, mudança e inativação", async () => {
  const a = await branch.createAuctioneer(actor, { branch_id: own, name: "Local", registration_number: "REG-N7" });
  const g = await repo.createAuctioneer({ ...actor, actorUserId: actor.userId, branchId: null, name: "Geral", registrationNumber: null, status: "ACTIVE" });
  const b = await foreign.createAuctioneer(actor, { branch_id: other, name: "Outra", registration_number: "REG-N7" });
  assert.deepEqual((await admin.listAuctioneers(actor)).map(x => x.id), [a.id, g.id, b.id]);
  for (const reader of [branch, patio]) {
    assert.deepEqual((await reader.listAuctioneers(actor)).map(x => x.id), [a.id, g.id]);
    await assert.rejects(reader.createAuctioneer(actor, { name: "Geral" }), hidden);
    for (const row of [b, g]) {
      await assert.rejects(reader.updateAuctioneer(actor, row.id, { branch_id: own }), hidden);
      await assert.rejects(reader.deleteAuctioneer(actor, row.id), hidden);
    }
  }
  for (const reader of [patio, foreign]) {
    await assert.rejects(reader.createAuctioneer(actor, { branch_id: own, name: "Local" }), hidden);
    await assert.rejects(reader.updateAuctioneer(actor, a.id, { name: "Outra" }), hidden);
    await assert.rejects(reader.deleteAuctioneer(actor, a.id), hidden);
  }
  for (const branch_id of [other, null]) await assert.rejects(branch.updateAuctioneer(actor, a.id, { branch_id }), hidden);
  assert.equal((await branch.updateAuctioneer(actor, a.id, { name: "Novo" })).name, "Novo");
  assert.equal((await admin.updateAuctioneer(actor, g.id, { branchId: own })).branchId, own);
  assert.equal((await branch.deleteAuctioneer(actor, a.id)).status, "INACTIVE");
  assert.equal((await admin.deleteAuctioneer(actor, b.id)).status, "INACTIVE");
});

test("atribuição confere leiloeiro e edital independentemente", async () => {
  const edict = randomUUID();
  repo.registerAuctionEdictForTests(actor.tenantId, edict, { branchId: own, yardId: yard });
  const local = await branch.createAuctioneer(actor, { branch_id: own, name: "Local", registration_number: "REG-N7" });
  const away = await foreign.createAuctioneer(actor, { branch_id: other, name: "Fora", registration_number: "REG-N7" });
  const general = await repo.createAuctioneer({ ...actor, actorUserId: actor.userId, branchId: null, name: "Geral", registrationNumber: null, status: "ACTIVE" });
  const bind = (s: LetterCadastrosService, id: string) => s.assignAuctioneer(actor, { auction_edict_id: edict, official_auctioneer_id: id });
  await assert.rejects(bind(branch, away.id), hidden);
  await assert.rejects(bind(foreign, away.id), hidden);
  await assert.rejects(bind(foreign, general.id), hidden);
  assert.equal(await repo.loadAuctioneerForEdict(actor.tenantId, edict), undefined);
  for (const reader of [admin, branch, patio]) assert.equal((await bind(reader, local.id))?.name, "Local");
  assert.equal((await bind(branch, general.id))?.name, "Geral");
});

test("signatário: pátio lê, filial grava e outra filial recebe 404", async () => {
  const x = await branch.createSignatory(actor, sign);
  await assert.rejects(foreign.updateSignatory(actor, x.id, { attachment_id: randomUUID() }), hidden);
  await assert.rejects(foreign.createSignatory(actor, sign), branchWriteForbidden);
  await assert.rejects(foreign.updateSignatory(actor, x.id, { full_name: "Outro" }), hidden);
  await assert.rejects(foreign.deleteSignatory(actor, x.id), hidden);
  await assert.rejects(patio.createSignatory(actor, sign), branchWriteForbidden);
  await assert.rejects(patio.updateSignatory(actor, x.id, { full_name: "Outro" }), branchWriteForbidden);
  await assert.rejects(patio.deleteSignatory(actor, x.id), branchWriteForbidden);
  await assert.rejects(foreign.getSignatory(actor, x.id), hidden);
  assert.deepEqual(await foreign.listSignatories(actor), []);
  for (const reader of [admin, branch, patio]) {
    assert.equal((await reader.getSignatory(actor, x.id)).id, x.id);
    assert.deepEqual((await reader.listSignatories(actor)).map(row => row.id), [x.id]);
  }
  assert.equal((await branch.updateSignatory(actor, x.id, { full_name: "Novo" })).fullName, "Novo");
  assert.equal((await branch.deleteSignatory(actor, x.id)).status, "REVOKED");
  const y = await admin.createSignatory(actor, sign);
  await admin.updateSignatory(actor, y.id, { full_name: "Outro" });
  assert.equal((await admin.deleteSignatory(actor, y.id)).status, "REVOKED");
});

test("pátio lê selo e não pode criar, editar nem revogar", async () => {
  const body = { branch_id: own, authority_unit_id: randomUUID(), role_title: "Direção", authorized_from: "2026-01-01" };
  const seal = await branch.createSeal(actor, body);
  assert.equal((await patio.getSeal(actor, seal.id)).id, seal.id);
  await assert.rejects(patio.createSeal(actor, { ...body, role_title: "Gestão" }), branchWriteForbidden);
  await assert.rejects(patio.updateSeal(actor, seal.id, { role_title: "Gestão" }), branchWriteForbidden);
  await assert.rejects(patio.deleteSeal(actor, seal.id), branchWriteForbidden);
  await assert.rejects(foreign.getSeal(actor, seal.id), hidden);
});

test("gravação verifica de novo a filial autorizada depois de transferência", async () => {
  const row = await branch.createAuctioneer(actor, { name: "Origem", branch_id: own, registration_number: "REG-N7" });
  const moved = await admin.updateAuctioneer(actor, row.id, { branch_id: other });
  assert.equal(moved.branchId, other);
  assert.equal(await repo.updateAuctioneer(actor.tenantId, row.id, { name: "Anterior" }, actor.userId, own), undefined);
  assert.equal(await repo.deleteAuctioneer(actor.tenantId, row.id, actor.userId, own), undefined);
  assert.deepEqual(await repo.findAuctioneer(actor.tenantId, row.id), moved);
});
