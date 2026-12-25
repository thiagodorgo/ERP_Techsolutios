import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before, beforeEach } from "node:test";

// Fixa a persistência em memória ANTES de qualquer import de módulo do app: `config/env.ts` congela o
// snapshot de env no 1º import (mesmo padrão de tests/b-leg-m10-01a-mobile-access.test.ts).
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

import { getMemorySupplierRepositoryForTests } from "../src/modules/suppliers/supplier.service.js";
import {
  getMemoryProviderVehicleRepositoryForTests,
  getMemoryTowDriverRepositoryForTests,
  resetTowRuntimeForTests,
} from "../src/modules/tow-drivers/tow-driver.service.js";
import { buildMobileAccess, MOBILE_TOW_APP_PERMISSION } from "../src/modules/mobile/mobile-access.js";
import {
  MOBILE_TOW_DRIVER_AMBIGUOUS_REASON,
  MOBILE_TOW_DRIVER_NOT_LINKED_REASON,
  resolveMobileTowAccess,
  type MobileTowDeps,
} from "../src/modules/mobile/mobile-tow-access.js";
import { resolveTowAccessForActor } from "../src/modules/mobile/mobile.routes.js";
import { abrirArnesDoGate, TODOS_OS_MODULOS, type ArnesDoGate } from "./helpers/san3-18-gate.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M10-01p (parte `access.tow`) — o bootstrap devolve o vínculo do guincheiro (driver/provider/
// vehicle) dentro de `access.tow`, allowlist §2.8, org-bound e fail-closed (§01p.B + Emenda 2/3).
//
//   T-P1   1 vínculo ativo → forma EXATA do 01p.B + allowlist (sem CPF/telefone/e-mail/documento);
//   T-P1b  0 vínculo → tow null + reason "tow_driver_not_linked" (allowed continua true);
//   T-P1c  vínculo sem supplierId/usualVehicleId → driver presente, provider/vehicle null;
//   T-P1d  sem `mobile:tow:access` → tow null, reason "profile_without_tow_app" e ZERO leitores ([EM2-A2]);
//   T-P1e  fullName ausente → driver.name null, sem omitir a chave ([EM2-A6]);
//   T-P2   2 vínculos ativos (fake) → tow null + "tow_driver_ambiguous" (defesa pura, [EM2-A3]);
//   T-P3   entidade marcada com outra organização nunca atravessa a allowlist ([EM2-A4] MT-3).
// -----------------------------------------------------------------------------------------------

let arnes: ArnesDoGate;

before(async () => {
  arnes = await abrirArnesDoGate();
});

beforeEach(() => {
  resetTowRuntimeForTests();
  getMemorySupplierRepositoryForTests().reset();
});

after(async () => {
  await arnes?.fechar();
});

async function bootstrapUsuario(orgId: string, usuario: { id: string; email: string }, papel: string) {
  const token = await arnes.token({ tenantId: orgId, userId: usuario.id, email: usuario.email, roles: [papel] });
  const resposta = await arnes.chamar("GET", "/api/v1/mobile/bootstrap", { token });
  return { status: resposta.status, reason: resposta.reason, data: resposta.body?.data };
}

