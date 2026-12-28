import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before, beforeEach } from "node:test";

import express from "express";

import {
  createPayoutPlatformMarginRouter,
  type PayoutPlatformMarginRouteService,
} from "../src/modules/payouts/payout-platform-margin.routes.js";

const mountPath = "/api/v1/platform/billing";
const organizationId = "00000000-0000-4000-8000-000000000001";
const ruleId = "00000000-0000-4000-8000-000000000002";
const actorId = "platform-actor";
const rulesPath = `/organizations/${organizationId}/payout-margin-rules`;
const activatePath = `${rulesPath}/${ruleId}/activate`;
const draft = { percentage: "12.345678", effective_from: "2027-01-01", reason: "Ajuste contratual" };
const confirmation = { contract_confirmed: true };
const read = "platform:billing:read";
const manage = "platform:billing:manage";

const calls: unknown[][] = [];
const rule = {
  id: ruleId,
  version: 1,
  status: "DRAFT" as const,
  percentage: draft.percentage,
  effectiveFrom: new Date("2027-01-01"),
  effectiveTo: null,
  reason: draft.reason,
  contractApprovedAt: null,
  paymentAccountRef: "internal-test-reference",
};
const approvedAt = new Date("2027-01-01T12:00:00Z");
const service: PayoutPlatformMarginRouteService = {
  async listRules(id) {
    calls.push(["list", id]);
    return [rule];
  },
  async createDraft(input) {
    calls.push(["draft", input]);
    return { ...rule, percentage: input.percentage };
  },
  async activate(input) {
    calls.push(["activate", input]);
    return { ...rule, status: "ACTIVE", contractApprovedAt: approvedAt };
  },
};

