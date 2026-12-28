// B-AUTORIZACAO-INTERNA-DESFAZER — desfazer a autorização da saída dada por dentro, no PostgreSQL, pela rede e com SESSÃO REAL: o
// perfil, a negação individual e o alcance de cada pessoa estão gravados no banco, e a aplicação fala com ele por um papel
// NOSUPERUSER NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento. Arranjo comum em helpers/autorizacao-interna-desfazer-db.ts.
//   T-04 ou sai autorizado, ou é desfeito: saída definitiva, saída para outro destino e depois da saída.
import assert from "node:assert/strict";
import test from "node:test";

import {
  authorized,
  blocked,
  call,
  CHAIN_LOCK,
  connectionString,
  consume,
  document,
  history,
  kinds,
  locker,
  montarSuite,
  ok,
  people,
  processStatus,
  read,
  reason,
  release,
  repairReady,
  repairStep,
  type Reply,
  run,
  seen,
  snapshot,
  started,
  undo,
  whileLocked,
} from "./helpers/autorizacao-interna-desfazer-db.js";

if (!connectionString) {
  test("B-AUTORIZACAO-INTERNA-DESFAZER db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  montarSuite();

  // ── T-04 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const [kindName, kind] of Object.entries(kinds).filter(([name]) => name !== "reparo")) {
    test(`ou sai autorizado, ou e desfeito (corrida, ${kindName})`, async () => {
      const outcomes = { left: 0, undone: 0 };
      for (let round = 0; round < 20; round += 1) {
        const processId = await kind.arrange();
        await authorized(people.supervisor, processId);
        const body = await seen(processId);
        const replies: Partial<Record<"undo" | "leave", Promise<Reply>>> = {};
        const order = round % 2 === 0 ? (["leave", "undo"] as const) : (["undo", "leave"] as const);
        // Segura a LIBERAÇÃO: o primeiro já está com a trava do processo e para nela; o segundo espera o processo. Segurar o
        // processo não serviria para a saída definitiva, que o trava e solta antes, ao conferir a cobrança do guincho.
        await locker.$transaction(async (tx: any) => {
          await tx.$queryRawUnsafe(`SELECT id FROM impound_releases WHERE process_id = $1::uuid FOR UPDATE`, processId);
          for (const [index, step] of order.entries()) {
            replies[step] = step === "undo" ? undo(people.supervisor, processId, body) : kind.leave(processId);
            await blocked(1, `rodada ${round}: ${step}`, index === 0 ? "FROM impound_releases" : CHAIN_LOCK);
          }
        }, { maxWait: 60_000, timeout: 60_000 });
        const [undone, left] = [await replies.undo!, await replies.leave!];
        const state = { status: await processStatus(processId), approved: (await release(processId)).authority_approved_at !== null, undos: (await history(processId)).length };
        if (state.status === kind.out) {
          assert.deepEqual([left.status, undone.status, state.approved, state.undos], [200, 409, true, 0], `rodada ${round}: saiu autorizado`);
          outcomes.left += 1;
        } else {
          assert.deepEqual(
            [undone.status, reason(left), state], [200, [409, "release_authority_missing"], { status: kind.inYard, approved: false, undos: 1 }], `rodada ${round}: desfeito`);
          outcomes.undone += 1;
        }
      }
      assert.deepEqual(outcomes, { left: 10, undone: 10 }, "as duas ordens aconteceram de verdade");
    });
  }

  // A saída para outro destino trava o mesmo processo e leva o documento dela: o que ela exige não depende da liberação.
  test("ou sai autorizado, ou e desfeito (corrida com a saida para outro destino)", async () => {
    const outcomes = { exitFirst: 0, undoFirst: 0 };
    for (let round = 0; round < 10; round += 1) {
      const processId = await repairReady();
      await authorized(people.supervisor, processId);
      const own = await document(processId);
      const body = await seen(processId);
      const exit = () => call(people.supervisor, "POST", `/impound-processes/${processId}/exits`, {
        destination_type: "AUTHORITY", destination_ref: "Órgão", exit_at: new Date().toISOString(), reason: "Entrega ao órgão",
        document_id: own, document_kind: "RELEASE_DOCUMENT", authority_reference: "OF-SAIDA",
      });
      let undoing!: Promise<Reply>;
      let leaving!: Promise<Reply>;
      const steps = [async () => void (undoing = undo(people.supervisor, processId, body)), async () => void (leaving = exit())];
      if (round % 2 === 1) steps.reverse();
      await whileLocked(processId, async () => {
        for (const [index, step] of steps.entries()) {
          await step();
          await blocked(index + 1, `rodada ${round}`);
        }
      });
      const [undone, left] = [await undoing, await leaving];
      assert.ok(left.status < 300, `rodada ${round}: ${JSON.stringify(left.body)}`);
      assert.equal(await processStatus(processId), "TRANSFERRED_OUT");
      const [lines, row] = [await history(processId), await release(processId)];
      if (undone.status === 200) {
        assert.deepEqual([lines.length, row.authority_approved_at], [1, null], `rodada ${round}: desfeito antes de sair`);
        outcomes.undoFirst += 1;
      } else {
        assert.deepEqual([reason(undone), lines.length, row.status], [[409, "vehicle_already_left"], 0, "AUTHORIZED"], `rodada ${round}: saiu antes`);
        outcomes.exitFirst += 1;
      }
    }
    assert.deepEqual(outcomes, { exitFirst: 5, undoFirst: 5 }, "as duas ordens aconteceram de verdade");
  });

  test("ou sai autorizado, ou e desfeito (depois da saida, bloqueio e anulado)", async () => {
    const refused = async (processId: string, code: string, label: string) => {
      const body = await seen(processId);
      const before = await snapshot();
      assert.deepEqual(reason(await undo(people.supervisor, processId, body)), [409, code], label);
      assert.deepEqual(await snapshot(), before, label);
    };
    const out = await started();
    await authorized(people.supervisor, out);
    await ok("sai", consume(out), 200);
    await refused(out, "release_not_active", "depois da saída definitiva");

    const repair = await repairReady();
    await authorized(people.supervisor, repair);
    await ok("sai para reparo", repairStep(repair), 200);
    assert.deepEqual((await ok("lê", read(people.supervisor, repair), 200)).approvalUndo, { allowed: false }, "com o veículo fora a tela não oferece");
    await refused(repair, "vehicle_already_left", "no reparo");
    await ok("volta", call(people.liberacao, "POST", `/impound-processes/${repair}/release/for-repair/return`, {}), 200);
    await refused(repair, "release_not_active", "depois de voltar do reparo");

    for (const status of ["JUDICIAL_HOLD", "CANCELLED"]) {
      for (const kind of Object.values(kinds)) {
        const held = await kind.arrange();
        await authorized(people.supervisor, held);
        await run(`UPDATE impound_processes SET status = $2 WHERE id = $1::uuid`, held, status);
        await refused(held, "release_not_active", status);
      }
    }
  });

}
