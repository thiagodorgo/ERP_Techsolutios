import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { receitaConfig } from "../src/modules/branches/branch-receita.js";

test("cofre montado compõe o Serpro sem adaptador manual e mantém segredo só no transporte", async () => {
  const folder = await mkdtemp(join(tmpdir(), "receita-cofre-"));
  const secretFile = join(folder, "credencial.json");
  await writeFile(secretFile, JSON.stringify({ consumerKey: "chave-ficticia", consumerSecret: "segredo-ficticio", extra: "não transportar" }));
  let calls = 0;
  const headers: string[] = [];
  const cfg = receitaConfig({ SERPRO_CNPJ_ENABLED: "true", SERPRO_CNPJ_BASE_URL: "https://serpro.example.invalid/v2", SERPRO_CNPJ_SECRET_FILE: secretFile }, {
    fetchImpl: async (_url, init) => {
      calls++;
      headers.push(new Headers(init?.headers).get("authorization") ?? "");
      return new Response("{}", { status: 503 });
    },
  });
  assert.equal(cfg.cnpjProvider?.ready, true);
  assert.equal(calls, 0);
  assert.deepEqual(await cfg.cnpjProvider!.lookup("11222333000181", AbortSignal.timeout(1000)), { status: 503, billed: false });
  assert.equal(calls, 1);
  assert.deepEqual(headers, ["Basic " + Buffer.from("chave-ficticia:segredo-ficticio").toString("base64")]);
  await writeFile(secretFile, "ilegível");
  assert.deepEqual(await cfg.cnpjProvider!.lookup("11222333000181", AbortSignal.timeout(1000)), { status: 503, billed: false });
  assert.equal(calls, 1, "cofre ilegível não consulta");
  await writeFile(secretFile, JSON.stringify({ consumerKey: "outra-chave", consumerSecret: "outro-segredo" }));
  assert.deepEqual(await cfg.cnpjProvider!.lookup("11222333000181", AbortSignal.timeout(1000)), { status: 503, billed: false });
  assert.equal(calls, 2);
  assert.deepEqual(headers, [
    "Basic " + Buffer.from("chave-ficticia:segredo-ficticio").toString("base64"),
    "Basic " + Buffer.from("outra-chave:outro-segredo").toString("base64"),
  ], "a segunda consulta usa a credencial rotacionada pelo cofre");
  const disabled = receitaConfig({ SERPRO_CNPJ_SECRET_FILE: secretFile }, { fetchImpl: async () => { throw new Error("não consultar"); } });
  assert.equal(disabled.cnpjProvider?.ready, false);
});
