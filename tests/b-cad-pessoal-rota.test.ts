import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createAccountRouter } from "../src/modules/account/account.routes.js";

test("PATCH pessoal exige autenticação mesmo com identificadores no corpo", async () => {
  const app = express();
  app.use(express.json(), createAccountRouter());
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/users/me/personal-data`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenantId: "outra", userId: "outra" }) });
    assert.equal(response.status, 401);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("PATCH pessoal autenticado recusa CPF inválido", async () => {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.actor = { userId: "user", tenantId: "tenant", email: "person@example.invalid", roles: [], authType: "jwt" };
    next();
  }, createAccountRouter());
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/users/me/personal-data`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ cpf: "11111111111" }) });
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error.code, "cpf_invalido");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("PATCH pessoal grava dados válidos da identidade autenticada", async () => {
  const calls: unknown[] = [];
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.actor = { userId: "user", tenantId: "tenant", email: "person@example.invalid", roles: [], authType: "jwt" };
    next();
  }, createAccountRouter(undefined, { resolvePersonalDataService: async () => ({ patch: async (actor: unknown, body: unknown) => { calls.push({ actor, body }); return { completed: true }; } }) } as never));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(`http://127.0.0.1:${address.port}/users/me/personal-data`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ cpf: "52998224725", phone: "11999999999" }) });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