test("T-P1 — guincheiro com 1 vínculo ativo recebe access.tow na forma do 01p.B, allowlist §2.8", async () => {
  const org = arnes.criarOrganizacao(TODOS_OS_MODULOS, "M10-01p T-P1");
  const usuario = arnes.criarUsuario(org.id, ["field_technician"]);
  const prestador = await getMemorySupplierRepositoryForTests().create({
    tenantId: org.id, name: "Guincho Central", status: "active",
  });
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const pato = await getMemoryYardRepositoryForTests().createYard({
    tenantId: org.id, branchId: randomUUID(), name: "Pátio T-P1", address: "sint",
  });
  // O repositório recorta por alcance do autor: o arranjo semeia como administrador da organização.
  const autor = randomUUID();
  getMemorySupplierRepositoryForTests().accessDirectory.grant(org.id, autor, { type: "ORGANIZATION", resourceId: null });
  const viatura = await getMemoryProviderVehicleRepositoryForTests().create({
    actorUserId: autor, tenantId: org.id, supplierId: prestador.id, plate: "ABC1D23", kind: "PLATAFORMA_HIDRAULICA",
    yardId: pato.id, authorizedUntil: new Date("2099-12-31"),
  });
  const motorista = await getMemoryTowDriverRepositoryForTests().create({
    tenantId: org.id, userId: usuario.id, supplierId: prestador.id, usualVehicleId: viatura.id, fullName: "Ana Guincheira",
  });

  const { status, reason, data } = await bootstrapUsuario(org.id, usuario, "field_technician");

  assert.equal(status, 200, `→ ${status} ${reason}`);
  const access = data.access;
  assert.equal(access.channel.tow_app.allowed, true);
  assert.equal(access.channel.tow_app.reason, null);
  assert.deepEqual(access.tow, {
    driver: { id: motorista.id, name: "Ana Guincheira" },
    provider: { id: prestador.id, name: "Guincho Central" },
    vehicle: { id: viatura.id, plate: "ABC1D23", kind: "PLATAFORMA_HIDRAULICA" },
  });
  assert.deepEqual(Object.keys(access.tow).sort(), ["driver", "provider", "vehicle"]);
  assert.deepEqual(Object.keys(access.tow.driver).sort(), ["id", "name"]);
  assert.deepEqual(Object.keys(access.tow.provider).sort(), ["id", "name"]);
  assert.deepEqual(Object.keys(access.tow.vehicle).sort(), ["id", "kind", "plate"]);

  const serializado = JSON.stringify(access.tow).toLowerCase();
  for (const vetado of ["cpf", "telefone", "phone", "email", "document", "tenant_id", "token", "secret", "password"]) {
    assert.equal(serializado.includes(vetado), false, `§2.8: access.tow não pode trazer "${vetado}"`);
  }
});

test("T-P1b — sem vínculo ativo → tow null e reason tow_driver_not_linked (allowed continua true)", async () => {
  const org = arnes.criarOrganizacao(TODOS_OS_MODULOS, "M10-01p T-P1b");
  const usuario = arnes.criarUsuario(org.id, ["field_technician"]);

  const { status, reason, data } = await bootstrapUsuario(org.id, usuario, "field_technician");

  assert.equal(status, 200, `→ ${status} ${reason}`);
  assert.equal(data.access.tow, null);
  assert.equal(data.access.channel.tow_app.allowed, true);
  assert.equal(data.access.channel.tow_app.reason, MOBILE_TOW_DRIVER_NOT_LINKED_REASON);
});

test("T-P1c — vínculo sem usualVehicleId nem supplierId → driver presente, provider e vehicle null", async () => {
  const org = arnes.criarOrganizacao(TODOS_OS_MODULOS, "M10-01p T-P1c");
  const usuario = arnes.criarUsuario(org.id, ["field_technician"]);
  const motorista = await getMemoryTowDriverRepositoryForTests().create({
    tenantId: org.id, userId: usuario.id, fullName: "Sem Prestador",
  });

  const { status, reason, data } = await bootstrapUsuario(org.id, usuario, "field_technician");

  assert.equal(status, 200, `→ ${status} ${reason}`);
  assert.deepEqual(data.access.tow, {
    driver: { id: motorista.id, name: "Sem Prestador" },
    provider: null,
    vehicle: null,
  });
});