let server: Server;
let baseUrl: string;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(mountPath, createPayoutPlatformMarginRouter(service));
  server = await new Promise<Server>((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${mountPath}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

beforeEach(() => {
  calls.length = 0;
});

async function request(path: string, permission: string, body?: unknown, role = "platform_admin") {
  const response = await fetch(baseUrl + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      "x-tenant-id": "platform",
      "x-user-id": actorId,
      "x-role": role,
      "x-permissions": permission,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    payload: await response.json(),
  };
}

test("T-06 · consulta exige read de plataforma e usa a organização da rota", async () => {
  const allowed = await request(rulesPath, read);
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.payload.data, [{
    id: ruleId,
    version: 1,
    status: "DRAFT",
    percentage: "12.345678",
    effective_from: "2027-01-01T00:00:00.000Z",
    effective_to: null,
    reason: draft.reason,
    contract_approved_at: null,
  }]);
  for (const denied of [await request(rulesPath, manage), await request(rulesPath, read, undefined, "tenant_admin")]) {
    assert.equal(denied.status, 403);
    assert.equal(denied.payload.error.reason, "platform_permission_required");
  }
  assert.deepEqual(calls, [["list", organizationId]]);
});

test("T-06 · perfil só com read recebe 403 ao criar DRAFT", async () => {
  const { status, payload } = await request(rulesPath, read, draft);
  assert.equal(status, 403);
  assert.equal(payload.error.reason, "platform_permission_required");
  assert.deepEqual(calls, []);
});

test("T-06 · perfil só com read recebe 403 ao ativar", async () => {
  const { status, payload } = await request(activatePath, read, confirmation);
  assert.equal(status, 403);
  assert.equal(payload.error.reason, "platform_permission_required");
  assert.deepEqual(calls, []);
});

test("T-06 · manage cria DRAFT com percentuais exatos de 0 a 100", async () => {
  for (const [percentage, normalized] of [["0", "0.000000"], ["12.345678", "12.345678"], ["100.000000", "100.000000"]]) {
    const { status, payload } = await request(rulesPath, manage, { ...draft, percentage });
    assert.equal(status, 201, percentage);
    assert.equal(payload.data.status, "DRAFT");
    assert.equal(payload.data.percentage, normalized);
    assert.deepEqual(calls.pop(), ["draft", {
      organizationId,
      actorId,
      percentage: normalized,
      effectiveFrom: new Date("2027-01-01"),
      reason: draft.reason,
    }]);
    assert.deepEqual(calls, []);
  }
});

test("T-06 · percentual, vigência e motivo inválidos não chegam à criação", async () => {
  for (const [field, values] of [
    ["percentage", ["-0.000001", "100.000001", "0.1234567", "1e1", 12.345678, null]],
    ["effective_from", [undefined, "2027-02-29", "2027-01-01T12:00:00+99:99", "amanhã"]],
    ["reason", [undefined, "", "   ", "x".repeat(501), 123]],
  ] as const) {
    for (const value of values) {
      const { status } = await request(rulesPath, manage, { ...draft, [field]: value });
      assert.equal(status, 422, `${field}=${value}`);
    }
  }
  assert.deepEqual(calls, []);
});

test("T-06 · campos internos são recusados na criação e na ativação", async () => {
  for (const field of ["tenant_id", "organizationId", "payment_account_ref", "recipient_id", "amount_cents", "status"]) {
    for (const [path, body] of [[rulesPath, draft], [activatePath, confirmation]] as const) {
      const { status, payload } = await request(path, manage, { ...body, [field]: "internal" });
      assert.equal(status, 422, field);
      assert.equal(payload.error.reason, "invalid_request");
    }
  }
  assert.deepEqual(calls, []);
});

test("T-06 · ativação exige confirmação contratual booleana explícita", async () => {
  for (const body of [{}, { contract_confirmed: false }, { contract_confirmed: "true" }]) {
    const { status, payload } = await request(activatePath, manage, body);
    assert.equal(status, 422);
    assert.equal(payload.error.reason, "contract_approval_required");
  }
  assert.deepEqual(calls, []);

  const { status, payload } = await request(activatePath, manage, confirmation);
  assert.equal(status, 200);
  assert.equal(payload.data.status, "ACTIVE");
  assert.equal(payload.data.contract_approved_at, approvedAt.toISOString());
  assert.deepEqual(calls, [["activate", { organizationId, ruleId, actorId, contractConfirmed: true }]]);
});


test("T-06 · composição do GET devolve só a versão vigente da organização da rota", async () => {
  const { createPayoutPlatformMarginReader } = await import(
    "../src/modules/payouts/payout-platform-margin.service.js"
  );
  const asOf = new Date("2027-01-01T12:00:00Z");
  const current = {
    ...rule,
    status: "ACTIVE" as const,
    contractApprovedAt: new Date("2026-12-31T00:00:00Z"),
    effectiveTo: new Date("2027-02-01T00:00:00Z"),
  };
  const next = {
    ...current,
    id: "00000000-0000-4000-8000-000000000004",
    version: 2,
    effectiveFrom: current.effectiveTo,
    effectiveTo: null,
  };
  const reader = createPayoutPlatformMarginReader(async (id) => {
    calls.push(["repository", id]);
    return id === organizationId ? [current, next] : [];
  }, () => asOf);
  const originalUrl = baseUrl;
  const app = express();
  app.use(mountPath, createPayoutPlatformMarginRouter({
    createDraft: service.createDraft,
    activate: service.activate,
  }, reader));
  const listener = await new Promise<Server>((resolve, reject) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    instance.once("error", reject);
  });
  try {
    baseUrl = `http://127.0.0.1:${(listener.address() as AddressInfo).port}${mountPath}`;
    const selected = await request(rulesPath, read);
    assert.equal(selected.status, 200);
    assert.deepEqual(selected.payload.data.map((entry: { version: number }) => entry.version), [1]);
    const otherOrganization = "00000000-0000-4000-8000-000000000003";
    const empty = await request(`/organizations/${otherOrganization}/payout-margin-rules`, read);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.payload.data, []);
    assert.deepEqual(calls, [["repository", organizationId], ["repository", otherOrganization]]);
  } finally {
    baseUrl = originalUrl;
    await new Promise<void>((resolve, reject) => {
      listener.close((error) => error ? reject(error) : resolve());
    });
  }
});
