// B-AUTORIZACAO-INTERNA-DESFAZER — desfazer a autorização da saída dada por dentro, no PostgreSQL, pela rede e com SESSÃO REAL: o
// perfil, a negação individual e o alcance de cada pessoa estão gravados no banco, e a aplicação fala com ele por um papel
// NOSUPERUSER NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento. Arranjo comum em helpers/autorizacao-interna-desfazer-db.ts.
//   T-03 a história fica; T-04 ou sai autorizado, ou é desfeito (reparo); T-05 atrasado, repetido e portal.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  a,
  approve,
  authorized,
  blocked,
  call,
  CHAIN_LOCK,
  checkedLegacy,
  connectionString,
  consume,
  document,
  history,
  kinds,
  LEGACY_REASON,
  locker,
  montarSuite,
  NOTE,
  ok,
  one,
  people,
  type Person,
  processStatus,
  query,
  read,
  reason,
  release,
  type Reply,
  role,
  run,
  seen,
  snapshot,
  started,
  undo,
  undoneEvents,
  whileLocked,
} from "./helpers/autorizacao-interna-desfazer-db.js";

if (!connectionString) {
  test("B-AUTORIZACAO-INTERNA-DESFAZER db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  montarSuite();

  // ── T-03 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("a historia fica e autorizar de novo nao a muda", async () => {
    const processId = await started();
    await checkedLegacy(processId, people.supervisor);
    const expected: unknown[][] = [];
    for (const [index, who] of [people.supervisor, people.gestorUnidade, people.gestor].entries()) {
      const same = who === people.supervisor ? { same_person_reason: LEGACY_REASON } : {};
      const documentId = await document(processId);
      await ok("autoriza", approve(who, processId, { authority_reference: `OF-${index}`, authority_note: `${NOTE} ${index}`, document_id: documentId, ...same }), 200);
      const { authority_approved_at: approvedAt } = await release(processId);
      const kept = await history(processId);
      const why = `Motivo da volta ${index}`;
      await ok("desfaz", undo(who, processId, await seen(processId, { reason: why })), 200);
      const all = await history(processId);
      assert.deepEqual(all.slice(0, index), kept, "as linhas anteriores ficam iguais em todas as colunas");
      const line = all[index];
      const alone = index === 0 ? LEGACY_REASON : null;
      assert.deepEqual(
        [line.approved_by, line.approved_at, line.authority_reference, line.authority_note, line.document_id, line.same_person_reason, line.undone_by, line.reason],
        [who.userId, approvedAt, `OF-${index}`, `${NOTE} ${index}`, documentId, alone, who.userId, why]);
      expected.push([who.name, approvedAt.toISOString(), `OF-${index}`, "oficio", who.name, why, alone]);
    }
    const lines = await history(processId);
    const told = async (who: Person) => (await undoneEvents(who, processId)).map(({ approvalUndo: item }) =>
      [item.approvedByName, item.approvedAt, item.authorityReference, item.documentType, item.undoneByName, item.reason, item.samePersonReason]);
    assert.deepEqual(await told(people.supervisor2), expected);
    assert.deepEqual(await told(people.consulta), expected.map((item) => [...item.slice(0, 5), null, null]), "quem só consulta vê o ato, sem os motivos");

    await authorized(people.gestor, processId);
    assert.deepEqual(await history(processId), lines, "autorizar de novo não toca a história");
    await ok("sai", consume(processId), 200);
    // Pessoa desativada continua com o nome na história.
    await run(`UPDATE users SET status = 'inactive' WHERE id = $1::uuid`, people.gestorUnidade.userId);
    try {
      assert.deepEqual(await told(people.supervisor2), expected, "depois da saída a linha do tempo conta a mesma coisa");
    } finally {
      await run(`UPDATE users SET status = 'active' WHERE id = $1::uuid`, people.gestorUnidade.userId);
    }
    assert.deepEqual(await history(processId), lines);
    const raw = await query(`SELECT payload FROM custody_events WHERE process_id = $1::uuid AND type = 'RELEASE_APPROVAL_UNDONE' ORDER BY seq`, processId);
    assert.deepEqual(raw.map((event) => event.payload), lines.map((line) => ({ undoId: line.id, releaseId: line.release_id })), "a cadeia leva só referências");
    const verified = await ok("confere a cadeia", call(people.admin, "GET", `/impound-processes/${processId}/verify`), 200);
    assert.equal(verified.valid, true, JSON.stringify(verified));

    // Autorização de antes da regra do documento.
    const old = await started();
    await run(`UPDATE impound_releases SET status = 'AUTHORIZED', authority_approved_at = now() - interval '2 days', authority_approved_by = $2::uuid, authority_reference = 'ANTIGA' WHERE process_id = $1::uuid`,
      old, people.gestor.userId);
    await ok("quem estorna desfaz a antiga", undo(people.supervisor, old, await seen(old)), 200);
    const [oldLine] = await history(old);
    assert.deepEqual([oldLine.approved_by, oldLine.document_id, oldLine.authority_reference], [people.gestor.userId, null, "ANTIGA"]);
    const [oldEvent] = await undoneEvents(people.supervisor, old);
    assert.deepEqual([oldEvent.approvalUndo.approvedByName, oldEvent.approvalUndo.documentType], [people.gestor.name, null]);
  });

  // ── T-04 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  for (const [kindName, kind] of Object.entries(kinds).filter(([name]) => name === "reparo")) {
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

  // ── T-05 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("desfazer atrasado ou repetido nao derruba a nova", async () => {
    const processId = await started();
    await authorized(people.gestor, processId);
    const first = await seen(processId);
    await ok("desfaz", undo(people.gestor, processId, first), 200);
    const after = await snapshot();
    const replay = await ok("o mesmo pedido, sem autorização de pé", undo(people.gestor, processId, first), 200);
    assert.equal(replay.data.status, "IN_PROGRESS");
    assert.deepEqual(await snapshot(), after, "o reenvio não grava, não avisa e não audita");
    for (const changed of [{ reason: "Outro motivo qualquer" }, { approved_at: new Date(0).toISOString() }]) {
      assert.deepEqual(reason(await undo(people.gestor, processId, { ...first, ...changed })), [409, "undo_client_action_payload_mismatch"]);
    }
    const other = await started();
    await authorized(people.gestor, other);
    assert.deepEqual(reason(await undo(people.gestor, other, first)), [409, "undo_client_action_payload_mismatch"], "o mesmo id noutro processo");
    assert.deepEqual(reason(await undo(people.gestor, processId, { ...first, client_action_id: randomUUID() })), [409, "release_authority_missing"]);

    await authorized(people.gestor, processId);
    const standing = await release(processId);
    assert.deepEqual(reason(await undo(people.gestor, processId, { ...first, client_action_id: randomUUID() })), [409, "release_approval_changed"], "aba velha");
    const late = await ok("reenvio do antigo depois da nova", undo(people.gestor, processId, first), 200);
    assert.equal(late.data.status, "AUTHORIZED", "devolve a liberação como está agora");
    assert.deepEqual(await release(processId), standing, "a autorização nova fica inteira");

    for (let round = 0; round < 10; round += 1) {
      const id = await started();
      await authorized(people.supervisor, id);
      const body = await seen(id);
      const replies: Promise<Reply>[] = [];
      await whileLocked(id, async () => {
        for (const [index, who] of [people.supervisor, people.supervisor2].entries()) {
          replies.push(undo(who, id, { ...body, client_action_id: randomUUID() }));
          await blocked(index + 1, "os dois esperam");
        }
      });
      assert.deepEqual((await Promise.all(replies)).map(reason), [[200, undefined], [409, "release_authority_missing"]], `rodada ${round}`);
      assert.equal((await history(id)).length, 1);
    }

    // Portal da autoridade: o ato dela não cai por aqui; depois de desfeita a de dentro, ela pode autorizar.
    const { PrismaAuthorityReleaseApprovalRepository } = await import("../src/modules/authority/authority-release-approval.repository.js");
    const portal = new PrismaAuthorityReleaseApprovalRepository(role!.client);
    // F13 (credential_unit_not_null): credencial só nasce com unidade; a unidade sintética é dado de fixture.
    const portalUnitId = await one(
      `INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', 'Unidade sintética') RETURNING id`,
      a.tenantId);
    const credentialId = await one(
      `INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES ($1::uuid, 'Órgão', $2, 'scrypt$x', $3::uuid) RETURNING id`,
      a.tenantId, `orgao-${randomUUID().slice(0, 8)}`, portalUnitId);
    const shared = await started();
    await authorized(people.supervisor, shared);
    await ok("desfaz a de dentro", undo(people.supervisor, shared, await seen(shared)), 200);
    await portal.recordApproval({ tenantId: a.tenantId, releaseId: (await release(shared)).id, credentialId, reference: "OF-PORTAL", occurredAt: new Date() });
    const row = await release(shared);
    assert.deepEqual([row.status, row.authority_credential_id, row.authority_approved_by, row.authority_document_id], ["AUTHORIZED", credentialId, null, null]);
    assert.equal((await ok("lê", read(people.supervisor, shared), 200)).approvalUndo, null, "a do portal não é daqui");
    assert.deepEqual(reason(await undo(people.supervisor, shared, await seen(shared))), [409, "release_approved_in_portal"]);
    assert.deepEqual(await release(shared), row);
    await ok("o cartão do portal continua funcionando", call(people.supervisor, "POST", `/impound-processes/${shared}/release/revert`,
      { reason: "Ordem cancelada", reference: "OF-2", client_action_id: randomUUID() }), 200);
    assert.equal((await release(shared)).status, "REVOKED");
  });

}
