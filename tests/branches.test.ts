import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryBranchService,
  getMemoryBranchRepositoryForTests,
  resetBranchRuntimeForTests,
} from "../src/modules/branches/branch.service.js";
import { BranchError, type BranchActorContext } from "../src/modules/branches/branch.types.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

function actor(tenantId = randomUUID()): BranchActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["branches:read", "branches:create", "branches:update"] };
}

function service() {
  resetBranchRuntimeForTests();
  return createMemoryBranchService();
}

test("cria Filial com defaults (status active)", async () => {
  const svc = service();
  const branch = await svc.create(actor(), { ...FILIAL_COMPLETA, name: "Filial Centro", code: "FC-01" });
  assert.equal(branch.name, "Filial Centro");
  assert.equal(branch.code, "FC-01");
  assert.equal(branch.status, "active");
  assert.equal(branch.kind, "FILIAL");
  assert.ok(branch.createdAt instanceof Date);
});

test("name vazio → 400; code vazio → 400", async () => {
  const svc = service();
  await assert.rejects(() => svc.create(actor(), { code: "X" }), (e: unknown) => e instanceof BranchError && e.statusCode === 400 && e.reason === "required_field");
  await assert.rejects(() => svc.create(actor(), { name: "X" }), (e: unknown) => e instanceof BranchError && e.statusCode === 400 && e.reason === "required_field");
});

test("name > 160 e code > 40 → 400 field_too_long", async () => {
  const svc = service();
  await assert.rejects(() => svc.create(actor(), { ...FILIAL_COMPLETA, name: "a".repeat(161), code: "OK" }), (e: unknown) => e instanceof BranchError && e.statusCode === 400 && e.reason === "field_too_long");
  await assert.rejects(() => svc.create(actor(), { ...FILIAL_COMPLETA, name: "OK", code: "c".repeat(41) }), (e: unknown) => e instanceof BranchError && e.statusCode === 400 && e.reason === "field_too_long");
});

test("code duplicado no mesmo tenant → 409 duplicate_code", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Uma", code: "REP" });
  await assert.rejects(() => svc.create(ctx, { ...FILIAL_COMPLETA, name: "Outra", code: "REP" }), (e: unknown) => e instanceof BranchError && e.statusCode === 409 && e.reason === "duplicate_code");
});

test("mesmo code em OUTRO tenant → 201 (unicidade composta por tenant)", async () => {
  const svc = service();
  await svc.create(actor(), { ...FILIAL_COMPLETA, name: "A", code: "MESMO" });
  const other = await svc.create(actor(), { ...FILIAL_COMPLETA, name: "B", code: "MESMO" });
  assert.equal(other.code, "MESMO");
});

test("tenant_id forjado no body é IGNORADO; vale o do ator", async () => {
  const svc = service();
  const ctx = actor();
  const forged = randomUUID();
  const branch = await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Forjada", code: "FRJ", tenant_id: forged, tenantId: forged });
  assert.equal(branch.tenantId, ctx.tenantId);
});

test("isolamento: get de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const branch = await svc.create(owner, { ...FILIAL_COMPLETA, name: "Do dono", code: "DONO" });
  await assert.rejects(() => svc.get(actor(), branch.id), (e: unknown) => e instanceof BranchError && e.statusCode === 404);
});

test("isolamento: update de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const branch = await svc.create(owner, { ...FILIAL_COMPLETA, name: "Do dono", code: "DONO" });
  await assert.rejects(() => svc.update(actor(), branch.id, { name: "invasor" }), (e: unknown) => e instanceof BranchError && e.statusCode === 404);
});

test("list NUNCA retorna filial de outro tenant (3 tenants)", async () => {
  const svc = service();
  const [a, b, c] = [actor(), actor(), actor()];
  await svc.create(a, { ...FILIAL_COMPLETA, name: "Filial A", code: "A1" });
  await svc.create(b, { ...FILIAL_COMPLETA, name: "Filial B", code: "B1" });
  await svc.create(c, { ...FILIAL_COMPLETA, name: "Filial C", code: "C1" });
  const listed = await svc.list(a, {});
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0]!.name, "Filial A");
});

