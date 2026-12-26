import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryLetterCadastrosRepository } from "../src/modules/letter-cadastros/letter-cadastros.repository.js";

test("seleção do selo respeita papel e recusa ambiguidade", async () => {
  const repo = new InMemoryLetterCadastrosRepository();
  repo.registerIssuerContextForTests("t", "p", { branchId: "b", authorityUnitId: "u" });
  const create = (roleTitle: string) => repo.createSeal({ tenantId: "t", branchId: "b", authorityUnitId: "u", roleTitle, attachmentId: null, status: "ACTIVE", authorizedFrom: new Date("2020-01-01"), authorizedUntil: null, actorUserId: "a" });
  const first = await create("Autoridade");
  const date = new Date("2026-01-01");
  assert.equal((await repo.loadAuthoritySeal("t", "p", date))?.id, first.id);
  const second = await create("Representante");
  assert.equal((await repo.loadAuthoritySeal("t", "p", date, "Representante"))?.id, second.id);
  assert.equal(await repo.loadAuthoritySeal("t", "p", date, "Outro"), undefined);
  await assert.rejects(repo.loadAuthoritySeal("t", "p", date), (error: any) => error.statusCode === 409 && /escolh/i.test(error.message));
});
