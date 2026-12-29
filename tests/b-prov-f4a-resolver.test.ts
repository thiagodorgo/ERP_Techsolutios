import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveProviderForYard,
  type ProviderResolutionInput,
  type ProviderResolverReader,
} from "../src/modules/provider-connections/provider-resolver.js";

const request: ProviderResolutionInput = {
  tenantId: "organization",
  yardId: "yard",
  kind: "payment",
  environment: "sandbox",
};
const preferred = { id: "assigned", provider: "stripe", status: "active" };
const fallback = { id: "default", provider: "stripe", status: "active" };

function reader(overrides: Partial<ProviderResolverReader> = {}): ProviderResolverReader {
  return {
    async isYardActive() { return true; },
    async findAssignedConnection() { return preferred; },
    async findDefaultConnection() { return fallback; },
    async hasReadableCredential() { return true; },
    ...overrides,
  };
}

const hasAdapter = (provider: string) => provider === "stripe";

test("T-F4A-02 a atribuição do pátio vence o padrão", async () => {
  const resolved = await resolveProviderForYard(reader({
    async hasReadableCredential(connectionId) { return connectionId === preferred.id; },
  }), request, hasAdapter);
  assert.deepEqual(resolved, {
    connectionId: preferred.id,
    provider: "stripe",
    environment: "sandbox",
    source: "yard",
  });
});

test("T-F4A-03 sem atribuição usa o padrão da organização", async () => {
  const resolved = await resolveProviderForYard(reader({
    async findAssignedConnection() { return null; },
  }), request, hasAdapter);
  assert.deepEqual(resolved, {
    connectionId: fallback.id,
    provider: "stripe",
    environment: "sandbox",
    source: "organization_default",
  });
});

test("T-F4A-04 sem atribuição e sem padrão recusa", async () => {
  await assert.rejects(resolveProviderForYard(reader({
    async findAssignedConnection() { return null; },
    async findDefaultConnection() { return null; },
  }), request, hasAdapter), { status: 422, code: "provider_not_configured" });
});

test("T-F4A-05 atribuição aposentada recusa mesmo com padrão ativo", async () => {
  await assert.rejects(resolveProviderForYard(reader({
    async findAssignedConnection() { return { ...preferred, status: "retired" }; },
  }), request, hasAdapter), { status: 422, code: "yard_provider_not_active" });
});

test("T-F4A-06 pátio ausente ou inativo recusa antes de buscar conexão", async () => {
  const inactive = reader({
    async isYardActive() { return false; },
    async findAssignedConnection() { throw new Error("Consulta após pátio recusado"); },
  });
  for (const yardId of [null, request.yardId]) {
    await assert.rejects(resolveProviderForYard(inactive, { ...request, yardId }, hasAdapter), {
      status: 422,
      code: "yard_required",
    });
  }
});

test("T-F4A-07 adaptador indisponível e credencial ilegível recusam", async () => {
  const unreadable = reader({ async hasReadableCredential() { return false; } });
  await assert.rejects(resolveProviderForYard(unreadable, request, () => false), {
    status: 422,
    code: "adapter_unavailable",
  });
  await assert.rejects(resolveProviderForYard(unreadable, request, hasAdapter), {
    status: 422,
    code: "credential_unreadable",
  });
});
