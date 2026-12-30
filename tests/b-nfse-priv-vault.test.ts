import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { ClosedNfseIssuer } from "../src/modules/fiscal/nfse-issuer.port.js";
import { sealProviderCredential } from "../src/modules/provider-connections/provider-connections.vault.js";
import { readPrivateNfseCredential, createVaultPrivateNfseRuntime } from "../src/modules/fiscal/providers/private/private-nfse.vault.js";
import type { PrivateNfseBinding } from "../src/modules/fiscal/providers/private/private-nfse.contract.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const connectionId = "10000000-0000-4000-8000-000000000002";
const rowId = "10000000-0000-4000-8000-000000000003";
const secret = "synthetic-private-nfse-credential";
const key = { key: randomBytes(32), version: 1 };
const keys = { current: () => key, previous: () => null };
const binding: PrivateNfseBinding = { tenantId, issuerSettingId: "setting", providerCode: "NFEIO", environment: "sandbox", contractVersion: "nfeio-v1", credentialSecretRef: `secret://provider-connections/${connectionId}`, emitterId: "synthetic-company", active: true, route: "municipal" };
const expected = {
  where: { tenant_id: tenantId, connection_id: connectionId, kind: "api_token", revoked_at: null,
    connection: { tenant_id: tenantId, provider: "nfeio", environment: "sandbox", kind: "invoice" } },
  select: { id: true, ciphertext: true, iv: true, auth_tag: true, key_version: true },
};
function fixture(change: Record<string, unknown> = {}) {
  const sealed = sealProviderCredential(secret, key, { tenantId, connectionId, kind: "api_token", rowId });
  return { id: rowId, tenant_id: tenantId, connection_id: connectionId, kind: "api_token", revoked_at: null,
    connection: { tenant_id: tenantId, provider: "nfeio", environment: "sandbox", kind: "invoice" },
    ciphertext: sealed.ciphertext, iv: sealed.iv, auth_tag: sealed.authTag, key_version: sealed.keyVersion, ...change };
}
function memory(rows = [fixture()], fail?: Error) {
  const queries: unknown[] = [];
  const tx = { providerConnectionCredential: { async findFirst(query: typeof expected) {
    queries.push(query);
    if (fail) throw fail;
    return rows.find(row => Object.entries(query.where).every(([field, value]) => field === "connection"
      ? Object.entries(value as object).every(([k, v]) => row.connection[k as keyof typeof row.connection] === v)
      : row[field as keyof typeof row] === value)) ?? null;
  } } } as unknown as Prisma.TransactionClient;
  return { tx, queries };
}
const read = (tx: Prisma.TransactionClient, selection = binding) => readPrivateNfseCredential(tx, keys, selection, "api_token", true);

