import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryYardService, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { toYardDto, toYardListDto } from "../src/modules/yard/yard.dto.js";
import { YardError, type YardActorContext } from "../src/modules/yard/yard.types.js";

function actor(tenantId = randomUUID()): YardActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["yard:read", "yard:create", "yard:update"] };
}

function setup() {
  resetYardRuntimeForTests();
  return createMemoryYardService();
}

const FULL = {
  name: "Pátio Fiscal",
  address: "Av. das Indústrias, 1000",
  document: "11.222.333/0001-81",
  legalName: "Pátio Sul Guarda de Veículos Ltda",
  tradeName: "Pátio Sul",
  cityIbgeCode: "3550308",
  street: "Av. das Indústrias",
  addressNumber: "1000",
  addressComplement: "Galpão 2",
  addressNeighborhood: "Distrito Industrial",
  addressCity: "São Paulo",
  addressState: "sp",
  zipCode: "01310-100",
  phone: "(11) 4004-0000",
  email: "contato@patiosul.example",
  managerName: "João Gestor",
  managerDocument: "529.982.247-25",
  bankCode: "237",
  bankAgency: "1234",
  bankAgencyDigit: "5",
  bankAccount: "123456",
  bankAccountDigit: "7",
  bankAccountType: "conta_corrente",
  latitude: -23.5505,
  longitude: -46.6333,
};

test("B-LEG-M01-10 · cria Pátio com todos os campos fiscais/bancários/contato e normaliza", async () => {
  const service = setup();
  const yard = await service.create(actor(), FULL);
  assert.equal(yard.document, "11222333000181");
  assert.equal(yard.legalName, FULL.legalName);
  assert.equal(yard.tradeName, FULL.tradeName);
  assert.equal(yard.cityIbgeCode, "3550308");
  assert.equal(yard.street, FULL.street);
  assert.equal(yard.addressNumber, "1000");
  assert.equal(yard.addressComplement, "Galpão 2");
  assert.equal(yard.addressNeighborhood, "Distrito Industrial");
  assert.equal(yard.addressCity, "São Paulo");
  assert.equal(yard.addressState, "SP");
  assert.equal(yard.zipCode, "01310100");
  assert.equal(yard.phone, "1140040000");
  assert.equal(yard.email, FULL.email);
  assert.equal(yard.managerName, FULL.managerName);
  assert.equal(yard.managerDocument, "52998224725");
  assert.equal(yard.bankCode, "237");
  assert.equal(yard.bankAgency, "1234");
  assert.equal(yard.bankAgencyDigit, "5");
  assert.equal(yard.bankAccount, "123456");
  assert.equal(yard.bankAccountDigit, "7");
  assert.equal(yard.bankAccountType, "CONTA_CORRENTE");
  assert.equal(yard.latitude, -23.5505);
  assert.equal(yard.longitude, -46.6333);
});

test("B-LEG-M01-10 · document inválido → 400 invalid_document", async () => {
  const service = setup();
  await assert.rejects(
    () => service.create(actor(), { name: "X", address: "Rua X", document: "123" }),
    (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === "invalid_document",
  );
  await assert.rejects(
    () => service.create(actor(), { name: "X", address: "Rua X", document: "111.111.111-11" }),
    (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === "invalid_document",
  );
});

test("B-LEG-M01-10 · CEP inválido → 400 invalid_zip_code", async () => {
  const service = setup();
  await assert.rejects(
    () => service.create(actor(), { name: "X", address: "Rua X", zipCode: "123" }),
    (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === "invalid_zip_code",
  );
});

test("B-LEG-M01-10 · e-mail inválido → 400 invalid_email", async () => {
  const service = setup();
  await assert.rejects(
    () => service.create(actor(), { name: "X", address: "Rua X", email: "sem-arroba" }),
    (error: unknown) => error instanceof YardError && error.statusCode === 400 && error.reason === "invalid_email",
  );
});

test("B-LEG-M01-10 · missing_fiscal lista só os incompletos", async () => {
  const service = setup();
  const tenant = actor();
  await service.create(tenant, { name: "Completo", address: "Rua X", ...FULL });
  await service.create(tenant, { name: "Incompleto", address: "Rua Y" });

  const incomplete = await service.list(tenant, { missing_fiscal: true });
  assert.equal(incomplete.total, 1);
  assert.equal(incomplete.items[0].name, "Incompleto");

  const all = await service.list(tenant, {});
  assert.equal(all.total, 2);
});

test("B-LEG-M01-10 · DTO: detalhe expõe dados sensíveis e lista NÃO", async () => {
  const service = setup();
  const yard = await service.create(actor(), FULL);
  const list = await service.list({ tenantId: yard.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["yard:read"] }, {});

  const detail = toYardDto(yard) as Record<string, unknown>;
  const row = toYardListDto(list).items[0] as Record<string, unknown>;

  assert.equal(detail.document, "11222333000181");
  assert.equal(detail.bankAccount, "123456");
  assert.equal(detail.email, FULL.email);
  assert.equal(row.document, undefined);
  assert.equal(row.bankAccount, undefined);
  assert.equal(row.email, undefined);
});

test("B-LEG-M01-10 · PATCH com null limpa campo sensível", async () => {
  const service = setup();
  const yard = await service.create(actor(), FULL);
  const updated = await service.update({ tenantId: yard.tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["yard:update"] }, yard.id, { document: null, bankAccount: null });
  assert.equal(updated.document, undefined);
  assert.equal(updated.bankAccount, undefined);
  assert.equal(updated.bankCode, "237");
});