test("list filtra por status e busca por name/code", async () => {
  const svc = service();
  const ctx = actor();
  const inativa = await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Filial Norte", code: "NOR" });
  await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Filial Sul", code: "SUL" });
  await svc.update(ctx, inativa.id, { status: "inactive" });
  const actives = await svc.list(ctx, { status: "active" });
  assert.equal(actives.items.length, 1);
  assert.equal(actives.items[0]!.name, "Filial Sul");
  const byName = await svc.list(ctx, { search: "norte" });
  assert.equal(byName.total, 1);
  const byCode = await svc.list(ctx, { search: "sul" });
  assert.equal(byCode.items[0]!.code, "SUL");
});

test("list pagina com limit/offset e valida filtros", async () => {
  const svc = service();
  const ctx = actor();
  await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Um", code: "P1" });
  await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Dois", code: "P2" });
  await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Tres", code: "P3" });
  const page = await svc.list(ctx, { limit: "2", offset: "1" });
  assert.equal(page.items.length, 2);
  assert.equal(page.total, 3);
  await assert.rejects(() => svc.list(ctx, { limit: "0" }), (e: unknown) => e instanceof BranchError && e.statusCode === 400);
});

test("update altera name/code e conserva o resto", async () => {
  const svc = service();
  const ctx = actor();
  const branch = await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Antiga", code: "ANT" });
  const updated = await svc.update(ctx, branch.id, { name: "Nova", code: "NOV" });
  assert.equal(updated.name, "Nova");
  assert.equal(updated.code, "NOV");
  assert.equal(updated.status, "active");
  assert.equal(updated.id, branch.id);
});

test("soft-delete via status inactive (o model não tem is_active)", async () => {
  const svc = service();
  const ctx = actor();
  const branch = await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Encerrar", code: "END" });
  const off = await svc.update(ctx, branch.id, { status: "inactive" });
  assert.equal(off.status, "inactive");
  const stillThere = await svc.get(ctx, branch.id);
  assert.equal(stillThere.status, "inactive");
  const actives = await svc.list(ctx, { status: "active" });
  assert.equal(actives.total, 0);
});

// B-LEG-M12-11 — dados cadastrais da empresa legada vivem por FILIAL (D-M02-7), não por organização.
test("duas filiais do MESMO tenant guardam perfis cadastrais independentes", async () => {
  const svc = service();
  const ctx = actor();
  const matriz = await svc.create(ctx, {
    ...FILIAL_COMPLETA,
    name: "Matriz",
    code: "MAT",
    tradeName: "Grupo Pátio Matriz",
    stateRegistration: "ISENTO",
    phone: "+55 11 0000-0000",
    postalCode: "01310-100",
    street: "Avenida Paulista",
    number: "1000",
    district: "Bela Vista",
    city: "São Paulo",
    cityIbge: "3550308",
    state: "SP",
    contactName: "Contato Matriz",
    contactEmail: "contato@matriz.invalid",
    contactPhone: "+55 11 0000-0001",
    accountantName: "Contabilidade Matriz",
    accountantEmail: "contador@matriz.invalid",
    accountantPhone: "+55 11 0000-0002",
  });
  const filial = await svc.create(ctx, {
    ...FILIAL_COMPLETA,
    name: "Filial Sul",
    code: "SUL",
    tradeName: "Pátio Sul",
    stateRegistration: "123456789",
    phone: "+55 21 0000-0000",
    postalCode: "20040-000",
    street: "Rua da Assembleia",
    number: "10",
    district: "Centro",
    city: "Rio de Janeiro",
    cityIbge: "3304557",
    state: "RJ",
    contactName: "Contato Sul",
    contactEmail: "contato@sul.invalid",
    contactPhone: "+55 21 0000-0001",
    accountantName: "Contabilidade Sul",
    accountantEmail: "contador@sul.invalid",
    accountantPhone: "+55 21 0000-0002",
  });

  const first = await svc.get(ctx, matriz.id);
  const second = await svc.get(ctx, filial.id);
  assert.equal(first.tradeName, "Grupo Pátio Matriz");
  assert.equal(second.tradeName, "Pátio Sul");
  assert.equal(first.cityIbge, "3550308");
  assert.equal(second.cityIbge, "3304557");
  assert.equal(first.contactName, "Contato Matriz");
  assert.equal(second.accountantEmail, "contador@sul.invalid");
});