test("T-P1d — sem canal o resolvedor não lê nada: tow null, perfil sem app e zero leitores ([EM2-A2])", async () => {
  let chamadas = 0;
  const deps: MobileTowDeps = {
    findActiveDrivers: async () => {
      chamadas += 1;
      return [{ id: "d1", tenantId: "t1", fullName: "X" }];
    },
    findSupplier: async () => {
      chamadas += 1;
      return { id: "s1", tenantId: "t1", name: "S" };
    },
    findVehicle: async () => {
      chamadas += 1;
      return { id: "v1", tenantId: "t1", plate: "P", kind: "K" };
    },
  };

  const resultado = await resolveTowAccessForActor(
    { permissions: [], tenantId: "t1", userId: "u1" },
    deps,
  );

  assert.equal(resultado, null, "sem canal o cabo-de-leitura devolve null");
  assert.equal(chamadas, 0, "nenhum leitor (motorista/prestador/viatura) pode ser chamado sem o canal");

  const access = buildMobileAccess([], resultado);
  assert.equal(access.tow, null);
  assert.equal(access.channel.tow_app.allowed, false);
  assert.equal(access.channel.tow_app.reason, "profile_without_tow_app");
  assert.deepEqual(access.screens, []);
  assert.equal(access.home, null);
});

test("T-P1e — fullName ausente → driver.name null, sem omitir a chave ([EM2-A6])", async () => {
  const resultado = await resolveMobileTowAccess(
    { tenantId: "t1", userId: "u1" },
    {
      findActiveDrivers: async () => [{ id: "d1", tenantId: "t1" }],
      findSupplier: async () => undefined,
      findVehicle: async () => undefined,
    },
  );

  if (resultado.kind !== "linked") {
    assert.fail(`esperava linked, veio ${String(resultado.kind)}`);
  }
  assert.deepEqual(resultado.driver, { id: "d1", name: null });
  assert.equal(Object.prototype.hasOwnProperty.call(resultado.driver, "name"), true, "a chave name existe mesmo nula");
});

test("T-P2 — dois vínculos ativos injetados → tow null e tow_driver_ambiguous (defesa pura)", async () => {
  const resultado = await resolveMobileTowAccess(
    { tenantId: "t1", userId: "u1" },
    {
      findActiveDrivers: async () => [
        { id: "d1", tenantId: "t1", fullName: "A" },
        { id: "d2", tenantId: "t1", fullName: "B" },
      ],
      findSupplier: async () => undefined,
      findVehicle: async () => undefined,
    },
  );

  assert.deepEqual(resultado, { kind: "ambiguous" });
  assert.equal(MOBILE_TOW_DRIVER_AMBIGUOUS_REASON, "tow_driver_ambiguous");

  const access = buildMobileAccess([MOBILE_TOW_APP_PERMISSION], resultado);
  assert.equal(access.tow, null);
  assert.equal(access.channel.tow_app.allowed, true);
  assert.equal(access.channel.tow_app.reason, "tow_driver_ambiguous");
});

test("T-P3 — motorista, prestador ou viatura de outra organização nunca atravessa a allowlist", async () => {
  // Motorista de outra organização → o filtro o descarta: not_linked.
  const estrangeiro = await resolveMobileTowAccess(
    { tenantId: "t1", userId: "u1" },
    {
      findActiveDrivers: async () => [{ id: "d1", tenantId: "t2", fullName: "Motorista Externo" }],
      findSupplier: async () => undefined,
      findVehicle: async () => undefined,
    },
  );
  assert.deepEqual(estrangeiro, { kind: "not_linked" });

  // Motorista da org certa, mas prestador E viatura de outra organização → campos null, nunca o dado.
  const comFilhosExternos = await resolveMobileTowAccess(
    { tenantId: "t1", userId: "u1" },
    {
      findActiveDrivers: async () => [{ id: "d1", tenantId: "t1", supplierId: "s1", usualVehicleId: "v1" }],
      findSupplier: async () => ({ id: "s1", tenantId: "t2", name: "Prestador Externo" }),
      findVehicle: async () => ({ id: "v1", tenantId: "t2", plate: "XYZ-0000", kind: "RAMPA" }),
    },
  );

  if (comFilhosExternos.kind !== "linked") {
    assert.fail(`esperava linked, veio ${String(comFilhosExternos.kind)}`);
  }
  assert.deepEqual(comFilhosExternos.driver, { id: "d1", name: null });
  assert.equal(comFilhosExternos.provider, null, "prestador de outra org nunca aparece");
  assert.equal(comFilhosExternos.vehicle, null, "viatura de outra org nunca aparece");
});