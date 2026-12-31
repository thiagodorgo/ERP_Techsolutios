import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, captureSettled, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import type { ReleaseService } from "../src/modules/release/release.service.js";

const APP_NAME = buildApplicationName("m0905a-release-reversal");
const baseConnectionString = process.env.DATABASE_URL;
const connectionString = baseConnectionString ? withApplicationName(baseConnectionString, APP_NAME) : undefined;
if (connectionString) process.env.DATABASE_URL = connectionString;
const rawAdminConnectionString = process.env.ADMIN_DATABASE_URL ?? baseConnectionString;
const adminConnectionString = rawAdminConnectionString ? withApplicationName(rawAdminConnectionString, `${APP_NAME}-adm`) : undefined;
let admin: ReturnType<typeof createPrismaClient>;
let role: EphemeralRole;
let runtime: ReturnType<typeof createPrismaClient>;
let repo: RlsPrismaReleaseRepository;

const REVERSAL_COLUMNS = {
  decisionChk: "release_authority_reversals_decision_chk",
  actorChk: "release_authority_reversals_actor_shape_chk",
  reasonChk: "release_authority_reversals_reason_present_chk",
  uniqueId: "release_authority_reversals_tenant_id_id_key",
  uniqueDecision: "release_authority_reversals_tenant_id_reverses_decision_id_key",
} as const;

const REVERSAL_FKS = [
  "release_authority_reversals_tenant_id_fkey",
  "release_authority_reversals_tenant_id_release_id_fkey",
  "release_authority_reversals_tenant_id_reverses_decision_id_fkey",
  "release_authority_reversals_tenant_id_actor_credential_id_fkey",
  "release_authority_reversals_tenant_id_actor_user_id_fkey",
] as const;

