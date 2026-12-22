// B-FECHA-PATIO-RENAJUD (T-15) — apoio ao dev: uma via nova que tire o veículo do pátio e esqueça a guarda acusa aqui,
// com o arquivo e a linha. A prova da regra é o banco (RENAJUD-19, em b-fecha-patio-renajud-db.test.ts).
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { SAIDA_POR_STATUS } from "../src/modules/impound/impound-renajud.js";
import { IMPOUND_STATUSES } from "../src/modules/impound/impound.types.js";
import { analyzePhysicalExits, censusPhysicalExits } from "./helpers/physical-exit-census.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const inFunction = (body: string) => `class R { async via(tx, d, y) { ${body} } }`;
const GUARD = "await assertPhysicalExitAllowedTx(tx, d);";

test("RENAJUD-15: toda escrita que tira o veículo do pátio chama a guarda antes", () => {
  assert.deepEqual(Object.keys(SAIDA_POR_STATUS).sort(), [...IMPOUND_STATUSES].sort(), "toda situação está classificada");
  const { files, findings } = censusPhysicalExits(ROOT, SAIDA_POR_STATUS);
  assert.ok(files > 500, `o censo leu o código (${files} arquivos)`);
  assert.deepEqual(findings, [], "escrita sem a guarda");
});

test("RENAJUD-15: o censo acusa cada via errada e deixa passar as certas", () => {
  const accused: Record<string, string> = {
    "situação de saída": `await this.client.impoundProcess.update({ data: { status: "RELEASED" } });`,
    "situação que ninguém classificou": `await tx.impoundProcess.update({ data: { status: "INVENTADA" } });`,
    "pátio": `await tx.impoundProcess.updateMany({ data: compact({ yard_id: y }) });`,
    "pátio pela relação": `await tx.impoundProcess.update({ data: { yard: { connect: { id: y } } } });`,
    "dados em variável": `await tx.impoundProcess.update({ data: d });`,
    "situação em variável": `await tx.impoundProcess.update({ data: { status: d.to } });`,
    "upsert": `await tx.impoundProcess.upsert({ create: d, update: { status: "CLOSED" } });`,
    "acesso opcional e por índice": `await tx?.["impoundProcess"]?.update({ data: { status: "CLOSED" } });`,
    "SQL cru": "await tx.$executeRaw`UPDATE impound_processes SET status = ${d} WHERE id = ${y}`;",
    "SQL cru com ONLY e esquema": "await tx.$executeRawUnsafe('UPDATE ONLY public.\"impound_processes\" SET yard_id = $1');",
    "SQL cru com coluna montada": "await tx.$executeRawUnsafe(`UPDATE impound_processes SET ${d} = 1`);",
    "MERGE": "await tx.$executeRaw`MERGE INTO impound_processes p USING x ON true WHEN MATCHED THEN UPDATE SET status = 'RELEASED'`;",
    "guarda depois da escrita": `await tx.impoundProcess.update({ data: { status: "RELEASED" } }); ${GUARD}`,
    "guarda sem await": `assertPhysicalExitAllowedTx(tx, d); await tx.impoundProcess.update({ data: { status: "RELEASED" } });`,
    "guarda em outra função": `const f = async () => { ${GUARD} }; await tx.impoundProcess.update({ data: { status: "RELEASED" } });`,
  };
  for (const [label, body] of Object.entries(accused)) {
    assert.equal(analyzePhysicalExits("sintetico.ts", inFunction(body), SAIDA_POR_STATUS).length, 1, `deveria acusar: ${label}`);
  }

  const accepted: Record<string, string> = {
    "guarda antes": `${GUARD} await tx.impoundProcess.update({ data: { status: "RELEASED" } });`,
    "situação livre": `await tx.impoundProcess.update({ data: { status: "LOTTED", frozen_at: null } });`,
    "campo que não diz onde o veículo está": `await tx.impoundProcess.update({ data: { frozen_at: null } });`,
    "SQL que não toca situação nem pátio": "await tx.$executeRaw`UPDATE impound_processes SET frozen_at = now() WHERE status = 'X'`;",
    "texto que só cita o comando": `log("UPDATE impound_processes falhou; confira status e yard_id");`,
  };
  for (const [label, body] of Object.entries(accepted)) {
    assert.deepEqual(analyzePhysicalExits("sintetico.ts", inFunction(body), SAIDA_POR_STATUS), [], `não deveria acusar: ${label}`);
  }
});
