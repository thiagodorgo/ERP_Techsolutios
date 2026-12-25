// B-FIX-M08-CONTATO-VIGENTE-UNICO, fatia 1 — toda escrita de contato trava a PESSOA antes; nunca dois contatos
// vigentes do mesmo tipo por corrida.
//
// Os dois escritores vivos de `party_contacts` (o `update` de pessoa em `party-prisma.repository.ts` e o
// `addMissingContacts` da consulta externa) passam a tomar `SELECT p.id FROM parties p ... FOR UPDATE` como primeira
// instrução. Este arquivo prova isso no Postgres REAL, com o produto rodando sob papel efêmero NOSUPERUSER sem
// BYPASSRLS e uma barreira escopada ao `application_name` desta suíte, presa à sentença `FROM parties p`
// (tests/helpers/pg-barrier.ts) — nunca relógio.
//   · T-C1 — duas correções simultâneas: o holder cru faz a sequência do produto (trava a pessoa, encerra o endereço
//     vigente, grava "Rua A") e segura; o `PartyService.update` real tem de bloquear na trava da pessoa e, solto,
//     sobra UM endereço vigente, o do produto ("Rua B"). Mutação M-01: o produto bloqueia na linha de contato (sentença
//     errada) e, solto, ficam dois vigentes.
//   · T-L1 — a consulta externa: o holder trava SÓ a pessoa com FOR NO KEY UPDATE; o `recordResult` real tem de
//     bloquear na trava da pessoa (a FK do papel e do contato só pede FOR KEY SHARE, que não conflita). Mutação M-L1.
//   · T-F1 — a fusão: o holder trava SÓ a pessoa-alvo com FOR NO KEY UPDATE; a pessoa fundida não tem papel; o
//     `merge` real tem de bloquear em `lockParties`. Mutação M-02 (P-732-FOR-UPDATE-MUTACAO).
// Dados só sintéticos; semeadura e limpeza escopadas à organização desta suíte, em ordem de FK.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectAllFulfilled,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL;
const APP = buildApplicationName("m08-contato-vigente");
// Abaixo do prazo padrão da transação interativa do Prisma (5 s): na falha, o holder é solto antes de o produto
// expirar, e o desfecho do produto (quantos vigentes sobraram) entra na mensagem.
const BARRIER_MS = 3_000;
const FRAGMENT = "FROM parties p";

function syntheticCpf(base9: string): string {
  const digits = base9.split("").map(Number);
  for (const length of [9, 10]) {
    const rest = (digits.slice(0, length).reduce((total, digit, index) => total + digit * (length + 1 - index), 0) * 10) % 11;
    digits.push(rest === 10 ? 0 : rest);
  }
  return digits.join("");
}