test("T-VLT-01 leitura única usa cada filtro autorizado e select mínimo", async () => {
  const m = memory();
  assert.equal((await read(m.tx)).reveal(), secret);
  assert.deepEqual(m.queries, [expected]);
});
for (const [label, change] of Object.entries({
  organization: { tenant_id: "other" }, connection: { connection_id: "other" }, kind: { kind: "webhook_secret" }, revoked: { revoked_at: new Date(0) },
  connectionOrganization: { connection: { ...fixture().connection, tenant_id: "other" } },
  provider: { connection: { ...fixture().connection, provider: "focusnfe" } },
  environment: { connection: { ...fixture().connection, environment: "production" } },
  connectionKind: { connection: { ...fixture().connection, kind: "payment" } },
})) {
  test(`T-VLT-FILTER-${label} recusa credencial fora do contexto`, async () => {
    const m = memory([fixture(change)]);
    await assert.rejects(read(m.tx), { code: "private_nfse_credential_missing" });
  });
}
test("T-VLT-02 falhas fechadas e saídas sem segredo", async () => {
  const outputs: unknown[] = [];
  const opened = await read(memory().tx);
  outputs.push(inspect(opened), String(opened));
  assert.throws(() => JSON.stringify({ dto: opened, audit: opened, snapshot: opened }), { code: "never_serialize_secret" });
  const badTag = fixture({ auth_tag: Buffer.alloc(16) });
  for (const [m, code] of [
    [memory([]), "private_nfse_credential_missing"],
    [memory([badTag]), "private_nfse_vault_unavailable"],
    [memory([fixture({ key_version: 99 })]), "private_nfse_vault_unavailable"],
    [memory([], new Error(secret)), "private_nfse_vault_unavailable"],
  ] as const) {
    await assert.rejects(read(m.tx), error => {
      assert.equal((error as { code: string }).code, code);
      outputs.push(inspect(error), JSON.stringify(error), String(error));
      return true;
    });
  }
  outputs.push(JSON.stringify(binding), JSON.stringify(expected));
  assert.equal(inspect(outputs).includes(secret), false);
});
test("T-VLT-OFF default não inicia transação, leitura nem transporte", async () => {
  let transactions = 0; let calls = 0;
  const client = { async $transaction() { transactions++; throw new Error("unexpected transaction"); } } as unknown as PrismaClient;
  const runtime = createVaultPrivateNfseRuntime({ client, keys, national: new ClosedNfseIssuer(), transport: async () => { calls++; throw new Error("unexpected transport"); } });
  await assert.rejects(runtime.assertReady(binding), { code: "nfse_dispatch_closed" });
  const m = memory();
  await assert.rejects(readPrivateNfseCredential(m.tx, keys, binding, "api_token"), { code: "private_nfse_disabled" });
  assert.equal(transactions, 0); assert.equal(calls, 0); assert.equal(m.queries.length, 0);
});
test("T-VLT-REF referência inválida fecha antes da consulta", async () => {
  const m = memory();
  for (const ref of ["secret://unknown", `secret://provider-connections/${connectionId}/suffix`, "secret://provider-connections/not-a-uuid"]) {
    await assert.rejects(read(m.tx, { ...binding, credentialSecretRef: ref }), { code: "private_nfse_credential_reference_invalid" });
  }
  assert.equal(m.queries.length, 0);
});
test("T-VLT-BRIDGE ponte usa contexto transacional e não expõe segredo nas saídas", async t => {
  const m = memory();
  const contexts: unknown[][] = []; const logs: unknown[] = []; const responses: unknown[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) t.mock.method(console, method, (...args: unknown[]) => { logs.push(args); });
  const client = { async $transaction(work: (tx: Prisma.TransactionClient) => Promise<unknown>) {
    return work({ ...m.tx, async $executeRaw(...args: unknown[]) { contexts.push(args); return 1; } } as unknown as Prisma.TransactionClient);
  } } as unknown as PrismaClient;
  const runtime = createVaultPrivateNfseRuntime({ client, keys, enabled: true, national: new ClosedNfseIssuer(), transport: async request => {
    assert.equal(request.headers.Authorization, secret);
    return { status: 200, body: { flowStatus: "IssueFailed", message: secret, token: secret } };
  } });
  await runtime.assertReady(binding);
  await assert.rejects(runtime.queryStatus({ tenantId, issuerSettingId: binding.issuerSettingId, document: "00000000000191", municipalityCode: "3550308", credentialSecretRef: binding.credentialSecretRef, providerSelection: binding }, { externalId: "synthetic-invoice" }), error => { assert.equal((error as { code: string }).code, "private_provider_secret_in_response"); responses.push(String(error), JSON.stringify(error)); return true; });
  assert.equal(contexts.length, 3);
  for (const args of contexts) assert.equal(args[1], tenantId);
  assert.equal(m.queries.length, 3);
  const outputs = { logs, responses, dto: binding, audit: { provider: binding.providerCode }, snapshot: binding };
  assert.equal(JSON.stringify(outputs).includes(secret), false);
  assert.equal(inspect(outputs).includes(secret), false);
});
test("T-MIG-ORDER migração vem após trem AF e preserva transação", () => {
  const name = "20270118140100_nfse_private_providers";
  assert.ok(name > "20270118140000_financial_title_source_installment");
  const sql = readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), "utf8");
  assert.match(sql, /^BEGIN;/); assert.match(sql, /COMMIT;\s*$/);
});
