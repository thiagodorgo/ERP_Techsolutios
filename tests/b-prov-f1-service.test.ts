import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryProviderConnectionRepository } from "../src/modules/provider-connections/provider-connections.repository.js";
import { ProviderConnectionService } from "../src/modules/provider-connections/provider-connections.service.js";

test("F1 cadastra rascunho de provedor válido e valida tipo e rótulo", async () => {
  const repo = new MemoryProviderConnectionRepository();
  const service = new ProviderConnectionService(repo);
  const input = { kind: "payment", provider: "stripe", environment: "sandbox", label: "Conta" };
  const result = await service.create("tenant-a", input);
  assert.equal(result.status, "draft");
  assert.equal((await repo.list("tenant-a")).length, 1);
  assert.equal((await repo.list("tenant-b")).length, 0);
  await assert.rejects(() => service.create("tenant-a", { ...input, provider: "unknown" }), { code: "invalid_provider" });
  await assert.rejects(() => service.create("tenant-a", { ...input, kind: "invoice" }), { code: "provider_kind_mismatch" });
  await assert.rejects(() => service.create("tenant-a", { ...input, label: " " }), { code: "invalid_label" });
  await assert.rejects(() => service.create("tenant-a", { ...input, environment: "other" }), { code: "invalid_environment" });
  assert.equal((await repo.list("tenant-a")).length, 1);
});
