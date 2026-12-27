import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

// A rota grava direto no Postgres, então a cobrança de cada campo do registro de critérios é medida aqui, no serviço que ela chama.
test("F1 recusa o cadastro sem cada campo exigido e não grava nada", async () => {
  const { cadastros } = JSON.parse(readFileSync(new URL("../config/requisitos-de-criacao.json", import.meta.url), "utf8"));
  const exige: string[] = cadastros.providerConnection.exige;
  const completo = { kind: "payment", provider: "stripe", environment: "sandbox", label: "Conta" };
  assert.deepEqual([...exige].sort(), Object.keys(completo).sort());
  for (const campo of exige) {
    const repo = new MemoryProviderConnectionRepository();
    const corpo: Record<string, string> = { ...completo };
    delete corpo[campo];
    await assert.rejects(() => new ProviderConnectionService(repo).create("tenant-a", corpo as typeof completo), { status: 422 }, campo);
    assert.equal((await repo.list("tenant-a")).length, 0, campo);
  }
});

test("G1 cadastro recusa chaves no rotulo sem criar a conexao", async () => {
  const repo = new MemoryProviderConnectionRepository();
  const service = new ProviderConnectionService(repo);
  for (const secret of ["aB01_.-+/=$cdEF23456", "sk_", "rk_x", "pk_x", "whsec_x", "$aact_x", "APP_USR-x"]) {
    await assert.rejects(
      () => service.create("tenant-a", { kind: "payment", provider: "stripe", environment: "sandbox", label: "Conta (" + secret + ")" }),
      { code: "invalid_label", message: "invalid_label", status: 422 },
    );
    assert.deepEqual(await repo.list("tenant-a"), []);
  }
});
