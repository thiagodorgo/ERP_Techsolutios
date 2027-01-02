import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

import express from "express";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { PrismaOperatorProfileRepository } from "../src/modules/operator-profiles/operator-profile-prisma.repository.js";
import { InMemoryOperatorProfileRepository } from "../src/modules/operator-profiles/operator-profile.repository.js";
import { createOperatorProfileRouter } from "../src/modules/operator-profiles/operator-profile.routes.js";
import { OperatorProfileService } from "../src/modules/operator-profiles/operator-profile.service.js";

// Quem paga a remuneração escolhe o profissional pelo nome. Nada do cadastro (telefone, CNH, rastreamento) sai, nem
// na resposta nem por tentativa na busca.
const organization = randomUUID();
const repository = new InMemoryOperatorProfileRepository();
const CNH = "98765432100";
let server: Server;
let base = "";
let anaId = "";

before(async () => {
  const ana = await repository.create({
    tenantId: organization, userId: randomUUID(), fullName: "Ana Guincheira", phone: "11999990000",
    cnhNumber: CNH, cnhCategory: "D", trackingConsent: true, isActive: true,
  });
  anaId = ana.id;
  await repository.create({ tenantId: organization, userId: randomUUID(), fullName: "Bruno Guincheiro", trackingConsent: false, isActive: true });
  await repository.create({ tenantId: randomUUID(), userId: randomUUID(), fullName: "Ana de Outra Organização", trackingConsent: true, isActive: true });
  const app = express();
  app.use("/api/v1", createOperatorProfileRouter(async () => new OperatorProfileService(repository)));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/operator-profiles`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

async function read(role: string, path = "") {
  const response = await fetch(base + path, { headers: { "x-tenant-id": organization, "x-user-id": randomUUID(), "x-role": role } });
  return { status: response.status, body: (await response.json()) as any };
}

const total = async (role: string, query: string) => (await read(role, query)).body.pagination.total as number;

test("P3: o financeiro recebe só identificação, nome e situação, e só da própria organização", async () => {
  assert.ok(ROLE_PERMISSIONS.finance.includes("commissions:settle"));
  assert.ok(!ROLE_PERMISSIONS.finance.includes("operator_profiles:read"));
  const { status, body } = await read("finance");
  assert.equal(status, 200);
  assert.deepEqual(body.items.map((item: { fullName: string }) => item.fullName).sort(), ["Ana Guincheira", "Bruno Guincheiro"]);
  for (const item of body.items) assert.deepEqual(Object.keys(item).sort(), ["fullName", "id", "isActive", "userId"]);
});

test("P3: o detalhe segue recusado ao financeiro, e a lista ao estoque", async () => {
  assert.equal((await read("finance", `/${anaId}`)).status, 403);
  assert.equal((await read("inventory")).status, 403);
});

test("P3: a busca do financeiro olha só o nome; pedaço da CNH não devolve ninguém", async () => {
  assert.equal(await total("finance", "?search=ana"), 1);
  for (const piece of [CNH, "9876", "2100"]) assert.equal(await total("finance", `?search=${piece}`), 0, piece);
});

test("P3: o filtro de rastreamento não tem efeito para o financeiro", async () => {
  for (const key of ["has_consent", "hasConsent"]) {
    assert.equal(await total("finance", `?${key}=true`), 2, key);
    assert.equal(await total("finance", `?${key}=false`), 2, key);
  }
});

test("P3: quem lê o cadastro segue como antes", async () => {
  assert.equal(await total("tenant_admin", "?search=9876"), 1);
  assert.equal(await total("tenant_admin", "?has_consent=true"), 1);
  assert.equal(await total("tenant_admin", "?has_consent=false"), 1);
  const { body } = await read("tenant_admin", "?search=ana");
  assert.equal(body.items[0].phone, "11999990000");
  assert.equal(body.items[0].hasCnh, true);
});

test("P3: no banco a busca de quem não lê o cadastro também não olha a CNH", async () => {
  const wheres: any[] = [];
  const note = (result: unknown) => async ({ where }: any) => (wheres.push(where), result);
  const prismaRepository = new PrismaOperatorProfileRepository({
    operatorProfile: { findMany: note([]), count: note(0) },
    $transaction: async (work: any) => (Array.isArray(work) ? Promise.all(work) : work),
  } as never);
  const query = { tenantId: organization, search: "9876", limit: 10, offset: 0 };
  await prismaRepository.list({ ...query, searchNameOnly: true });
  assert.ok(wheres.length > 0);
  for (const where of wheres) assert.deepEqual(where.OR.map((part: object) => Object.keys(part)[0]), ["full_name"]);
  wheres.length = 0;
  await prismaRepository.list(query);
  for (const where of wheres) assert.deepEqual(where.OR.map((part: object) => Object.keys(part)[0]), ["full_name", "cnh_number"]);
});