if (!connectionString) {
  test("B-LEG-M09-05 release-reversal -db requer DATABASE_URL", { skip: "Defina DATABASE_URL para o PostgreSQL descartável." });
} else {


  before(async () => {
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, connectionString!, createPrismaClient);
    runtime = role.client;
    // recorte-patio-03r: T-G01 chama ChargeService.getStatement direto; o portão de pátio (defaultChargeProcessReader)
    // leria o processo pelo ImpoundService padrão. Sem o leitor global no papel efêmero e CORE_SAAS_PERSISTENCE=prisma,
    // o default cairia no impound de memória (processo não encontrado → 404). Só semente de leitor; nenhuma asserção muda.
    (globalThis as { prisma?: unknown }).prisma = runtime;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    const { env } = await import("../src/config/env.js");
    (env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    await assertApplicationNamePropagated(runtime, APP_NAME);
    repo = new RlsPrismaReleaseRepository(runtime);
    const [posture] = await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
  });

  after(async () => {
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });
  test("T-16 objetos do §1.1 e da 05b conferidos pelo nome e texto inteiro (5 CHECKs, índices, FKs, trigger, RLS FORCE)", async () => {
    const normalizeSql = (value: string): string => value.replace(/\s+/g, " ").trim();
    const constraints = await admin.$queryRawUnsafe<Array<{ name: string; def: string }>>(`
      SELECT conname AS name, pg_get_constraintdef(oid, true) AS def
      FROM pg_constraint
      WHERE conrelid = 'release_authority_reversals'::regclass
        AND contype IN ('c','f')
      ORDER BY conname
    `);
    const indexes = await admin.$queryRawUnsafe<Array<{ name: string; def: string }>>(`
      SELECT c.relname AS name, pg_get_indexdef(c.oid) AS def
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'i'
        AND c.relname LIKE 'release_authority_reversals%'
        AND c.relname <> 'release_authority_reversals_pkey'
      ORDER BY c.relname
    `);
    const [meta] = await admin.$queryRawUnsafe<Array<{ table_count: number; forced: number; function_count: number; trigger_count: number }>>(`
      SELECT
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = 'release_authority_reversals') AS table_count,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'release_authority_reversals'
            AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
        (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'release_authority_reversals_block_mutation') AS function_count,
        (SELECT count(*)::int FROM pg_trigger
          WHERE tgname = 'release_authority_reversals_block_mutation' AND NOT tgisinternal) AS trigger_count
    `);
    assert.deepEqual(meta, { table_count: 1, forced: 1, function_count: 1, trigger_count: 1 });
    assert.deepEqual(
      constraints.map((row) => `${row.name}=${normalizeSql(row.def)}`).sort(),
      [
        "release_authority_reversals_action_hash_pair_chk=CHECK ((client_action_id IS NULL) = (request_hash IS NULL))",
        `${REVERSAL_COLUMNS.actorChk}=CHECK ((actor_credential_id IS NULL) <> (actor_user_id IS NULL))`,
        `${REVERSAL_COLUMNS.decisionChk}=CHECK (decision = 'REVOKED'::text)`,
        `${REVERSAL_COLUMNS.reasonChk}=CHECK (btrim(reason) <> ''::text)`,
        "release_authority_reversals_request_hash_chk=CHECK (request_hash IS NULL OR request_hash ~ '^[a-f0-9]{64}$'::text)",
        "release_authority_reversals_tenant_id_actor_credential_id_fkey=FOREIGN KEY (tenant_id, actor_credential_id) REFERENCES authority_credentials(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
        "release_authority_reversals_tenant_id_actor_user_id_fkey=FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
        "release_authority_reversals_tenant_id_fkey=FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
        "release_authority_reversals_tenant_id_release_id_fkey=FOREIGN KEY (tenant_id, release_id) REFERENCES impound_releases(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
        "release_authority_reversals_tenant_id_reverses_decision_id_fkey=FOREIGN KEY (tenant_id, reverses_decision_id) REFERENCES release_authority_decisions(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
      ].sort(),
    );
    assert.deepEqual(
      indexes.map((row) => `${row.name}=${normalizeSql(row.def)}`).sort(),
      [
        "release_authority_reversals_tenant_actor_action_key=CREATE UNIQUE INDEX release_authority_reversals_tenant_actor_action_key ON public.release_authority_reversals USING btree (tenant_id, actor_user_id, client_action_id)",
        "release_authority_reversals_tenant_id_release_id_idx=CREATE INDEX release_authority_reversals_tenant_id_release_id_idx ON public.release_authority_reversals USING btree (tenant_id, release_id)",
        "release_authority_reversals_tenant_id_actor_credential_id_idx=CREATE INDEX release_authority_reversals_tenant_id_actor_credential_id_idx ON public.release_authority_reversals USING btree (tenant_id, actor_credential_id)",
        "release_authority_reversals_tenant_id_actor_user_id_idx=CREATE INDEX release_authority_reversals_tenant_id_actor_user_id_idx ON public.release_authority_reversals USING btree (tenant_id, actor_user_id)",
        `${REVERSAL_COLUMNS.uniqueId}=CREATE UNIQUE INDEX release_authority_reversals_tenant_id_id_key ON public.release_authority_reversals USING btree (tenant_id, id)`,
        `${REVERSAL_COLUMNS.uniqueDecision}=CREATE UNIQUE INDEX release_authority_reversals_tenant_id_reverses_decision_id_key ON public.release_authority_reversals USING btree (tenant_id, reverses_decision_id)`,
      ].sort(),
    );
  });

  test("T-17 append-only: UPDATE/DELETE estouram restrict_violation e a APPROVED original segue byte-idêntica", async () => {
    const ctx = await seedRelease(admin, { approved: true });
    try {
      await admin.$executeRaw`
        INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_user_id, reason, reference, decided_at)
        VALUES (${ctx.tenantId}::uuid, ${ctx.releaseId}::uuid, ${ctx.decisionId}::uuid, 'REVOKED', ${ctx.revokerId}::uuid, 'Reanálise', 'OF-APROV', now())
      `;
      const beforeDecision = await md5Decision(admin, ctx);
      await assert.rejects(
        () => admin.$executeRaw`UPDATE release_authority_reversals SET reason = 'X' WHERE tenant_id = ${ctx.tenantId}::uuid`,
        /append-only|23001/,
      );
      await assert.rejects(
        () => admin.$executeRaw`DELETE FROM release_authority_reversals WHERE tenant_id = ${ctx.tenantId}::uuid`,
        /append-only|23001/,
      );
      const afterDecision = await md5Decision(admin, ctx);
      assert.equal(afterDecision, beforeDecision, "a decisão APPROVED original não muda");
      const [n] = await admin.$queryRaw`SELECT count(*)::int AS n FROM release_authority_reversals WHERE tenant_id = ${ctx.tenantId}::uuid`;
      assert.equal(n.n, 1, "a linha REVOKED permanece");
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-18 domínio, forma exclusiva e motivo: REJECTED, sem autor, dois autores e reason vazio são recusados", async () => {
    const ctx = await seedRelease(admin, { approved: true });
    try {
      const rejects = [
        `INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_user_id, reason, reference, decided_at)
         VALUES ('${ctx.tenantId}'::uuid, '${ctx.releaseId}'::uuid, '${ctx.decisionId}'::uuid, 'REJECTED', '${ctx.revokerId}'::uuid, 'Motivo', 'OF', now())`,
        `INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_credential_id, actor_user_id, reason, reference, decided_at)
         VALUES ('${ctx.tenantId}'::uuid, '${ctx.releaseId}'::uuid, '${ctx.decisionId}'::uuid, 'REVOKED', NULL, NULL, 'Motivo', 'OF', now())`,
        `INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_credential_id, actor_user_id, reason, reference, decided_at)
         VALUES ('${ctx.tenantId}'::uuid, '${ctx.releaseId}'::uuid, '${ctx.decisionId}'::uuid, 'REVOKED', '${ctx.credentialId}'::uuid, '${ctx.revokerId}'::uuid, 'Motivo', 'OF', now())`,
        `INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_user_id, reason, reference, decided_at)
         VALUES ('${ctx.tenantId}'::uuid, '${ctx.releaseId}'::uuid, '${ctx.decisionId}'::uuid, 'REVOKED', '${ctx.revokerId}'::uuid, '   ', 'OF', now())`,
      ];
      for (const sql of rejects) {
        await assert.rejects(() => admin.$executeRawUnsafe(sql), (error: unknown) => {
          assert.match(String(error), /\b23514\b/, "o CHECK deve recusar a escrita em qualquer idioma do servidor");
          return true;
        });
      }
      const [n] = await admin.$queryRaw`SELECT count(*)::int AS n FROM release_authority_reversals WHERE tenant_id = ${ctx.tenantId}::uuid`;
      assert.equal(n.n, 0, "nenhuma linha persistida nos negativos");
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-08 trigger + cadeia: revogar grava o ato e a ponta seq/hash/âncora avança", async () => {
    const ctx = await seedRelease(admin, { approved: true });
    try {
      const before = await processHead(admin, ctx);
      await repo.revertReleaseAtomic(revertInput(ctx));
      const [reversal] = await admin.$queryRaw`SELECT count(*)::int AS n FROM release_authority_reversals WHERE tenant_id = ${ctx.tenantId}::uuid AND reverses_decision_id = ${ctx.decisionId}::uuid`;
      assert.equal(reversal.n, 1, "a revogação foi gravada");
      const afterHead = await processHead(admin, ctx);
      assert.equal(afterHead.seq, before.seq + 1, "seq avança");
      assert.notEqual(afterHead.hash, before.hash, "hash muda");
      assert.equal(afterHead.hash, afterHead.latestEventHash, "âncora do processo casa com a ponta da cadeia");
      await assert.rejects(
        () => admin.$executeRaw`UPDATE release_authority_reversals SET reason = 'Y' WHERE tenant_id = ${ctx.tenantId}::uuid`,
        /append-only|23001/,
      );
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });
  test("T-06 role NOSUPERUSER: auto-reversão, motivo ausente e permissão ausente recusados sem escrita", async () => {
    const ctx = await seedRelease(admin, { approved: true });
    try {
      const service = await buildService();
      await assert.rejects(
        () => service.revert({ tenantId: ctx.tenantId, userId: ctx.approverId }, ctx.processId, { reason: "X", reference: "OF", client_action_id: randomUUID() }),
        (e: any) => e?.reason === "release_authority_self_revert",
      );
      await assert.rejects(
        () => service.revert({ tenantId: ctx.tenantId, userId: ctx.revokerId }, ctx.processId, { reason: "", reference: "OF", client_action_id: randomUUID() }),
        (e: any) => e?.statusCode === 400 && e?.reason === "release_reason_required",
      );
      await assert.rejects(
        () => service.revert({ tenantId: ctx.tenantId, userId: ctx.revokerId }, ctx.processId, { reason: "X", reference: "", client_action_id: randomUUID() }),
        (e: any) => e?.statusCode === 400 && e?.reason === "release_reference_required",
      );
      const [n] = await admin.$queryRaw`SELECT count(*)::int AS n FROM release_authority_reversals WHERE tenant_id = ${ctx.tenantId}::uuid`;
      assert.equal(n.n, 0, "nenhum negativo escreveu");

      await withRouter(service, async (baseUrl) => {
        const denied = await post(baseUrl, ctx, "release:revert", { reason: "X", reference: "OF", client_action_id: randomUUID() }, ctx.revokerId);
        assert.equal(denied.status, 403, "sem impound:transition a rota recusa");
      });
      const [m] = await admin.$queryRaw`SELECT count(*)::int AS n FROM release_authority_reversals WHERE tenant_id = ${ctx.tenantId}::uuid`;
      assert.equal(m.n, 0, "403 não escreve");
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-04 pela ROTA: sem ato vigente a resposta é estável e o snapshot do banco é byte-exato", async () => {
    const ctx = await seedRelease(admin, { approved: false });
    try {
      const service = await buildService();
      const beforeSnap = await orderedSnapshot(admin, ctx);
      await withRouter(service, async (baseUrl) => {
        const read = await fetch(`${baseUrl}/api/v1/impound-processes/${ctx.processId}/release`, {
          headers: { "x-tenant-id": ctx.tenantId, "x-user-id": ctx.revokerId, "x-role": "tenant_admin", "x-permissions": "impound:read" },
        });
        const expectedVersion = (await read.json() as { data: { version: string } }).data.version;
        const consume = await fetch(`${baseUrl}/api/v1/impound-processes/${ctx.processId}/release/consume`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-tenant-id": ctx.tenantId, "x-user-id": ctx.revokerId, "x-role": "tenant_admin", "x-permissions": "impound:transition" },
          body: JSON.stringify({ expected_version: expectedVersion }),
        });
        assert.equal(consume.status, 409, "consume recusa sem ato vigente");
        const body = JSON.parse(await consume.text()) as { error?: { reason?: string } };
        assert.equal(body.error?.reason, "release_authority_missing");
      });
      assert.deepEqual(await orderedSnapshot(admin, ctx), beforeSnap, "erro não muda nenhuma tabela comparada");
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-23 positivo e negativo PELA ROTA comparando resposta e banco", async () => {
    const ctx = await seedRelease(admin, { approved: true });
    try {
      const service = await buildService();
      await withRouter(service, async (baseUrl) => {
        const deniedPort = await post(baseUrl, ctx, "release:revert", { reason: "X", reference: "OF", client_action_id: randomUUID() }, ctx.revokerId);
        assert.equal(deniedPort.status, 403, "porta ausente recusada");
        const self = await post(baseUrl, ctx, "release:revert,impound:transition", { reason: "X", reference: "OF", client_action_id: randomUUID() }, ctx.approverId);
        assert.equal(self.status, 409, "auto-reversão recusada");
        const noReason = await post(baseUrl, ctx, "release:revert,impound:transition", { reason: "", reference: "OF", client_action_id: randomUUID() }, ctx.revokerId);
        assert.equal(noReason.status, 400, "motivo ausente recusado");
        const ok = await post(baseUrl, ctx, "release:revert,impound:transition", { reason: "Reanálise", reference: "OF-APROV", client_action_id: randomUUID() }, ctx.revokerId);
        assert.equal(ok.status, 200, "positivo aceito");
      });
      const [n] = await admin.$queryRaw`SELECT count(*)::int AS n FROM release_authority_reversals WHERE tenant_id = ${ctx.tenantId}::uuid`;
      assert.equal(n.n, 1, "só o positivo escreveu");
      const [rel] = await admin.$queryRaw`SELECT status, authority_approved_at, authority_approved_by FROM impound_releases WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.releaseId}::uuid`;
      assert.equal(rel.status, "REVOKED");
      assert.ok(rel.authority_approved_at instanceof Date);
      assert.equal(rel.authority_approved_by, ctx.approverId, "autoria da aprovação é preservada");
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-G01 revogação pela rota retoma diárias futuras sem cobrar o intervalo congelado", async () => {
    const ctx = await seedRelease(admin, { approved: true });
    const dayMs = 24 * 60 * 60 * 1000;
    const enteredAt = new Date(Date.now() - 5 * dayMs);
    const frozenAt = new Date(Date.now() - 3 * dayMs);
    try {
      await admin.$executeRaw`
        UPDATE impound_processes SET entered_at = ${enteredAt}, frozen_at = ${frozenAt}
        WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid
      `;
      const charges = new RlsPrismaChargeRepository(runtime);
      const statement = new ChargeService(charges, async () => undefined);
      const actor = { tenantId: ctx.tenantId, userId: ctx.revokerId, roles: [], permissions: [] };
      const before = await statement.getStatement(actor, ctx.processId);
      assert.equal(before.asOfSource, "frozen");
      assert.equal(before.asOf, frozenAt.toISOString());

      const service = await buildService();
      await withRouter(service, async (baseUrl) => {
        const result = await post(baseUrl, ctx, "release:revert,impound:transition", { reason: "Reanálise", reference: "OF-APROV", client_action_id: randomUUID() }, ctx.revokerId);
        assert.equal(result.status, 200, result.text);
      });

      const [process] = await admin.$queryRaw<Array<{ status: string; frozen_at: Date | null }>>`
        SELECT status, frozen_at FROM impound_processes
        WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid
      `;
      assert.equal(process.status, "ACTIVE_CUSTODY");
      assert.equal(process.frozen_at, null, "a custódia reaberta sai do congelamento");
      assert.ok((await charges.listAccrualCandidates(ctx.tenantId, 100)).includes(ctx.processId), "o sweep volta a selecionar o processo");

      const [suspension] = await admin.$queryRaw<Array<{ started_at: Date; ended_at: Date }>>`
        SELECT started_at, ended_at FROM impound_daily_suspensions
        WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid
      `;
      assert.ok(suspension, "o intervalo congelado permanece fora das diárias");
      assert.equal(suspension.started_at.toISOString(), frozenAt.toISOString());
      assert.ok(suspension.ended_at.getTime() >= frozenAt.getTime());

      const after = await statement.getStatement(actor, ctx.processId);
      assert.equal(after.asOfSource, "now");
      assert.ok(new Date(after.asOf).getTime() > frozenAt.getTime(), "o demonstrativo avança além do instante antigo");
      assert.ok(Math.abs(new Date(after.asOf).getTime() - suspension.ended_at.getTime()) < 60_000, "a suspensão termina na revogação");
      assert.ok(before.cap && after.cap, "o demonstrativo conserva a projeção das diárias");
      assert.ok(after.cap.nDue <= before.cap.nDue + 1, "o intervalo congelado não vira diárias retroativas");
      const future = await statement.getStatement(actor, ctx.processId, new Date(suspension.ended_at.getTime() + 2 * dayMs));
      assert.ok(future.cap, "a projeção futura está disponível");
      assert.ok(future.cap.nDue > after.cap.nDue, "diárias futuras voltam a acumular");
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-12 duas chamadas, replay e corrida — uma revogação só e um delta só", async () => {
    const ctx = await seedRelease(admin, { approved: true });
    let releaseHolder: (() => void) | undefined;
    try {
      const service = await buildService();
      const attempt = () => service.revert({ tenantId: ctx.tenantId, userId: ctx.revokerId }, ctx.processId, { reason: "Reanálise", reference: "OF", client_action_id: randomUUID() });

      let signalReady!: () => void;
      const ready = new Promise<void>((resolve) => { signalReady = resolve; });
      let doRelease!: () => void;
      const mayCommit = new Promise<void>((resolve) => { doRelease = resolve; });
      releaseHolder = () => doRelease();
      const holder = captureSettled(
        runtime.$transaction(async (tx) => {
          await setTenantRlsContext(tx, ctx.tenantId);
          await tx.$queryRaw`SELECT id FROM impound_processes WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid FOR UPDATE`;
          signalReady();
          await mayCommit;
        }),
      );
      await ready;

      const first = captureSettled(attempt());
      const second = captureSettled(attempt());
      await waitForOwnBlockedStatement(runtime, {
        applicationName: APP_NAME,
        fragment: "impound_processes",
        label: "segunda revogação presa no lock do processo",
      });
      releaseHolder();
      await holder;

      const outcomes = await Promise.all([first, second]);
      const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
      const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
      assert.equal(fulfilled.length, 1, "uma das chamadas vence");
      assert.equal(rejected.length, 1, "uma das chamadas é recusada");
      const err = (rejected[0] as { status: "rejected"; reason: unknown }).reason as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 409, "a recusa é conflito");
      assert.ok(["concurrent_custody_append", "release_already_revoked", "release_not_active"].includes(err.reason ?? ""), `razão inesperada: ${err.reason}`);

      const [n] = await admin.$queryRaw`SELECT count(*)::int AS n FROM release_authority_reversals WHERE tenant_id = ${ctx.tenantId}::uuid`;
      assert.equal(n.n, 1, "uma revogação só");
      const [ev] = await admin.$queryRaw`SELECT count(*)::int AS n FROM custody_events WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid AND type = 'STATUS_CHANGE'`;
      assert.equal(ev.n, 2, "evento inicial + UM delta de revogação");

      await assert.rejects(
        () => admin.$executeRaw`
          INSERT INTO release_authority_reversals (tenant_id, release_id, reverses_decision_id, decision, actor_user_id, reason, reference, decided_at)
          VALUES (${ctx.tenantId}::uuid, ${ctx.releaseId}::uuid, ${ctx.decisionId}::uuid, 'REVOKED', ${ctx.revokerId}::uuid, 'Replay', 'OF-REPLAY', now())
        `,
        /duplicate key|23505|unique/i,
        "o único por decisão segura o replay no banco",
      );
    } finally {
      releaseHolder?.();
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-13 injeção de erro pela rota antes do commit deixa tabelas ordenadas byte-exatas", async () => {
    const ctx = await seedRelease(admin, { approved: true, corruptHash: true });
    try {
      await admin.$executeRaw`
        UPDATE impound_processes SET frozen_at = ${new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)}
        WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid
      `;
      const service = await buildService();
      const before = await orderedSnapshot(admin, ctx);
      await withRouter(service, async (baseUrl) => {
        const res = await post(baseUrl, ctx, "release:revert,impound:transition", { reason: "Reanálise", reference: "OF", client_action_id: randomUUID() }, ctx.revokerId);
        assert.ok([409, 500].includes(res.status), `falha no append da cadeia recusa a revogação (status=${res.status})`);
      });
      assert.deepEqual(await orderedSnapshot(admin, ctx), before, "erro não altera revogação, custódia, suspensão ou cobrança");
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-10 apresentação encerra a obrigação sem reabrir custódia e sem diária", async () => {
    const ctx = await seedRelease(admin, { approved: true });
    try {
      const [proof] = await admin.$queryRaw`
        INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata)
        SELECT tenant_id, 'impound_presentation', id, 'https://example.invalid/comprovante', 'stored', '{}'::jsonb
        FROM impound_presentations WHERE tenant_id = ${ctx.tenantId}::uuid AND release_id = ${ctx.releaseId}::uuid
        RETURNING id
      `;
      const [p] = await admin.$queryRaw`
        UPDATE impound_presentations
        SET presented_at = now(), presented_by = ${ctx.revokerId}::uuid,
            presented_reason = 'Veículo conferido', closure_proof_id = ${proof.id}::uuid
        WHERE tenant_id = ${ctx.tenantId}::uuid AND release_id = ${ctx.releaseId}::uuid RETURNING id
      `;
      assert.ok(p?.id, "apresentação registrada");
      const [proc] = await admin.$queryRaw`SELECT status FROM impound_processes WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid`;
      assert.equal(proc.status, "RELEASE_IN_PROGRESS", "custódia não é reaberta");
      const [dailies] = await admin.$queryRaw`SELECT count(*)::int AS n FROM process_charges WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid AND kind = 'DAILY'`;
      assert.equal(dailies.n, 0, "nenhuma diária nova é gerada pela apresentação");
    } finally {
      await teardownTenant(admin, ctx.tenantId);
    }
  });

  test("T-02 RLS: duas credenciais de unidades do mesmo órgão enxergam; fora do órgão/tenant 404 uniforme", async () => {
    const org = await seedOrg(admin);
    try {
      const service = await buildApprovalService(org.tenantId);
      const listRoot = await service.listApprovals({ authorization: `Bearer ${org.tokenRoot}`, ip: "203.0.113.10" });
      assert.equal(listRoot.kind, "ok");
      assert.equal((listRoot as any).items.length, 1);
      const listChild = await service.listApprovals({ authorization: `Bearer ${org.tokenChild}`, ip: "203.0.113.10" });
      assert.equal((listChild as any).items.length, 1, "credencial da filha vê o processo da unidade filha");
      const decideOut = await service.decide({ authorization: `Bearer ${org.tokenOut}`, processId: org.processId, body: { decision: "APPROVE", reference: "OF", note: "x" }, ip: "203.0.113.10" });
      assert.equal(decideOut.kind, "not_found");
      const outer = await buildApprovalService(org.tenantBId);
      const decideCross = await outer.decide({ authorization: `Bearer ${org.tokenB}`, processId: org.processId, body: { decision: "APPROVE", reference: "OF", note: "x" }, ip: "203.0.113.10" });
      assert.equal(decideCross.kind, "not_found");
    } finally {
      await teardownTenant(admin, org.tenantId);
      await teardownTenant(admin, org.tenantBId);
    }
  });
  test("M05-08a T-D09: fila pública persistida conserva a apresentação notificada pendente", async () => {
    const org = await seedOrg(admin);
    try {
      const dueAt = new Date("2026-12-01T12:00:00Z");
      const issuedAt = new Date("2026-12-03T12:00:00Z");
      const now = new Date("2026-12-05T00:00:00Z");
      await admin.$executeRaw`
        UPDATE impound_releases SET kind = 'FOR_REPAIR', status = 'AUTHORIZED', repair_deadline = ${dueAt}
        WHERE tenant_id = ${org.tenantId}::uuid AND id = ${org.releaseId}::uuid
      `;
      await admin.$executeRaw`
        UPDATE impound_processes SET status = 'RELEASED_FOR_REPAIR'
        WHERE tenant_id = ${org.tenantId}::uuid AND id = ${org.processId}::uuid
      `;
      const [notice] = await admin.$queryRaw`
        INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel)
        VALUES (${org.tenantId}::uuid, ${org.processId}::uuid, 'REPAIR_PRESENTATION_OVERDUE', 'ISSUED', ${dueAt}, ${issuedAt}, 'IN_PERSON')
        RETURNING id
      `;
      const [presentation] = await admin.$queryRaw`
        INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at, notification_id)
        VALUES (${org.tenantId}::uuid, ${org.processId}::uuid, ${org.releaseId}::uuid, ${dueAt}, ${notice.id}::uuid)
        RETURNING id
      `;
      const { PrismaAuthorityPortalQueueRepository } = await import("../src/modules/authority/authority-portal-queue.repository.js");
      const queue = new PrismaAuthorityPortalQueueRepository(admin);
      const input = { tenantId: org.tenantId, unitIds: [org.childUnitId], now, limit: 1, offset: 0 };
      const page = await queue.listPresentations(input);
      assert.equal(page.total, 1);
      assert.deepEqual(page.items.map(item => [item.presentationId, item.processId, item.dueAt, item.state, item.overdue]), [
        [presentation.id, org.processId, dueAt, "NOTIFIED", true],
      ]);
      assert.deepEqual(await queue.listPresentations({ ...input, offset: 1 }), { items: [], total: 1 });
    } finally {
      await teardownTenant(admin, org.tenantId);
      await teardownTenant(admin, org.tenantBId);
    }
  });
  // ── infra ─────────────────────────────────────────────────────────────────────────────────────────────────────
}

type Seed = {
  tenantId: string;
  processId: string;
  releaseId: string;
  decisionId: string;
  credentialId: string;
  approverId: string;
  revokerId: string;
};

async function seedRelease(admin: any, opts: { approved: boolean; corruptHash?: boolean }): Promise<Seed> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  const tenant = await admin.$queryRaw`INSERT INTO tenants (name, slug) VALUES (${`M0905 ${suffix}`}, ${`leg-m0905-${suffix}`}) RETURNING id`;
  const tenantId = tenant[0].id;
  const [approver] = await admin.$queryRaw`INSERT INTO users (tenant_id, name, email) VALUES (${tenantId}::uuid, 'Aprovador', ${`aprovador-${suffix}@example.test`}) RETURNING id`;
  const [revoker] = await admin.$queryRaw`INSERT INTO users (tenant_id, name, email) VALUES (${tenantId}::uuid, 'Revogador', ${`revogador-${suffix}@example.test`}) RETURNING id`;
  // recorte-patio-03r semente: concessão ORGANIZATION aos usuários que agem (só semente; nenhuma asserção muda).
  await admin.$executeRaw`
    INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
    VALUES (${tenantId}::uuid, ${approver.id}::uuid, 'ORGANIZATION', ${approver.id}::uuid, ${approver.id}::uuid),
           (${tenantId}::uuid, ${revoker.id}::uuid, 'ORGANIZATION', ${revoker.id}::uuid, ${revoker.id}::uuid)
  `;
  // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
  const [unit] = await admin.$queryRaw`INSERT INTO authority_units (tenant_id, kind, name, is_active) VALUES (${tenantId}::uuid, 'ORGAO', ${`Unidade ${suffix}`}, true) RETURNING id`;
  const [credential] = await admin.$queryRaw`INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES (${tenantId}::uuid, 'Orgao de Teste', ${`cred-${suffix}`}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unit.id}::uuid) RETURNING id`;
  const [profile] = await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantId}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id`;
  const [catalog] = await admin.$queryRaw`INSERT INTO service_catalog (tenant_id, name, service_type, custody_profile_id) VALUES (${tenantId}::uuid, ${`Remoção ${suffix}`}, 'reboque', ${profile.id}::uuid) RETURNING id`;
  const [workOrder] = await admin.$queryRaw`INSERT INTO work_orders (tenant_id, code, title, status, completed_at, service_catalog_id) VALUES (${tenantId}::uuid, ${`WO-${suffix}`}, 'Remoção', 'completed', now(), ${catalog.id}::uuid) RETURNING id`;
  const [process] = await admin.$queryRaw`
    INSERT INTO impound_processes (tenant_id, profile_id, service_order_id, origin_authority, vehicle_plate, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
    VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${workOrder.id}::uuid, 'Autoridade solicitante', ${`PLA-${suffix}`}, false, NULL, 'RELEASE_IN_PROGRESS', now(), 1, ${"b".repeat(64)})
    RETURNING id
  `;
  await admin.$executeRaw`
    INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
    VALUES (${tenantId}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"RELEASE_IN_PROGRESS"}'::jsonb, now(), ${"a".repeat(64)}, ${"b".repeat(64)})
  `;
  const [release] = await admin.$queryRaw`
    INSERT INTO impound_releases (tenant_id, process_id, kind, status, recipient_name, authority_approved_by, authority_approved_at)
    VALUES (${tenantId}::uuid, ${process.id}::uuid, 'STANDARD', ${opts.approved ? "AUTHORIZED" : "IN_PROGRESS"}, 'Fulano de Tal', NULL, NULL)
    RETURNING id
  `;
  if (opts.approved) {
    await admin.$executeRaw`
      UPDATE impound_releases SET authority_approved_by = ${approver.id}::uuid, authority_approved_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${release.id}::uuid
    `;
  }
  let decisionId = "";
  if (opts.approved) {
    const [d] = await admin.$queryRaw`INSERT INTO release_authority_decisions (tenant_id, release_id, credential_id, decision, decided_at) VALUES (${tenantId}::uuid, ${release.id}::uuid, ${credential.id}::uuid, 'APPROVED', now()) RETURNING id`;
    decisionId = d.id;
  }
  if (opts.approved) {
    await admin.$executeRaw`
      INSERT INTO impound_presentations (tenant_id, process_id, release_id, due_at)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, ${release.id}::uuid, now() + interval '7 days')
    `;
  }
  if (opts.corruptHash) {
    await admin.$executeRaw`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 2, 'STATUS_CHANGE', '{"from":null,"to":"RELEASE_IN_PROGRESS"}'::jsonb, now(), ${"b".repeat(64)}, ${"c".repeat(64)})
    `;
  }
  return { tenantId, processId: process.id, releaseId: release.id, decisionId, credentialId: credential.id, approverId: approver.id, revokerId: revoker.id };
}

function revertInput(ctx: Seed) {
  return { tenantId: ctx.tenantId, processId: ctx.processId, releaseId: ctx.releaseId, expectedFrom: "RELEASE_IN_PROGRESS", reason: "Reanálise", reference: "OF-APROV", actorUserId: ctx.revokerId, clientActionId: randomUUID(), requestHash: "a".repeat(64), occurredAt: new Date() } as any;
}

async function buildService(): Promise<ReleaseService> {
  const { ReleaseService } = await import("../src/modules/release/release.service.js");
  const impound = {
    async findProcessById(tenantId: string, processId: string): Promise<any> {
      return withTenantRls(runtime, tenantId, async (tx) => {
        const rows = await tx.$queryRaw<any[]>`
          SELECT id, tenant_id, status, yard_id, profile_id, entered_at, frozen_at
          FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
        `;
        if (!rows[0]) return undefined;
        const r = rows[0];
        return { id: r.id, tenantId: r.tenant_id, status: r.status, yardId: r.yard_id, profileId: r.profile_id, enteredAt: r.entered_at, frozenAt: r.frozen_at };
      });
    },
  };
  const chargeState = async () => ({ debtsSettled: true, reconciliationConsistent: true, settledTotal: "0.00", overAccruedDailyIds: [], persistedDailyCount: 0, nDueNow: 0, nAccrueAtFreeze: 0, dailyShortfall: 0, exigibleCount: 0 });
  const closeDailies = async () => ({ errors: 0 });
  return new ReleaseService(repo, impound as any, chargeState, closeDailies, undefined, { accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } } as never);
}

async function buildApprovalService(tenantId: string): Promise<any> {
  const { PrismaAuthorityReleaseApprovalRepository } = await import("../src/modules/authority/authority-release-approval.repository.js");
  const { PrismaAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
  const { PrismaAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");
  const { AuthorityReleaseApprovalService } = await import("../src/modules/authority/authority-release-approval.service.js");
  const { PrismaPortalAccessLogRepository, AntiAbuse } = await import("../src/modules/portal-shared/index.js");
  return new AuthorityReleaseApprovalService({
    tenantId,
    credentials: new PrismaAuthorityCredentialRepository(runtime),
    units: new PrismaAuthorityUnitRepository(runtime),
    approvals: new PrismaAuthorityReleaseApprovalRepository(runtime),
    accessLog: new PrismaPortalAccessLogRepository(runtime),
    antiAbuse: new AntiAbuse({ ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 }, plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 }, readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 }, baseDifficulty: 2, maxDifficulty: 4, failuresPerStep: 1, failureWindowMs: 60_000 }),
    logSecret: "m0905-approval-log-secret",
    sessionSecret: "m0905-approval-session-secret",
    minLatencyMs: 0,
  });
}

async function withRouter(service: any, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const express = (await import("express")).default;
  const { tenantContextMiddleware } = await import("../src/modules/core-saas/middleware/tenant-context.middleware.js");
  const { createReleaseRouter } = await import("../src/modules/release/release.routes.js");
  const app = express();
  app.use(express.json());
  app.use(tenantContextMiddleware);
  app.use("/api/v1", createReleaseRouter(async () => service));
  const server: Server = app.listen(0);
  try {
    const address = server.address() as { port: number };
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function post(baseUrl: string, ctx: Seed, permissions: string, body: unknown, userId: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${baseUrl}/api/v1/impound-processes/${ctx.processId}/release/revert`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tenant-id": ctx.tenantId, "x-user-id": userId, "x-role": "legacy_yard_supervisor", "x-permissions": permissions },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}
async function orderedSnapshot(admin: any, ctx: Seed): Promise<Record<string, unknown>> {
  const rows = await admin.$queryRawUnsafe(`
    SELECT
      (SELECT coalesce(json_agg(t ORDER BY t.id), '[]') FROM (SELECT id, tenant_id, release_id, reverses_decision_id, decision, actor_credential_id, actor_user_id, reason, reference, decided_at, created_at FROM release_authority_reversals WHERE tenant_id = '${ctx.tenantId}'::uuid) t) AS reversals,
      (SELECT coalesce(json_agg(t ORDER BY t.id), '[]') FROM (SELECT id, tenant_id, process_id, kind, status, authority_approved_at, authority_approved_by, authority_credential_id, recipient_name FROM impound_releases WHERE tenant_id = '${ctx.tenantId}'::uuid) t) AS releases,
      (SELECT coalesce(json_agg(t ORDER BY t.id), '[]') FROM (SELECT id, tenant_id, release_id, credential_id, decision, reference, note, decided_at FROM release_authority_decisions WHERE tenant_id = '${ctx.tenantId}'::uuid) t) AS decisions,
      (SELECT coalesce(json_agg(t ORDER BY t.id), '[]') FROM (SELECT id, tenant_id, status, frozen_at FROM impound_processes WHERE tenant_id = '${ctx.tenantId}'::uuid) t) AS processes,
      (SELECT coalesce(json_agg(t ORDER BY t.id), '[]') FROM (SELECT id, tenant_id, process_id, started_at, ended_at, reason FROM impound_daily_suspensions WHERE tenant_id = '${ctx.tenantId}'::uuid) t) AS suspensions,
      (SELECT coalesce(json_agg(t ORDER BY t.seq), '[]') FROM (SELECT tenant_id, process_id, seq, type, payload, hash FROM custody_events WHERE tenant_id = '${ctx.tenantId}'::uuid) t) AS events,
      (SELECT coalesce(json_agg(t ORDER BY t.id), '[]') FROM (SELECT id, tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at FROM process_charges WHERE tenant_id = '${ctx.tenantId}'::uuid) t) AS charges
  `);
  return JSON.parse(JSON.stringify(rows[0]));
}

async function md5Decision(admin: any, ctx: Seed): Promise<string> {
  const [row] = await admin.$queryRaw`SELECT md5((id::text || decision::text || coalesce(reference,'') || coalesce(note,'') || decided_at::text)) AS h FROM release_authority_decisions WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.decisionId}::uuid`;
  return row.h;
}

async function processHead(admin: any, ctx: Seed): Promise<{ seq: number; hash: string; latestEventHash: string }> {
  const [p] = await admin.$queryRaw`SELECT custody_seq_head::int AS seq, custody_hash_head AS hash FROM impound_processes WHERE tenant_id = ${ctx.tenantId}::uuid AND id = ${ctx.processId}::uuid`;
  const [e] = await admin.$queryRaw`SELECT hash FROM custody_events WHERE tenant_id = ${ctx.tenantId}::uuid AND process_id = ${ctx.processId}::uuid ORDER BY seq DESC LIMIT 1`;
  return { seq: p.seq, hash: p.hash, latestEventHash: e.hash };
}

type OrgSeed = { tenantId: string; tenantBId: string; processId: string; releaseId: string; childUnitId: string; tokenRoot: string; tokenChild: string; tokenOut: string; tokenB: string };

async function seedOrg(admin: any): Promise<OrgSeed> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  const { signAuthoritySession } = await import("../src/modules/portal-shared/index.js");
  const secret = "m0905-approval-session-secret";
  const tenant = await admin.$queryRaw`INSERT INTO tenants (name, slug) VALUES (${`Orgao A ${suffix}`}, ${`leg-org-a-${suffix}`}) RETURNING id`;
  const tenantId = tenant[0].id;
  const tenantB = await admin.$queryRaw`INSERT INTO tenants (name, slug) VALUES (${`Orgao B ${suffix}`}, ${`leg-org-b-${suffix}`}) RETURNING id`;
  const tenantBId = tenantB[0].id;

  const importUnit = async (tid: string, name: string, parent: string | null): Promise<string> => {
    const rows = await admin.$queryRaw`INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, is_active) VALUES (${tid}::uuid, 'ORGAO', ${name}, ${parent ?? null}::uuid, true) RETURNING id`;
    return rows[0].id;
  };
  const importCred = async (tid: string, username: string, unitId: string): Promise<string> => {
    const rows = await admin.$queryRaw`INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES (${tid}::uuid, 'Orgao', ${username}, 'scrypt$1024$8$1$c2FsdA$aGFzaA', ${unitId}::uuid) RETURNING id`;
    return rows[0].id;
  };

  const root = await importUnit(tenantId, "Orgao", null);
  const child = await importUnit(tenantId, "Delegacia", root);
  const out = await importUnit(tenantId, "Outro orgao", null);
  const b = await importUnit(tenantBId, "Orgao B", null);
  const credRoot = await importCred(tenantId, `root-${suffix}`, root);
  const credChild = await importCred(tenantId, `child-${suffix}`, child);
  const credOut = await importCred(tenantId, `out-${suffix}`, out);
  const credB = await importCred(tenantBId, `b-${suffix}`, b);

  const [profile] = await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantId}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
  const [catalog] = await admin.$queryRaw`INSERT INTO service_catalog (tenant_id, name, service_type, custody_profile_id) VALUES (${tenantId}::uuid, 'Remoção', 'reboque', ${profile.id}::uuid) RETURNING id`;
  const [workOrder] = await admin.$queryRaw`INSERT INTO work_orders (tenant_id, code, title, status, completed_at, service_catalog_id, authority_unit_id) VALUES (${tenantId}::uuid, ${`WO-${suffix}`}, 'Remoção', 'completed', now(), ${catalog.id}::uuid, ${child}::uuid) RETURNING id`;
  const [process] = await admin.$queryRaw`INSERT INTO impound_processes (tenant_id, profile_id, service_order_id, origin_authority, vehicle_plate, vehicle_unidentified, unidentified_reason, status, entered_at) VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${workOrder.id}::uuid, 'Autoridade solicitante', ${`PLA-${suffix}`}, false, NULL, 'ACTIVE_CUSTODY', now()) RETURNING id`;
  const [release] = await admin.$queryRaw`INSERT INTO impound_releases (tenant_id, process_id, kind, status, recipient_name) VALUES (${tenantId}::uuid, ${process.id}::uuid, 'STANDARD', 'IN_PROGRESS', 'Fulano') RETURNING id`;
  await admin.$executeRaw`INSERT INTO authority_removal_requests (tenant_id, credential_id, work_order_id, plate, status) VALUES (${tenantId}::uuid, ${credChild}::uuid, ${workOrder.id}::uuid, 'ABC1D23', 'DISPATCHED')`;

  return {
    tenantId,
    tenantBId,
    processId: process.id,
    releaseId: release.id,
    childUnitId: child,
    tokenRoot: await signAuthoritySession({ credentialId: credRoot }, { secret }),
    tokenChild: await signAuthoritySession({ credentialId: credChild }, { secret }),
    tokenOut: await signAuthoritySession({ credentialId: credOut }, { secret }),
    tokenB: await signAuthoritySession({ credentialId: credB }, { secret }),
  };
}

async function teardownTenant(admin: any, tenantId: string): Promise<void> {
  await admin.$transaction(async (tx: any) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe(`DELETE FROM release_authority_reversals WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM release_authority_decisions WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM release_requirement_checks WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRaw`DELETE FROM impound_presentation_versions WHERE tenant_id = ${tenantId}::uuid`;
    await tx.$executeRawUnsafe(`DELETE FROM impound_presentations WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRaw`DELETE FROM attachments WHERE tenant_id = ${tenantId}::uuid AND entity_type = 'impound_presentation'`;
    await tx.$executeRaw`DELETE FROM process_notifications WHERE tenant_id = ${tenantId}::uuid AND kind = 'REPAIR_PRESENTATION_OVERDUE'`;
    await tx.$executeRawUnsafe(`DELETE FROM impound_releases WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM authority_removal_requests WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_daily_suspensions WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM work_orders WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM service_catalog WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM authority_credentials WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM authority_units WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM portal_access_logs WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM audit_logs WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM user_access_scopes WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = '${tenantId}'::uuid`);
  });
  await admin.$executeRaw`DELETE FROM tenants WHERE id = ${tenantId}::uuid`;
}
