import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryBranchRepository } from "../src/modules/branches/branch.repository.js";
import { BranchService } from "../src/modules/branches/branch.service.js";
import { BranchError, type BranchActorContext } from "../src/modules/branches/branch.types.js";
import { planLegacyBranches } from "../src/modules/legacy-import/importers/branches.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F12, T-28) — filial só nasce com CNPJ válido e endereço com CEP; setor e
// unidade só nascem com o pai; unidade exige pátio ativo. Cadastro antigo incompleto segue operando,
// mas a edição não apaga o que já existe. Regra do SERVIÇO: determinística sem banco.
// -----------------------------------------------------------------------------------------------

const CNPJ = "11222333000181";
const ENDERECO = { postalCode: "01000-000", street: "Rua Um", city: "Cidade", state: "SP" };

function actor(): BranchActorContext {
  return { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"], permissions: ["branches:create", "branches:update"] };
}

function montagem() {
  const repo = new InMemoryBranchRepository();
  return { repo, svc: new BranchService(repo) };
}

const recusa = (reason: string) => (e: unknown) => e instanceof BranchError && e.statusCode === 422 && e.reason === reason;

test("T-28a: filial sem CNPJ → 422 branch_company_document_required, nada gravado", async () => {
  const { svc } = montagem();
  const ctx = actor();
  await assert.rejects(() => svc.create(ctx, { name: "Filial A", code: "A", ...ENDERECO }), recusa("branch_company_document_required"));
  assert.equal((await svc.list(ctx, {})).total, 0);
});

test("T-28b: filial com endereço incompleto (cada campo) → 422 branch_address_required", async () => {
  const { svc } = montagem();
  const ctx = actor();
  for (const campo of Object.keys(ENDERECO)) {
    const corpo = { name: "Filial B", code: "B", cnpj: CNPJ, ...ENDERECO, [campo]: "  " };
    await assert.rejects(() => svc.create(ctx, corpo), recusa("branch_address_required"), campo);
  }
  assert.equal((await svc.list(ctx, {})).total, 0);
});

test("T-28c: filial completa nasce; setor nasce sem CNPJ, mas sem pai é recusado", async () => {
  const { svc } = montagem();
  const ctx = actor();
  const filial = await svc.create(ctx, { name: "Filial C", code: "C", cnpj: CNPJ, ...ENDERECO });
  assert.equal(filial.cnpj, CNPJ);
  assert.equal(filial.postalCode, "01000000");
  const setor = await svc.create(ctx, { name: "Setor", code: "S", kind: "SETOR", parent_branch_id: filial.id });
  assert.equal(setor.kind, "SETOR");
  await assert.rejects(() => svc.create(ctx, { name: "Solto", code: "S2", kind: "SETOR" }), recusa("sector_parent_required"));
});

test("T-28d: unidade exige pátio ativo da filial", async () => {
  const { svc, repo } = montagem();
  const ctx = actor();
  const filial = await svc.create(ctx, { name: "Filial D", code: "D", cnpj: CNPJ, ...ENDERECO });
  const setor = await svc.create(ctx, { name: "Setor", code: "SD", kind: "SETOR", parent_branch_id: filial.id });
  const inativo = randomUUID();
  const ativo = randomUUID();
  repo.registerYardForTests(ctx.tenantId, inativo, filial.id, false);
  repo.registerYardForTests(ctx.tenantId, ativo, filial.id);
  const uop = { kind: "UOP", parent_branch_id: setor.id };
  await assert.rejects(() => svc.create(ctx, { ...uop, name: "U1", code: "U1", yard_id: inativo }), recusa("uop_yard_inactive"));
  const criada = await svc.create(ctx, { ...uop, name: "U2", code: "U2", yard_id: ativo });
  assert.equal(criada.yardId, ativo);
  // a unidade que já existe segue editável mesmo se o pátio dela for desativado depois
  repo.registerYardForTests(ctx.tenantId, ativo, filial.id, false);
  const editada = await svc.update(ctx, criada.id, { name: "U2 bis", yard_id: ativo });
  assert.equal(editada.name, "U2 bis");
});

test("T-28e: filial antiga incompleta segue editável; o que existe não se apaga; virar filial exige completo", async () => {
  const { svc, repo } = montagem();
  const ctx = actor();
  const antiga = await repo.create({ tenantId: ctx.tenantId, name: "Antiga", code: "OLD", kind: "FILIAL", status: "active" });
  const renomeada = await svc.update(ctx, antiga.id, { name: "Antiga 2", cnpj: "" });
  assert.equal(renomeada.name, "Antiga 2");
  const completa = await svc.update(ctx, antiga.id, { cnpj: CNPJ, ...ENDERECO });
  assert.equal(completa.cnpj, CNPJ);
  await assert.rejects(() => svc.update(ctx, antiga.id, { cnpj: "" }), recusa("branch_company_document_required"));
  await assert.rejects(() => svc.update(ctx, antiga.id, { street: null }), recusa("branch_address_required"));
  assert.equal((await svc.get(ctx, antiga.id)).street, "Rua Um");

  const setor = await svc.create(ctx, { name: "Setor E", code: "SE", kind: "SETOR", parent_branch_id: antiga.id });
  await assert.rejects(() => svc.update(ctx, setor.id, { kind: "FILIAL", parentBranchId: null }), recusa("branch_company_document_required"));
});

test("T-28f: o planejador da carga lista o que espera (setor sem empresa), sem sumir com a linha", () => {
  const plan = planLegacyBranches([{ st_id: 1, st_descricao: "Sem empresa", st_empresa: 0 }], []);
  assert.equal(plan.branches.length, 0);
  assert.deepEqual(plan.held.map((h) => [h.sourceKey, h.reason]), [["1", "missing_company"]]);
});
