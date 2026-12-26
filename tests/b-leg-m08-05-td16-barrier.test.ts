import { strict as assert } from "node:assert";
import { test } from "node:test";
import { waitForProcessLock } from "./helpers/m0805-td16-barrier";

test("barreira ignora consulta transitória e espera trava do processo", async () => {
  const observed = [
    [{ pid: 42, query: "SELECT set_config('app.current_tenant_id', $1, true)" }],
    [{ pid: 42, query: "SELECT custody_seq_head, custody_hash_head FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE" }],
  ];
  let reads = 0;
  const result = await waitForProcessLock(async () => observed[reads++] ?? [], async () => undefined, Date.now() + 1000);
  assert.equal(reads, 2);
  assert.match(result.query, /FROM impound_processes/);
});

test("barreira rejeita término sem trava mesmo com consulta bloqueada alheia", async () => {
  await assert.rejects(
    () => waitForProcessLock(async () => [{ pid: 42, query: "INSERT INTO impound_processes VALUES (1)" }], async () => '{"row":{"sequence":2}}', Date.now() + 1000),
    /o create terminou sem esperar.*sequence/,
  );
});

test("barreira mantém teto quando não aparece a trava", async () => {
  await assert.rejects(() => waitForProcessLock(async () => [], async () => undefined, 0), /barreira não apareceu em 30 s/);
});