test("campos cadastrais da filial validam CEP (8 dígitos), e-mail e UF", async () => {
  const svc = service();
  const ctx = actor();
  await assert.rejects(() => svc.create(ctx, { ...FILIAL_COMPLETA, name: "A", code: "A", postalCode: "123" }), (e: unknown) => e instanceof BranchError && e.statusCode === 400 && e.reason === "invalid_field");
  await assert.rejects(() => svc.create(ctx, { ...FILIAL_COMPLETA, name: "B", code: "B", contactEmail: "sem-arroba" }), (e: unknown) => e instanceof BranchError && e.statusCode === 400 && e.reason === "invalid_field");
  await assert.rejects(() => svc.create(ctx, { ...FILIAL_COMPLETA, name: "C", code: "C", state: "X1" }), (e: unknown) => e instanceof BranchError && e.statusCode === 400 && e.reason === "invalid_field");
});

test("B-LEG-M12-04: UOP exige setor e patio do mesmo recorte e a lista filtra pelo patio", async () => {
  const svc = service();
  const ctx = actor();
  const filial = await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Empresa Centro", code: "FIL-1", kind: "FILIAL" });
  const outraFilial = await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Empresa Norte", code: "FIL-2", kind: "FILIAL" });
  const setor = await svc.create(ctx, { name: "Setor Centro", code: "SET-1", kind: "SETOR", parent_branch_id: filial.id });
  const outroSetor = await svc.create(ctx, { name: "Setor Norte", code: "SET-2", kind: "SETOR", parent_branch_id: outraFilial.id });
  const yardId = randomUUID();
  getMemoryBranchRepositoryForTests().registerYardForTests(ctx.tenantId, yardId, filial.id);

  const uop = await svc.create(ctx, {
    ...FILIAL_COMPLETA,
    name: "Unidade Operacional 1",
    code: "UOP-1",
    kind: "UOP",
    parent_branch_id: setor.id,
    yard_id: yardId,
  });

  assert.equal(uop.kind, "UOP");
  assert.equal(uop.parentBranchId, setor.id);
  assert.equal(uop.yardId, yardId);
  const listed = await svc.list(ctx, { kind: "UOP", yard_id: yardId });
  assert.deepEqual(listed.items.map((item) => item.id), [uop.id]);

  await assert.rejects(
    () => svc.create(ctx, {
      name: "UOP fora do patio",
      code: "UOP-X",
      kind: "UOP",
      parent_branch_id: outroSetor.id,
      yard_id: yardId,
    }),
    (e: unknown) => e instanceof BranchError && e.statusCode === 422 && e.reason === "uop_scope_mismatch",
  );
});

test("B-LEG-M12-04: vínculos de outro tenant falham fechados", async () => {
  const svc = service();
  const owner = actor();
  const attacker = actor();
  const filial = await svc.create(owner, { ...FILIAL_COMPLETA, name: "Empresa A", code: "FIL-A", kind: "FILIAL" });
  const setor = await svc.create(owner, { name: "Setor A", code: "SET-A", kind: "SETOR", parent_branch_id: filial.id });
  const yardId = randomUUID();
  getMemoryBranchRepositoryForTests().registerYardForTests(owner.tenantId, yardId, filial.id);

  await assert.rejects(
    () => svc.create(attacker, {
      name: "UOP forjada",
      code: "UOP-F",
      kind: "UOP",
      parent_branch_id: setor.id,
      yard_id: yardId,
    }),
    (e: unknown) => e instanceof BranchError && e.statusCode === 422 && e.reason === "uop_scope_mismatch",
  );
});

test("B-LEG-M12-04: filial, setor e UOP respeitam a hierarquia tipada", async () => {
  const svc = service();
  const ctx = actor();
  const filial = await svc.create(ctx, { ...FILIAL_COMPLETA, name: "Empresa legada", code: "FIL-1", kind: "FILIAL" });
  const setor = await svc.create(ctx, {
    ...FILIAL_COMPLETA,
    name: "Setor vinculado",
    code: "SET-3",
    kind: "SETOR",
    parent_branch_id: filial.id,
  });
  assert.equal(setor.parentBranchId, filial.id);

  await assert.rejects(
    () => svc.create(ctx, { ...FILIAL_COMPLETA, name: "Filial invalida", code: "FIL-X", kind: "FILIAL", parent_branch_id: filial.id }),
    (e: unknown) => e instanceof BranchError && e.reason === "invalid_parent",
  );
});
