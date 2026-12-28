// B-AUTORIZACAO-INTERNA-DESFAZER — desfazer a autorização da saída dada por dentro, no PostgreSQL, pela rede e com SESSÃO REAL: o
// perfil, a negação individual e o alcance de cada pessoa estão gravados no banco, e a aplicação fala com ele por um papel
// NOSUPERUSER NOBYPASSRLS. Banco descartável: `migrate deploy` + provisionamento. Arranjo comum em helpers/autorizacao-interna-desfazer-db.ts.
//   T-02 outra pessoa só com a permissão e o pátio; T-06 dinheiro igual; T-07 o documento; T-08 os avisos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  a,
  approve,
  approvers,
  authorized,
  blocked,
  call,
  checkedLegacy,
  connectionString,
  consume,
  document,
  history,
  kinds,
  LEGACY_REASON,
  montarSuite,
  ok,
  one,
  openServer,
  people,
  person,
  type Person,
  query,
  read,
  reason,
  release,
  type Reply,
  run,
  seen,
  setReach,
  snapshot,
  started,
  tokenOf,
  undo,
  whileLocked,
} from "./helpers/autorizacao-interna-desfazer-db.js";

if (!connectionString) {
  test("B-AUTORIZACAO-INTERNA-DESFAZER db exige DATABASE_URL", { skip: "backend-postgres fornece o PostgreSQL (com CREATE DATABASE)" });
} else {
  montarSuite();

  // ── T-02 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("outra pessoa so com a permissao e o patio", async () => {
    const processId = await started();
    await authorized(people.supervisor, processId);
    const body = await seen(processId);
    const keys = (await query<{ key: string }>(`SELECT key FROM roles WHERE tenant_id IS NULL ORDER BY key`)).map((row) => row.key);
    // Escritas à mão: perfil novo que passe a desfazer o ato de outra pessoa tem de passar por aqui.
    const undoesAny = ["legacy_unit_authority_manager", "legacy_unit_manager", "legacy_yard_supervisor"];
    const onlyOwn = ["manager", "super_admin", "tenant_admin"];
    for (const key of [...undoesAny, ...onlyOwn, "legacy_complement_revert_release"]) assert.ok(keys.includes(key), key);
    const holders = await query<{ key: string }>(
      `SELECT r.key FROM roles r WHERE r.tenant_id IS NULL AND (SELECT count(*) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
        WHERE rp.role_id = r.id AND p.key IN ('release:revert', 'impound:transition')) = 2 ORDER BY 1`);
    assert.deepEqual(holders.map((row) => row.key), undoesAny, "só estes perfis têm as duas chaves");

    const before = await snapshot();
    for (const [index, key] of keys.filter((candidate) => !undoesAny.includes(candidate)).entries()) {
      if (index % 5 === 0) await openServer();
      const reply = await undo(await person(a, `Papel ${key}`, [key]), processId, body);
      assert.equal(reply.status, 403, key);
      if (onlyOwn.includes(key)) assert.equal(reply.body.error.reason, "release_undo_not_allowed", key);
    }
    for (const who of [people.gestor, people.admin]) {
      assert.deepEqual((await ok("a leitura diz o mesmo", read(who, processId), 200)).approvalUndo, { allowed: false }, who.name);
    }
    // Supervisor com "estornar" negada a ele: segue autorizando, mas não desfaz o ato de outro.
    assert.deepEqual(reason(await undo(people.negado, processId, body)), [403, "release_undo_not_allowed"]);
    assert.deepEqual((await ok("lê", read(people.negado, processId), 200)).approvalUndo, { allowed: false });

    const unknown = await undo(people.supervisor, randomUUID(), body);
    assert.deepEqual(reason(unknown), [404, "process_not_found"]);
    for (const key of ["supervisorY", "porAutoridade", "supervisorB"] as const) assert.deepEqual(await undo(people[key], processId, body), unknown, key);
    assert.deepEqual((await ok("por autoridade ainda lê", read(people.porAutoridade, processId), 200)).approvalUndo, { allowed: false });
    assert.deepEqual(await snapshot(), before, "nenhuma recusa grava");

    // O alcance muda depois do portão da rota e antes da trava: vale o que está gravado na hora de desfazer.
    await openServer();
    const moved = await person(a, "Mudou de pátio", ["legacy_yard_supervisor"], { yard: a.yardX });
    await tokenOf(moved);
    let pending!: Promise<Reply>;
    await whileLocked(processId, async (tx) => {
      pending = undo(moved, processId, body);
      await blocked(1, "o desfazer espera o processo");
      await setReach(a.tenantId, moved.userId, { yard: a.yardY }, tx);
    });
    assert.deepEqual(await pending, unknown, "acesso trocado no meio");
    assert.deepEqual(await history(processId), []);

    // Quem autorizou e perdeu a permissão não desfaz mais; e as duas chaves bastam a quem não é o autor, no próprio pátio.
    const former = await person(a, "Perdeu a chave", ["manager"]);
    const lost = await started();
    await authorized(former, lost);
    await run(
      `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
       SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = 'release:approve'`,
      a.tenantId, former.userId);
    assert.equal((await undo(former, lost, await seen(lost))).status, 403);
    const authorityManager = await person(a, "Gestor de autoridade", ["legacy_unit_authority_manager"], { yard: a.yardX });
    const complemented = await person(a, "Leitura com estorno", ["viewer", "legacy_complement_revert_release"], { yard: a.yardX });
    assert.equal((await undo(complemented, lost, await seen(lost))).status, 403, "estornar sem mover a custódia não basta");
    assert.deepEqual((await ok("lê", read(authorityManager, lost), 200)).approvalUndo, { allowed: true });
    await ok("outra pessoa com as duas chaves", undo(authorityManager, lost, await seen(lost)), 200);
    const [line] = await history(lost);
    assert.deepEqual([line.approved_by, line.undone_by], [former.userId, authorityManager.userId]);
    const [audit] = await query(`SELECT metadata FROM audit_logs WHERE action = 'release.internal_approval_undone' AND entity_id = $1`, line.release_id);
    assert.equal(audit.metadata.ownAct, false);
  });

  // ── T-06 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("dinheiro, nota e dossie ficam iguais", async () => {
    const user = people.supervisor.userId;
    const classification = await one(
      `INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld, is_cte, status, approved_by, approved_at, created_by, updated_by)
       VALUES ($1::uuid, '06.04', 'Estadia e remoção', false, false, 'ACTIVE', $2::uuid, now(), $2::uuid, $2::uuid) RETURNING id`, a.tenantId, user);
    const taxRule = await one(
      `INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status, approved_by, approved_at, created_by)
       VALUES ($1::uuid, $3::uuid, 'YARD', 'MUNICIPAL', 'ISS', 5, '1', 'ACTIVE', $2::uuid, now(), $2::uuid) RETURNING id`, a.tenantId, user, a.yardX);
    const issuer = await one(
      `INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by)
       VALUES ($1::uuid, 'TENANT', '12345678000190', '3550308', 'secret://fiscal/desfazer-db', 'ACTIVE', $2::uuid, now(), $2::uuid) RETURNING id`, a.tenantId, user);
    for (const kind of Object.values(kinds)) {
      const processId = await kind.arrange();
      await authorized(people.supervisor, processId);
      const charge = await one(`SELECT id FROM process_charges WHERE process_id = $1::uuid LIMIT 1`, processId);
      await run(
        `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount, currency, recipient_role, recipient_snapshot,
           classification_id, tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NFSE', 'CONFIRMED', 150, 'BRL', 'OWNER', $10::jsonb, $5::uuid, $6::uuid, $7::uuid,
           '{"serviceCode":"06.04"}'::jsonb, $8::uuid, $9, repeat('d', 64), 'PENDING', $8::uuid, $8::uuid)`,
        a.tenantId, processId, charge, a.yardX, classification, taxRule, issuer, user, `ca-${randomUUID()}`, JSON.stringify({ name: "Dono" }));
      const money = async () => (await query(
        `SELECT (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM process_charges c WHERE c.process_id = p.id) AS charges,
                (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM impound_daily_suspensions s WHERE s.process_id = p.id) AS suspensions,
                (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM fiscal_documents f WHERE f.process_id = p.id) AS notes,
                (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM release_requirement_checks k JOIN impound_releases r ON r.id = k.release_id WHERE r.process_id = p.id) AS checks,
                (SELECT jsonb_agg(to_jsonb(r) - 'status' - 'authority_approved_by' - 'authority_approved_at' - 'authority_reference' - 'authority_note'
                         - 'authority_document_id' - 'authority_same_person_reason' - 'updated_at' - 'updated_by' ORDER BY r.id)
                   FROM impound_releases r WHERE r.process_id = p.id) AS dossier,
                to_jsonb(p) - 'custody_seq_head' - 'custody_hash_head' - 'updated_at' AS process
           FROM impound_processes p WHERE p.id = $1::uuid`, processId))[0];
      const before = await money();
      assert.equal(before.notes.length, 1);
      assert.equal(before.dossier.length, 1);
      await ok("com nota emitida também se desfaz", undo(people.supervisor, processId, await seen(processId)), 200);
      assert.deepEqual(await money(), before);
      await authorized(people.gestor, processId);
      assert.deepEqual(await money(), before, "nem ao autorizar de novo");
    }
  });

  // ── T-07 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("o documento da autorizacao desfeita fica e serve de novo", async () => {
    const erase = (who: Person, id: string) => call(who, "DELETE", `/attachments/${id}`);
    const processId = await started();
    const used = await authorized(people.supervisor, processId);
    const never = await document(processId);
    await ok("desfaz", undo(people.supervisor, processId, await seen(processId)), 200);
    const before = await snapshot();
    for (const who of Object.values(approvers())) assert.deepEqual(reason(await erase(who, used)), [409, "attachment_supports_release"], who.name);
    assert.deepEqual(await snapshot(), before);
    await ok("o que nunca foi usado se apaga", erase(people.supervisor, never), 204);
    await ok("o mesmo documento autoriza de novo", approve(people.gestor, processId, { authority_reference: "OF-CERTO", document_id: used }), 200);
    assert.equal((await ok("sai", consume(processId), 200)).data.status, "COMPLETED");
    assert.deepEqual(reason(await erase(people.supervisor, used)), [409, "attachment_supports_release"]);

    // Desfazer e apagar ao mesmo tempo: o documento nunca some.
    for (let round = 0; round < 6; round += 1) {
      const id = await started();
      const documentId = await authorized(people.supervisor, id);
      const body = await seen(id);
      let replies!: Promise<Reply>[];
      await whileLocked(id, async () => {
        const undoing = undo(people.supervisor, id, body);
        await blocked(1, "o desfazer espera");
        replies = [undoing, erase(people.supervisor2, documentId)];
      });
      const [undone, erased] = await Promise.all(replies);
      assert.deepEqual([undone!.status, reason(erased!)], [200, [409, "attachment_supports_release"]], `rodada ${round}`);
    }
  });

  // ── T-08 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  test("os outros do patio sao avisados uma vez", async () => {
    const noticesOf = (releaseId: string, type: string) => query(
      `SELECT recipient_user_id::text AS id, message, action_url, metadata::text AS metadata FROM notifications WHERE source_id = $1 AND type = $2 ORDER BY 1`, releaseId, type);
    const processId = await started();
    await authorized(people.supervisor, processId);
    const body = await seen(processId);
    await ok("desfaz", undo(people.supervisor, processId, body), 200);
    const { id: releaseId } = await release(processId);
    const sent = await noticesOf(releaseId, "release.approval_undone");
    const ids = sent.map((notice) => notice.id);
    assert.equal(new Set(ids).size, ids.length, "um aviso por pessoa");
    for (const who of [people.supervisor2, people.gestorUnidade, people.gestor, people.admin, people.negado]) assert.ok(ids.includes(who.userId), `${who.name} recebe`);
    for (const who of [people.supervisor, people.supervisorY, people.porAutoridade, people.supervisorB, people.liberacao, people.consulta]) {
      assert.equal(ids.includes(who.userId), false, `${who.name} não recebe`);
    }
    for (const notice of sent) {
      assert.match(notice.message, /^Supervisor Um desfez a autorização de saída do veículo DSF\d{4}\.$/);
      assert.equal(notice.action_url, `/patios/processos/${processId}`);
      assert.equal(/OF-123|outro veículo/.test(notice.message + notice.metadata), false);
    }
    await ok("reenvio", undo(people.supervisor, processId, body), 200);
    assert.deepEqual(await noticesOf(releaseId, "release.approval_undone"), sent, "o reenvio não avisa de novo");

    // Duas autorizações da mesma pessoa na mesma liberação: dois avisos de "conferiu e autorizou".
    const twice = await started();
    await checkedLegacy(twice, people.gestor);
    for (const total of [1, 2]) {
      await authorized(people.gestor, twice, { same_person_reason: LEGACY_REASON });
      const same = await noticesOf((await release(twice)).id, "release.same_person_approval");
      assert.equal(same.filter((notice) => notice.id === people.supervisor.userId).length, total, `${total}ª autorização`);
      await ok("desfaz", undo(people.gestor, twice, await seen(twice)), 200);
    }

    await run(`ALTER TABLE notifications ADD CONSTRAINT aviso_fora_do_ar CHECK (type <> 'release.approval_undone') NOT VALID`);
    try {
      const silent = await started();
      await authorized(people.gestor, silent);
      await ok("sem aviso, o desfazer vale", undo(people.gestor, silent, await seen(silent)), 200);
      assert.equal((await history(silent)).length, 1);
      assert.deepEqual(await noticesOf((await release(silent)).id, "release.approval_undone"), []);
    } finally {
      await run(`ALTER TABLE notifications DROP CONSTRAINT aviso_fora_do_ar`);
    }
  });
}
