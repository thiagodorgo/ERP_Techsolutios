import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createCashOutRouter } from "../src/modules/financial-cash-sessions/cash-out.routes.js";

const session = "9a1a2a3a-1111-4111-8111-111111111111";

test("rota isolada recusa quem não tem a chave antes de chamar o serviço", async () => {
  let calls = 0;
  const app = express();
  app.use(express.json());
  app.use(createCashOutRouter(async () => {
    calls += 1;
    throw new Error("o serviço não deve ser resolvido");
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const response = await fetch(`http://127.0.0.1:${addr.port}/yard-cash-sessions/${session}/cash-outs`, {
      method: "POST", headers: { "content-type": "application/json", "x-tenant-id": session, "x-user-id": session, "x-role": "tenant_admin", "x-permissions": "charging:settle,screen:impound_settlement" }, body: "{}",
    });
    assert.equal(response.status, 403);
    const body = await response.json() as { error?: { message?: string } };
    assert.match(body.error?.message ?? "", /charging:cash_out/);
    assert.equal(calls, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("consulta e alteração do limite recusam quem não tem autorização", async () => {
  const app = express();
  app.use(express.json());
  app.use(createCashOutRouter());
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    for (const method of ["GET", "PATCH"]) {
      const response = await fetch(`http://127.0.0.1:${addr.port}/yard-cash-sessions/cash-out-limit`, {
        method, headers: { "content-type": "application/json", "x-tenant-id": session, "x-user-id": session, "x-role": "tenant_admin", "x-permissions": "charging:settle,screen:impound_settlement" },
        ...(method === "PATCH" ? { body: JSON.stringify({ limit_cents: 100 }) } : {}),
      });
      assert.equal(response.status, 403);
      const body = await response.json() as { error?: { message?: string } };
      assert.match(body.error?.message ?? "", /charging:cash_out_approve/);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("autorização e recusa exigem chave própria de gestor", async () => {
  const app = express();
  app.use(express.json());
  app.use(createCashOutRouter());
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    for (const action of ["approve", "reject"]) {
      const response = await fetch(`http://127.0.0.1:${addr.port}/yard-cash-sessions/cash-outs/${session}/${action}`, {
        method: "POST", headers: { "content-type": "application/json", "x-tenant-id": session, "x-user-id": session, "x-role": "tenant_admin", "x-permissions": "charging:settle,screen:impound_settlement" },
        body: JSON.stringify({ reason: "Motivo" }),
      });
      assert.equal(response.status, 403);
      const body = await response.json() as { error?: { message?: string } };
      assert.match(body.error?.message ?? "", /charging:cash_out_approve/);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("lista de pendências exige a chave de gestor", async () => {
  const app = express();
  app.use(createCashOutRouter());
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const response = await fetch(`http://127.0.0.1:${addr.port}/yard-cash-sessions/cash-outs/pending`, {
      headers: { "x-tenant-id": session, "x-user-id": session, "x-role": "tenant_admin", "x-permissions": "charging:settle,screen:impound_settlement" },
    });
    assert.equal(response.status, 403);
    const body = await response.json() as { error?: { message?: string } };
    assert.match(body.error?.message ?? "", /charging:cash_out_approve/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