if (!connectionString) {
  test("B-FIX-M08-CONTATO-VIGENTE-UNICO · corrida de contato no Postgres exige DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  // Antes de qualquer import da aplicação (todos abaixo são dinâmicos).
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const { PartyService } = await import("../src/modules/parties/party.service.js");
  const { RlsPrismaPartyRepository } = await import("../src/modules/parties/party-prisma.repository.js");
  const { PrismaExternalLookupRepository } = await import("../src/modules/parties/external-lookup/external-lookup-prisma.repository.js");
  const { PartyMergeService } = await import("../src/modules/parties/merge/party-merge.service.js");
  const { RlsPrismaPartyMergeRepository } = await import("../src/modules/parties/merge/party-merge-prisma.repository.js");
  const { createPrismaM08PeopleTarget } = await import("../src/modules/legacy-import/importers/m08-prisma.target.js");

  const admin = createPrismaClient(connectionString);
  let role: EphemeralRole | undefined;
  const tenantIds: string[] = [];

  before(async () => {
    role = await createEphemeralRole(admin, withApplicationName(connectionString, APP));
    await assertApplicationNamePropagated(role.client, APP);
    const [attrs] = (await role.client.$queryRaw`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(attrs, { rolsuper: false, rolbypassrls: false }, "o produto roda sob papel NOSUPERUSER sem BYPASSRLS");
  });

  after(async () => {
    try {
      await role?.drop();
      if (tenantIds.length > 0) {
        // party_merge_events é só de acréscimo (gatilho do M08-01): a limpeza desliga os gatilhos SÓ nesta transação,
        // para as linhas das organizações desta suíte, na ordem de FK.
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM party_merge_events WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM user_access_scopes WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM legacy_import_batches WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM external_lookup_calls WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM external_lookup_reservations WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM external_lookup_daily_usages WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM external_lookup_limits WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM process_party_roles WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM party_contacts WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM party_documents WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM party_kinds WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`UPDATE parties SET canonical_party_id = NULL WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM parties WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM impound_processes WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM users WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
        });
        await admin.$executeRaw`DELETE FROM tenants WHERE id = ANY(${tenantIds}::uuid[])`;
      }
    } finally {
      await admin.$disconnect();
    }
  });

  async function newTenant(): Promise<string> {
    const slug = `m08-contato-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const [row] = (await admin.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id::text`, slug)) as Array<{ id: string }>;
    tenantIds.push(row!.id);
    return row!.id;
  }

  async function newParty(tenantId: string, documentType: string, documentKey: string | null): Promise<string> {
    const [row] = (await admin.$queryRawUnsafe(
      `INSERT INTO parties (tenant_id, kind, display_name, document_type, document_key, identity_confidence)
       VALUES ($1::uuid, 'PERSON', 'Pessoa Sintética', $2, $3::text, CASE WHEN $3::text IS NULL THEN 'PROVISIONAL' ELSE 'CONFIRMED' END) RETURNING id::text`,
      tenantId, documentType, documentKey)) as Array<{ id: string }>;
    return row!.id;
  }

  async function newAddress(tenantId: string, partyId: string, street: string): Promise<void> {
    await admin.$executeRawUnsafe(
      `INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state) VALUES ($1::uuid, $2::uuid, 'ADDRESS', 'operator', $3, 'Cidade Sintética', 'SP')`,
      tenantId, partyId, street);
  }

  async function currentAddresses(tenantId: string, partyId: string): Promise<string[]> {
    const rows = (await admin.$queryRawUnsafe(
      `SELECT street FROM party_contacts WHERE tenant_id = $1::uuid AND party_id = $2::uuid AND kind = 'ADDRESS' AND is_current ORDER BY street`,
      tenantId, partyId)) as Array<{ street: string }>;
    return rows.map((row) => row.street);
  }

  /**
   * Conexão crua (admin, sem a etiqueta da suíte): roda `body` numa transação e SEGURA até `release()`. A barreira
   * não a enxerga — ela não carrega o `application_name` da suíte.
   */
  async function hold(tenantId: string, body: (tx: { $queryRawUnsafe: (sql: string, ...values: unknown[]) => Promise<unknown> }) => Promise<void>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let signalHeld!: () => void;
    const held = new Promise<void>((resolve) => { signalHeld = resolve; });
    const outcome = captureSettled(admin.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      await body(tx);
      signalHeld();
      await gate;
    }, { timeout: 60_000, maxWait: 10_000 }));
    await Promise.race([held, outcome]);
    return { release, outcome };
  }

  /** A barreira na sentença da trava da pessoa; o erro dela é guardado para sair junto do desfecho do produto. */
  async function barrier(label: string): Promise<unknown> {
    try {
      await waitForOwnBlockedStatement(admin, { applicationName: APP, fragment: FRAGMENT, label, timeoutMs: BARRIER_MS });
      return undefined;
    } catch (error) {
      return error;
    }
  }

  const RODADAS = 10;

  test("T-C1 · duas correções simultâneas deixam um só endereço vigente (10 rodadas)", async () => {
    for (let rodada = 1; rodada <= RODADAS; rodada += 1) {
      const tenantId = await newTenant();
      const partyId = await newParty(tenantId, "NONE", null);
      await newAddress(tenantId, partyId, "Rua Antiga");
      const service = new PartyService(new RlsPrismaPartyRepository(role!.client));
      const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: [] } as never;

      // Espelho da sequência de `PrismaPartyRepository.update` (src/modules/parties/party-prisma.repository.ts):
      // trava a pessoa, encerra o vigente do tipo, grava o novo.
      const holder = await hold(tenantId, async (tx) => {
        const locked = (await tx.$queryRawUnsafe(`SELECT p.id FROM parties p WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid FOR UPDATE`, tenantId, partyId)) as unknown[];
        assert.equal(locked.length, 1, "o holder trava a pessoa");
        await tx.$queryRawUnsafe(`UPDATE party_contacts SET is_current = false, valid_to = now() WHERE tenant_id = $1::uuid AND party_id = $2::uuid AND kind = 'ADDRESS' AND is_current RETURNING id`, tenantId, partyId);
        await tx.$queryRawUnsafe(`INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state) VALUES ($1::uuid, $2::uuid, 'ADDRESS', 'operator', 'Rua A', 'Cidade Sintética', 'SP') RETURNING id`, tenantId, partyId);
      });
      const product = captureSettled(service.update(actor, partyId, {
        contacts: [{ kind: "ADDRESS", source: "operator", street: "Rua B", city: "Cidade Sintética", state: "SP" }],
      }));
      const barrierError = await barrier("update deve bloquear no SELECT ... FOR UPDATE da pessoa");
      holder.release();
      const settled = [await holder.outcome, await product];
      const current = await currentAddresses(tenantId, partyId);

      assert.equal(barrierError, undefined, `${String((barrierError as Error | undefined)?.message)} — endereços vigentes depois de soltar: ${JSON.stringify(current)}`);
      expectAllFulfilled(settled, "T-C1 holder e produto");
      assert.deepEqual(current, ["Rua B"], "um só endereço vigente, e o vencedor é o valor do produto");
    }
  });

  test("T-I1 · a carga do sistema antigo e uma correção simultânea deixam um só endereço vigente (10 rodadas)", async () => {
    const tenantId = await newTenant();
    const [user] = (await admin.$queryRawUnsafe(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador Sintético', $2, 'ACTIVE') RETURNING id::text`,
      tenantId, `u-${randomUUID().slice(0, 8)}@example.invalid`)) as Array<{ id: string }>;
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: randomUUID(), extractor_version: "test", transformer_version: "test",
      dictionary_version: "test", scope: "people", operator_id: user!.id, created_by: user!.id, updated_by: user!.id,
    } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user!.id, scope_type: "ORGANIZATION", created_by: user!.id, updated_by: user!.id } });
    const actor = { tenantId, userId: user!.id, email: "carga@example.invalid", roles: ["tenant_admin"], authType: "jwt" } as never;
    const accessScopeReader = {
      listByUserForTenant: async (userId: string, tenant: string) => admin.userAccessScope.findMany({ where: { user_id: userId, tenant_id: tenant } }),
    } as never;
    const target = await createPrismaM08PeopleTarget(role!.client, { actor, importBatchId: batch.id, accessScopeReader });

    for (let rodada = 1; rodada <= RODADAS; rodada += 1) {
      const partyId = await newParty(tenantId, "NONE", null);
      await newAddress(tenantId, partyId, "Rua Antiga");
      const holder = await hold(tenantId, async (tx) => {
        await tx.$queryRawUnsafe(`SELECT p.id FROM parties p WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid FOR UPDATE`, tenantId, partyId);
        await tx.$queryRawUnsafe(`UPDATE party_contacts SET is_current = false, valid_to = now() WHERE tenant_id = $1::uuid AND party_id = $2::uuid AND kind = 'ADDRESS' AND is_current RETURNING id`, tenantId, partyId);
        await tx.$queryRawUnsafe(`INSERT INTO party_contacts (tenant_id, party_id, kind, source, street, city, state) VALUES ($1::uuid, $2::uuid, 'ADDRESS', 'operator', 'Rua A', 'Cidade Sintética', 'SP') RETURNING id`, tenantId, partyId);
      });
      const product = captureSettled(target.runTable("motoristas", { branchId: null }, (writer) =>
        writer.ensurePartyContact({ partyId, kind: "ADDRESS", source: "legacy_import", street: "Rua da Carga", city: "Cidade Sintética", state: "SP" } as never)));
      const barrierError = await barrier("a carga deve bloquear no SELECT ... FOR UPDATE da pessoa");
      holder.release();
      const settled = [await holder.outcome, await product];
      const current = await currentAddresses(tenantId, partyId);

      assert.equal(barrierError, undefined, `rodada ${rodada}: ${String((barrierError as Error | undefined)?.message)} — endereços vigentes depois de soltar: ${JSON.stringify(current)} — carga: ${String((settled[1] as { reason?: unknown }).reason)}`);
      expectAllFulfilled(settled, "T-I1 holder e carga");
      assert.deepEqual(current, ["Rua da Carga"], `rodada ${rodada}: um só endereço vigente`);
    }
  });

  test("T-L1 · a consulta externa trava a pessoa antes de gravar contato", async () => {
    const tenantId = await newTenant();
    const cpf = syntheticCpf("900000915");
    const partyId = await newParty(tenantId, "CPF", cpf);
    await newAddress(tenantId, partyId, "Rua A");
    const [user] = (await admin.$queryRawUnsafe(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador Sintético', $2, 'ACTIVE') RETURNING id::text`,
      tenantId, `u-${randomUUID().slice(0, 8)}@example.invalid`)) as Array<{ id: string }>;
    await admin.$executeRawUnsafe(`INSERT INTO external_lookup_limits (tenant_id, user_id, daily_limit) VALUES ($1::uuid, $2::uuid, 10)`, tenantId, user!.id);
    const [profile] = (await admin.$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil Sintético', 'PUBLIC_AGREEMENT') RETURNING id::text`, tenantId)) as Array<{ id: string }>;
    const [proc] = (await admin.$queryRawUnsafe(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, NULL, 'TST1A23', 'Autoridade Sintética', true, 'Placa legível', 'ACTIVE_CUSTODY', now(), 1, $3) RETURNING id::text`,
      tenantId, profile!.id, "b".repeat(64))) as Array<{ id: string }>;
    const repository = new PrismaExternalLookupRepository(role!.client);
    const reservation = await repository.reserve(tenantId, user!.id, new Date("2026-11-16T15:00:00.000Z"), proc!.id);

    const holder = await hold(tenantId, async (tx) => {
      const locked = (await tx.$queryRawUnsafe(`SELECT p.id FROM parties p WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid FOR NO KEY UPDATE`, tenantId, partyId)) as unknown[];
      assert.equal(locked.length, 1, "o holder trava só a pessoa");
    });
    const product = captureSettled(repository.recordResult({
      tenantId, userId: user!.id, processId: proc!.id, source: "dublê", unitCost: "1.250000", currency: "BRL", reservation,
      result: {
        status: "FOUND",
        owner: { displayName: "Pessoa Sintética", documentType: "CPF", documentKey: cpf, address: { street: "Rua X", number: "10", city: "Cidade Sintética", state: "SP" } },
        opaqueResult: {},
      },
    }));
    const barrierError = await barrier("recordResult deve bloquear no SELECT ... FOR UPDATE da pessoa");
    holder.release();
    const settled = [await holder.outcome, await product];
    const current = await currentAddresses(tenantId, partyId);

    assert.equal(barrierError, undefined, `${String((barrierError as Error | undefined)?.message)} — endereços vigentes depois de soltar: ${JSON.stringify(current)}`);
    expectAllFulfilled(settled, "T-L1 holder e recordResult");
    const outcome = (settled[1] as { status: "fulfilled"; value: { contactsAdded: number | null } }).value;
    assert.equal(outcome.contactsAdded, 1, "a consulta acrescenta o endereço que trouxe");
    const [added] = (await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM party_contacts WHERE tenant_id = $1::uuid AND party_id = $2::uuid AND kind = 'ADDRESS' AND street = 'Rua X' AND source = 'external_lookup'`,
      tenantId, partyId)) as Array<{ n: number }>;
    assert.equal(added!.n, 1, "a linha do endereço da consulta existe");
  });

  test("T-F1 · merge bloqueia na trava FOR UPDATE do alvo", async () => {
    const tenantId = await newTenant();
    const targetId = await newParty(tenantId, "CPF", syntheticCpf("900000916"));
    const mergedId = await newParty(tenantId, "NONE", null);
    const [roles] = (await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM process_party_roles WHERE tenant_id = $1::uuid AND party_id = $2::uuid`, tenantId, mergedId)) as Array<{ n: number }>;
    assert.equal(roles!.n, 0, "a pessoa fundida não tem papel de processo (o merge não passa pelo updateMany de papéis)");
    const service = new PartyMergeService(new RlsPrismaPartyMergeRepository(role!.client));
    const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["parties:merge"] } as never;

    const holder = await hold(tenantId, async (tx) => {
      const locked = (await tx.$queryRawUnsafe(`SELECT p.id FROM parties p WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid FOR NO KEY UPDATE`, tenantId, targetId)) as unknown[];
      assert.equal(locked.length, 1, "o holder trava só a pessoa-alvo");
    });
    const product = captureSettled(service.merge(actor, { target_party_id: targetId, merged_party_id: mergedId, reason: "mesma pessoa sintética" }));
    const barrierError = await barrier("merge deve bloquear no FOR UPDATE de lockParties");
    holder.release();
    const settled = [await holder.outcome, await product];
    const [events] = (await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM party_merge_events WHERE tenant_id = $1::uuid AND target_party_id = $2::uuid AND merged_party_id = $3::uuid`,
      tenantId, targetId, mergedId)) as Array<{ n: number }>;

    assert.equal(barrierError, undefined, `${String((barrierError as Error | undefined)?.message)} — eventos de fusão do par depois de soltar: ${events!.n}`);
    expectAllFulfilled(settled, "T-F1 holder e merge");
    assert.equal(events!.n, 1, "um evento de fusão do par");
  });
}
