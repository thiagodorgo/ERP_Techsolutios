// B-AUTORIZACAO-INTERNA-DESFAZER — desfazer a autorização da saída dada por dentro, no PostgreSQL, pela rede e com SESSÃO REAL: o
// perfil, a negação individual e o alcance de cada pessoa estão gravados no banco, e a aplicação fala com ele por um papel
// NOSUPERUSER NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento. Arranjo comum em helpers/autorizacao-interna-desfazer-db.ts.
//   T-01 os quatro perfis desfazem o próprio ato e refazem. Os demais: -corridas-db, -historia-db e -efeitos-db.
import assert from "node:assert/strict";
import test from "node:test";

import {
  approve,
  authorized,
  connectionString,
  document,
  history,
  kinds,
  montarSuite,
  NOTE,
  number,
  ok,
  people,
  processStatus,
  query,
  read,
  reason,
  release,
  seen,
  snapshot,
  undo,
  UNDO_REASON,
} from "./helpers/autorizacao-interna-desfazer-db.js";

if (!connectionString) {
  test("B-AUTORIZACAO-INTERNA-DESFAZER db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  montarSuite();

  // ── T-01 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const key of ["supervisor", "gestorUnidade", "gestor", "admin"] as const) {
    for (const [kindName, kind] of Object.entries(kinds)) {
      test(`quem autorizou desfaz, troca o documento e o veiculo sai (${key}, ${kindName})`, async () => {
        const who = people[key];
        const processId = await kind.arrange();
        assert.equal((await ok("lê sem autorização", read(who, processId), 200)).approvalUndo, null);
        const wrong = await authorized(who, processId, { authority_note: NOTE });
        assert.deepEqual((await ok("lê", read(who, processId), 200)).approvalUndo, { allowed: true });

        const good = await seen(processId);
        const before = await snapshot();
        for (const text of [undefined, "", "   ", "ab", "... --- ...", "123", "a".repeat(501), 9]) {
          assert.deepEqual(reason(await undo(who, processId, { ...good, reason: text })), [400, "undo_reason_invalid"], String(text).slice(0, 12));
        }
        for (const approved_at of [undefined, "", "ontem", 7, null]) {
          assert.deepEqual(reason(await undo(who, processId, { ...good, approved_at })), [400, "invalid_approved_at"], String(approved_at));
        }
        for (const client_action_id of [undefined, "abc"]) assert.equal((await undo(who, processId, { ...good, client_action_id })).status, 400);
        assert.deepEqual(await snapshot(), before, "pedido incompleto não grava");

        const undone = await ok("desfaz", undo(who, processId, { ...good, reason: `  ${UNDO_REASON}  ` }), 200);
        assert.deepEqual([undone.data.status, undone.data.authorityApprovedAt, undone.data.approvedWithoutDocument], ["IN_PROGRESS", null, false]);
        const row = await release(processId);
        assert.deepEqual(
          [row.status, row.authority_approved_by, row.authority_approved_at, row.authority_reference, row.authority_note, row.authority_document_id, row.authority_same_person_reason],
          ["IN_PROGRESS", null, null, null, null, null, null]);
        const [line] = await history(processId);
        assert.deepEqual(
          [line.approved_by, line.approved_at.toISOString(), line.authority_reference, line.authority_note, line.document_id, line.undone_by, line.reason],
          [who.userId, good.approved_at, number.authority_reference, NOTE, wrong, who.userId, UNDO_REASON]);
        assert.equal(await processStatus(processId), kind.inYard, "o veículo continua onde estava");
        assert.deepEqual(reason(await kind.leave(processId)), [409, "release_authority_missing"], "sem autorização não sai");

        const right = await document(processId);
        const again = await ok("lê de novo", read(who, processId), 200);
        assert.equal(again.approvalUndo, null);
        assert.deepEqual(again.approval.documents.map((item: any) => item.id).sort(), [wrong, right].sort(), "o documento desfeito pode ser escolhido outra vez");
        await ok("autoriza com o certo", approve(who, processId, { ...number, document_id: right }), 200);
        await ok("e o veículo sai", kind.leave(processId), 200);
        assert.equal(await processStatus(processId), kind.out);

        const [audit, ...others] = await query(`SELECT * FROM audit_logs WHERE action = 'release.internal_approval_undone' AND entity_id = $1`, row.id);
        assert.equal(others.length, 0);
        assert.equal(audit.metadata.ownAct, true);
        assert.match(JSON.stringify(audit), /critical/);
        assert.equal(/OF-123|outro veículo|Observação/.test(JSON.stringify(audit)), false, "a auditoria não leva motivo, número nem nota");
      });
    }
  }

}
