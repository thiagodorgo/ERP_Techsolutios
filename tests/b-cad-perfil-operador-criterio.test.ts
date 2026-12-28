import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { InMemoryOperatorProfileRepository } from "../src/modules/operator-profiles/operator-profile.repository.js";
import { createOperatorProfileRouter } from "../src/modules/operator-profiles/operator-profile.routes.js";
import { OperatorProfileService } from "../src/modules/operator-profiles/operator-profile.service.js";

const tenantId = randomUUID();
const actorId = randomUUID();
const repository = new InMemoryOperatorProfileRepository();
const service = new OperatorProfileService(repository);
const route = "/api/v1/operator-profiles";
const fields = { full_name: "Pessoa Operadora", phone: "11999990000" };
let server: Server;
let baseUrl: string;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createOperatorProfileRouter(async () => service));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

function request(method: string, path: string, body: Record<string, unknown>) {
  return fetch(baseUrl + path, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": actorId,
      "x-role": "tenant_admin",
    },
    body: JSON.stringify(body),
  });
}

for (const field of ["user_id", "full_name", "phone"] as const) {
  test(`F13 POST sem ${field} retorna 422 e não grava perfil`, async () => {
    const userId = randomUUID();
    const response = await request("POST", route, {
      user_id: field === "user_id" ? undefined : userId,
      full_name: field === "full_name" ? undefined : fields.full_name,
      phone: field === "phone" ? undefined : fields.phone,
    });
    const body = await response.json();
    assert.equal(response.status, 422, JSON.stringify(body));
    assert.equal(body.error.code, "creation_requirement_missing");
    assert.equal(body.error.field, field);
    assert.equal(await repository.findByUserId(tenantId, userId), undefined);
  });
}

test("F13 POST com os três campos retorna 201 e grava os valores normalizados", async () => {
  const userId = randomUUID();
  const response = await request("POST", route, {
    userId,
    fullName: ` ${fields.full_name} `,
    phone: ` ${fields.phone} `,
  });
  const body = await response.json();
  assert.equal(response.status, 201, JSON.stringify(body));
  assert.equal(body.data.userId, userId);
  assert.equal(body.data.fullName, fields.full_name);
  assert.equal(body.data.phone, fields.phone);
});

test("F13 PATCH de perfil antigo continua aceitando edição sem nome e telefone", async () => {
  const legacy = await repository.create({
    tenantId,
    userId: randomUUID(),
    trackingConsent: false,
    isActive: true,
  });
  const response = await request("PATCH", `${route}/${legacy.id}`, { notes: "Cadastro antigo" });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.data.notes, "Cadastro antigo");
  assert.equal(body.data.fullName, null);
  assert.equal(body.data.phone, null);
});
