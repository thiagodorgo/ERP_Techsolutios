// B-LEG-M08-04 — fusão e desfusão de pessoas contra o Postgres real (job `backend-postgres`).
//
// O ponto que este arquivo prova: a desfusão devolve EXATAMENTE o que existia antes da fusão — cada coluna
// de cada pessoa, papel, retrato, contato, documento e espécie da organização — e nada atravessa organização.
// Mutações que deixam este arquivo vermelho estão no diário do dev (não restaurar os papéis, restaurar papéis
// demais, não restaurar a confiança/updated_at, aceitar pessoa de outra organização).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

const rawConnection = process.env.DATABASE_URL;

if (!rawConnection) {
  test("B-LEG-M08-04: fusão e desfusão no Postgres", { skip: "Defina DATABASE_URL para executar esta suíte." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const { prisma } = await import("../src/database/prisma.js");
  const { RlsPrismaPartyMergeRepository } = await import("../src/modules/parties/merge/party-merge-prisma.repository.js");
  const { PartyMergeService } = await import("../src/modules/parties/merge/party-merge.service.js");
  const service = new PartyMergeService(new RlsPrismaPartyMergeRepository(prisma));

  const CPF_KEEP = "52998224725";
  const CPF_LOAD = "11144477735";
  const fx = { tenantA: "", tenantB: "", p1: "", p2: "", keep: "", dup: "", spare: "", other: "", foreign: "", foreignProcess: "" };
  const actorA = () => ({ tenantId: fx.tenantA, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["parties:merge"] }) as never;
  const actorB = () => ({ tenantId: fx.tenantB, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["parties:merge"] }) as never;

  async function makeProcess(tenantId: string, profileId: string) {
    const row = await prisma.impoundProcess.create({
      data: {
        tenant_id: tenantId, profile_id: profileId, origin_authority: "Autoridade Sintética",
        vehicle_unidentified: true, unidentified_reason: "Em identificação",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      },
    });
    return row.id;
  }

  // Estado inteiro da organização nas tabelas de pessoa, por SQL cru (toda coluna), ordenado por id.
  async function state(tenantId: string) {
    const parties = await prisma.$queryRaw<unknown[]>`SELECT * FROM parties WHERE tenant_id = ${tenantId}::uuid ORDER BY id`;
    const roles = await prisma.$queryRaw<unknown[]>`SELECT * FROM process_party_roles WHERE tenant_id = ${tenantId}::uuid ORDER BY id`;
    const contacts = await prisma.$queryRaw<unknown[]>`SELECT * FROM party_contacts WHERE tenant_id = ${tenantId}::uuid ORDER BY id`;
    const documents = await prisma.$queryRaw<unknown[]>`SELECT * FROM party_documents WHERE tenant_id = ${tenantId}::uuid ORDER BY id`;
    const kinds = await prisma.$queryRaw<unknown[]>`SELECT * FROM party_kinds WHERE tenant_id = ${tenantId}::uuid ORDER BY id`;
    return { parties, roles, contacts, documents, kinds };
  }

  async function partyRow(id: string) {
    return prisma.party.findUniqueOrThrow({ where: { id } });
  }

  before(async () => {
    const suffix = randomUUID().slice(0, 8);
    const tenantA = await prisma.tenant.create({ data: { name: `M08-04 A ${suffix}`, slug: `m0804-a-${suffix}` } });
    const tenantB = await prisma.tenant.create({ data: { name: `M08-04 B ${suffix}`, slug: `m0804-b-${suffix}` } });
    fx.tenantA = tenantA.id;
    fx.tenantB = tenantB.id;
    const profileA = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenantA.id, name: `Perfil A ${suffix}`, scope: "PUBLIC_AGREEMENT" } });
    const profileB = await prisma.jurisdictionProfile.create({ data: { tenant_id: tenantB.id, name: `Perfil B ${suffix}`, scope: "PUBLIC_AGREEMENT" } });
    fx.p1 = await makeProcess(tenantA.id, profileA.id);
    fx.p2 = await makeProcess(tenantA.id, profileA.id);
    fx.foreignProcess = await makeProcess(tenantB.id, profileB.id);

    const phone = { kind: "PHONE", source: "operator", phone: "11999990011" };
    const keep = await prisma.party.create({
      data: {
        tenant_id: tenantA.id, kind: "PERSON", display_name: "Pessoa Sintética Onze", document_type: "CPF", document_key: CPF_KEEP,
        identity_confidence: "CONFIRMED", contacts: { create: [{ ...phone }] },
      },
    });
    const dup = await prisma.party.create({
      data: {
        tenant_id: tenantA.id, kind: "PERSON", display_name: "PESSOA SINTÉTICA ONZE", document_type: "NONE", document_key: null,
        identity_confidence: "PROVISIONAL", notes: "cadastro antigo",
        contacts: { create: [{ ...phone }, { kind: "ADDRESS", source: "legacy", street: "Rua Sintética", number: "11", city: "Cidade Teste", state: "SP", postal_code: "01001000" }] },
        documents: { create: [{ type: "RG", value: "0000011", source: "legacy" }] },
        kinds: { create: [{ kind: "CLIENT" }] },
      },
    });
    const spare = await prisma.party.create({
      data: { tenant_id: tenantA.id, kind: "PERSON", display_name: "Pessoa Sintética Onze", document_type: "NONE", identity_confidence: "PROVISIONAL", contacts: { create: [{ ...phone }] } },
    });
    const other = await prisma.party.create({
      data: { tenant_id: tenantA.id, kind: "PERSON", display_name: "Pessoa Sintética Doze", document_type: "NONE", identity_confidence: "PROVISIONAL" },
    });
    const foreign = await prisma.party.create({
      data: { tenant_id: tenantB.id, kind: "PERSON", display_name: "Pessoa Sintética Onze", document_type: "NONE", identity_confidence: "PROVISIONAL", contacts: { create: [{ ...phone }] } },
    });
    fx.keep = keep.id;
    fx.dup = dup.id;
    fx.spare = spare.id;
    fx.other = other.id;
    fx.foreign = foreign.id;
    const role = (process_id: string, party_id: string, kind: string, snapshot: Record<string, unknown>) =>
      prisma.processPartyRole.create({ data: { tenant_id: tenantA.id, process_id, party_id, role: kind, snapshot, source: "legacy" } });
    await role(fx.p1, keep.id, "OWNER", { nome: "Pessoa Sintética Onze", documento: CPF_KEEP });
    await role(fx.p1, dup.id, "DRIVER", { nome: "PESSOA SINTÉTICA ONZE" });
    await role(fx.p2, dup.id, "BUYER", { nome: "Pessoa Sintetica 11", fone: "11999990011" });
    await role(fx.p2, other.id, "OWNER", { nome: "Pessoa Sintética Doze" });
    await prisma.processPartyRole.create({ data: { tenant_id: tenantB.id, process_id: fx.foreignProcess, party_id: foreign.id, role: "OWNER", snapshot: { nome: "x" }, source: "legacy" } });
  });

  after(async () => {
    try {
      for (const tenantId of [fx.tenantA, fx.tenantB]) {
        if (!tenantId) continue;
        // party_merge_events é só de acréscimo (gatilho do M08-01): a limpeza da suíte desliga o gatilho
        // SÓ nesta transação, para as linhas desta organização sintética.
        await prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.partyMergeEvent.deleteMany({ where: { tenant_id: tenantId } });
        });
        await prisma.processPartyRole.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyContact.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyDocument.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.partyKind.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.party.updateMany({ where: { tenant_id: tenantId }, data: { canonical_party_id: null } });
        await prisma.party.deleteMany({ where: { tenant_id: tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test("a fila sugere o par da organização (mesmo nome + mesmo fone) e nunca a pessoa de outra organização", async () => {
    const queue = await service.duplicates(actorA(), {});
    const pairs = queue.rows.map((row) => new Set([row.target.id, row.merged.id]));
    assert.ok(pairs.some((pair) => pair.has(fx.keep) && pair.has(fx.dup)));
    assert.ok(queue.rows.every((row) => row.target.tenantId === fx.tenantA && row.merged.tenantId === fx.tenantA));
    assert.ok(queue.rows.every((row) => row.target.id !== fx.foreign && row.merged.id !== fx.foreign));
    const forDup = await service.duplicates(actorA(), { party_id: fx.dup });
    assert.equal(forDup.rows.find((row) => row.merged.id === fx.dup)?.target.id, fx.keep);
  });

  test("fundir e desfazer devolve EXATAMENTE o estado anterior (toda coluna de pessoa, papel, retrato, contato, documento e espécie)", async () => {
    const before = await state(fx.tenantA);
    const beforeB = await state(fx.tenantB);
    const dupBefore = await partyRow(fx.dup);

    const merged = await service.merge(actorA(), { target_party_id: fx.keep, merged_party_id: fx.dup, reason: "mesma pessoa conferida" });
    assert.equal(merged.action, "MERGE");
    assert.equal(merged.movedRoleIds.length, 2);
    const dupMerged = await partyRow(fx.dup);
    assert.equal(dupMerged.canonical_party_id, fx.keep);
    assert.equal(dupMerged.identity_confidence, "MERGED");
    assert.equal(await prisma.processPartyRole.count({ where: { tenant_id: fx.tenantA, party_id: fx.dup } }), 0);
    assert.equal(await prisma.processPartyRole.count({ where: { tenant_id: fx.tenantA, party_id: fx.keep } }), 3);
    // o retrato do antes é só ids e estado de controle: nenhum nome, fone ou documento
    const event = await prisma.partyMergeEvent.findUniqueOrThrow({ where: { id: merged.id } });
    const snapshotText = JSON.stringify(event.snapshot_before);
    for (const personal of ["SINTÉTICA", "Sintética", "Sintetica", "11999990011", CPF_KEEP, "0000011", "01001000"]) assert.equal(snapshotText.includes(personal), false, personal);
    assert.equal(event.reason, "mesma pessoa conferida");

    const undone = await service.unmerge(actorA(), fx.dup, { reason: "fusão por engano" });
    assert.equal(undone.action, "UNMERGE");
    assert.deepEqual([...undone.movedRoleIds].sort(), [...merged.movedRoleIds].sort());
    assert.deepEqual(await state(fx.tenantA), before);
    assert.deepEqual(await state(fx.tenantB), beforeB);
    const dupAfter = await partyRow(fx.dup);
    assert.equal(dupAfter.updated_at.getTime(), dupBefore.updated_at.getTime());
    assert.deepEqual(
      (await prisma.partyMergeEvent.findMany({ where: { tenant_id: fx.tenantA, merged_party_id: fx.dup }, orderBy: { created_at: "asc" } })).map((row) => row.action),
      ["MERGE", "UNMERGE"],
    );
  });

  test("papel que a pessoa que ficou ganhou durante a fusão fica com ela; só os movidos voltam", async () => {
    await service.merge(actorA(), { target_party_id: fx.keep, merged_party_id: fx.dup, reason: "de novo" });
    const added = await service.attachEntryRole(actorA(), { process_id: fx.p2, role: "PAYER", source: "operator", snapshot: { nome: "Pessoa Sintética Onze" }, identity: { display_name: "Pessoa Sintética Onze", document_type: "CPF", document: CPF_KEEP } });
    assert.equal(added.party.id, fx.keep);
    await service.unmerge(actorA(), fx.dup, { reason: "desfaz" });
    assert.equal((await prisma.processPartyRole.findUniqueOrThrow({ where: { id: added.role.id } })).party_id, fx.keep);
    assert.equal(await prisma.processPartyRole.count({ where: { tenant_id: fx.tenantA, party_id: fx.dup } }), 2);
    await prisma.processPartyRole.delete({ where: { id: added.role.id } });
  });

  test("se um papel movido mudou de dono, a desfusão recusa (409) e não muda nada", async () => {
    const merged = await service.merge(actorA(), { target_party_id: fx.keep, merged_party_id: fx.dup, reason: "terceira" });
    const tampered = merged.movedRoleIds[0]!;
    await prisma.processPartyRole.update({ where: { id: tampered }, data: { party_id: fx.other } });
    const frozen = await state(fx.tenantA);
    await assert.rejects(() => service.unmerge(actorA(), fx.dup, { reason: "x" }), (error: { statusCode?: number; reason?: string }) => error.statusCode === 409 && error.reason === "merge_state_changed");
    assert.deepEqual(await state(fx.tenantA), frozen);
    await prisma.processPartyRole.update({ where: { id: tampered }, data: { party_id: fx.keep } });
    await service.unmerge(actorA(), fx.dup, { reason: "desfaz" });
    assert.equal((await partyRow(fx.dup)).canonical_party_id, null);
  });

  test("pessoa de outra organização é 404 e nada muda nas duas organizações", async () => {
    const beforeA = await state(fx.tenantA);
    const beforeB = await state(fx.tenantB);
    await assert.rejects(() => service.merge(actorA(), { target_party_id: fx.keep, merged_party_id: fx.foreign, reason: "x" }), (error: { statusCode?: number }) => error.statusCode === 404);
    await assert.rejects(() => service.merge(actorB(), { target_party_id: fx.foreign, merged_party_id: fx.dup, reason: "x" }), (error: { statusCode?: number }) => error.statusCode === 404);
    await assert.rejects(() => service.unmerge(actorB(), fx.dup, { reason: "x" }), (error: { statusCode?: number }) => error.statusCode === 404);
    await assert.rejects(
      () => service.attachEntryRole(actorA(), { process_id: fx.foreignProcess, role: "OWNER", source: "legacy", snapshot: {}, identity: { display_name: "Pessoa Sintética Treze" } }),
      (error: { statusCode?: number }) => error.statusCode === 404,
    );
    assert.deepEqual(await state(fx.tenantA), beforeA);
    assert.deepEqual(await state(fx.tenantB), beforeB);
  });

  test("duas fusões simultâneas da mesma pessoa: exatamente uma vence, a outra recebe 409", async () => {
    const results = await Promise.allSettled([
      service.merge(actorA(), { target_party_id: fx.keep, merged_party_id: fx.dup, reason: "corrida 1" }),
      service.merge(actorA(), { target_party_id: fx.spare, merged_party_id: fx.dup, reason: "corrida 2" }),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    assert.equal((rejected?.reason as { statusCode?: number }).statusCode, 409);
    assert.equal(await prisma.partyMergeEvent.count({ where: { tenant_id: fx.tenantA, merged_party_id: fx.dup, reason: { startsWith: "corrida" } } }), 1);
    await service.unmerge(actorA(), fx.dup, { reason: "limpa a corrida" });
  });

  test("carga: mesmo CPF válido = UMA pessoa e dois retratos; homônimo sem documento = duas pessoas", async () => {
    const first = await service.attachEntryRole(actorA(), { process_id: fx.p1, role: "OWNER", source: "legacy", snapshot: { nome: "PESSOA SINTETICA CATORZE" }, identity: { display_name: "Pessoa Sintética Catorze", document_type: "CPF", document: CPF_LOAD } });
    const second = await service.attachEntryRole(actorA(), { process_id: fx.p2, role: "OWNER", source: "legacy", snapshot: { nome: "Pessoa Sintetica 14" }, identity: { display_name: "Pessoa Sintetica 14", document_type: "CPF", document: "111.444.777-35" } });
    assert.equal(first.partyCreated, true);
    assert.equal(second.partyCreated, false);
    assert.equal(second.party.id, first.party.id);
    assert.equal(await prisma.party.count({ where: { tenant_id: fx.tenantA, document_key: CPF_LOAD } }), 1);
    const snapshots = (await prisma.processPartyRole.findMany({ where: { tenant_id: fx.tenantA, party_id: first.party.id }, orderBy: { created_at: "asc" } })).map((row) => (row.snapshot as { nome: string }).nome);
    assert.deepEqual(snapshots.sort(), ["PESSOA SINTETICA CATORZE", "Pessoa Sintetica 14"].sort());
    const h1 = await service.attachEntryRole(actorA(), { process_id: fx.p1, role: "DRIVER", source: "legacy", snapshot: { nome: "Homônimo Sintético" }, identity: { display_name: "Homônimo Sintético" } });
    const h2 = await service.attachEntryRole(actorA(), { process_id: fx.p2, role: "DRIVER", source: "legacy", snapshot: { nome: "Homônimo Sintético" }, identity: { display_name: "Homônimo Sintético" } });
    assert.notEqual(h1.party.id, h2.party.id);
    assert.equal((await partyRow(h1.party.id)).identity_confidence, "PROVISIONAL");
    // CPF inválido (dígito verificador errado) nunca funde sozinho: duas pessoas provisórias, sem documento.
    const i1 = await service.attachEntryRole(actorA(), { process_id: fx.p1, role: "PAYER", source: "legacy", snapshot: { nome: "Inválido Sintético" }, identity: { display_name: "Inválido Sintético", document_type: "CPF", document: "123.456.789-00" } });
    const i2 = await service.attachEntryRole(actorA(), { process_id: fx.p2, role: "PAYER", source: "legacy", snapshot: { nome: "Inválido Sintético" }, identity: { display_name: "Inválido Sintético", document_type: "CPF", document: "123.456.789-00" } });
    assert.notEqual(i1.party.id, i2.party.id);
    assert.equal((await partyRow(i1.party.id)).document_type, "NONE");
    assert.equal((await partyRow(i2.party.id)).identity_confidence, "PROVISIONAL");
  });
}
