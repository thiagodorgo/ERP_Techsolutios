import "dotenv/config";

// B-RAP-REPARO-REAPRESENTACAO F1 — prova de isolamento entre organizações (verificação de outra casa, PR #989).
// Camada 1: HTTP do app real sob papel efêmero NOSUPERUSER NOBYPASSRLS (asserido). A organização A tenta corrigir
// (PATCH) e concluir (POST complete) a reapresentação da organização B: 404 idêntico ao de um id inexistente, o
// histórico de versões da B não aparece sob o contexto de A, e nada da B muda (fotografia completa antes/depois).
// Camada 2: o repositório Prisma direto sobre a conexão administrativa (que contorna o RLS), para que a remoção do
// filtro `tenant_id` no repositório fique vermelha mesmo quando o FORCE RLS isola sozinho na camada 1.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL?.trim();

if (!connectionString) {
  test("Reapresentação: correção versionada isolada entre organizações", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("Reapresentação: correção versionada isolada entre organizações", async (t) => {
    const admin = createPrismaClient(connectionString);
    let roleUrl = "";
    const role = await createEphemeralRole(admin, connectionString, (url) => {
      roleUrl = url;
      return createPrismaClient(url);
    });
    process.env.DATABASE_URL = roleUrl;

    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const userA = randomUUID();
    const userB = randomUUID();
    const profileA = randomUUID();
    const profileB = randomUUID();
    const yardA = randomUUID();
    const yardB = randomUUID();
    const processA = randomUUID();
    const processB = randomUUID();
    const releaseA = randomUUID();
    const releaseB = randomUUID();
    const presentationA = randomUUID();
    const presentationB = randomUUID();
    let server: Server | undefined;
    let baseUrl = "";

    const seed = async (tenantId: string, userId: string, profileId: string, yardId: string, processId: string, releaseId: string, presentationId: string, suffix: string, plate: string) => {
      await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $3)", tenantId, `Organização ${suffix}`, `b-rap-iso-${suffix}-${tenantId.slice(0, 8)}`);
      await admin.$executeRawUnsafe("INSERT INTO users (id, tenant_id, name, email) VALUES ($1::uuid, $2::uuid, $3, $4)", userId, tenantId, `Usuário ${suffix}`, `b-rap-iso-${suffix}-${userId.slice(0, 8)}@example.invalid`);
      await admin.$executeRawUnsafe("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, $3, 'PUBLIC_AGREEMENT')", profileId, tenantId, `Perfil ${suffix}`);
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
      await admin.$executeRawUnsafe("INSERT INTO yards (id, tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $5::uuid, $3, $4)", yardId, tenantId, `Pátio ${suffix}`, `Endereço ${suffix}`, branchId);
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)",
        tenantId, userId, yardId,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, jurisdiction_profile_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'AUTHORITY', $3::uuid, $2::uuid, $2::uuid)",
        tenantId, userId, profileId,
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_processes
           (id, tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, vehicle_unidentified, status, entered_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, 'Autoridade de teste', false, 'RELEASED_FOR_REPAIR', $6::timestamptz)`,
        processId, tenantId, profileId, yardId, plate, new Date("2026-12-01T12:00:00.000Z"),
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, repair_deadline) VALUES ($1::uuid, $2::uuid, $3::uuid, 'FOR_REPAIR', 'AUTHORIZED', $4::timestamptz)",
        releaseId, tenantId, processId, new Date("2026-12-20T12:00:00.000Z"),
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO impound_presentations (id, tenant_id, process_id, release_id, due_at, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::timestamptz, $6::uuid, $6::uuid)",
        presentationId, tenantId, processId, releaseId, new Date("2026-12-20T12:00:00.000Z"), userId,
      );
    };
    const headers = (tenantId: string, userId: string) => ({
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": userId,
      "x-role": "manager",
      "x-permissions": "presentation:read,presentation:manage,impound:read",
    });
    const request = async (method: string, path: string, tenantId: string, userId: string, body?: Record<string, unknown>) => {
      const response = await fetch(`${baseUrl}${path}`, { method, headers: headers(tenantId, userId), ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text();
      let parsed: unknown = text;
      try { parsed = JSON.parse(text); } catch { /* corpo não JSON fica como texto */ }
      return { status: response.status, body: parsed };
    };
    // Fotografia COMPLETA de tudo o que é da organização B e pode mudar por correção ou conclusão.
    const snapshotB = async () => {
      const presentation = await admin.impoundPresentation.findUniqueOrThrow({ where: { id: presentationB } });
      const versions = await admin.impoundPresentationVersion.findMany({ where: { presentation_id: presentationB }, orderBy: [{ recorded_at: "asc" }, { id: "asc" }] });
      const events = await admin.custodyEvent.findMany({ where: { process_id: processB }, orderBy: { seq: "asc" } });
      const process = await admin.impoundProcess.findUniqueOrThrow({ where: { id: processB } });
      const audits = await admin.auditLog.findMany({ where: { tenant_id: tenantB }, orderBy: { id: "asc" } });
      const foreignVersions = await admin.impoundPresentationVersion.count({ where: { presentation_id: presentationB, NOT: { tenant_id: tenantB } } });
      return JSON.parse(JSON.stringify({ presentation, versions, events, process, audits, foreignVersions })) as Record<string, unknown>;
    };
    // Leitura do histórico de versões como o papel de runtime (sem bypass), com o GUC de uma organização.
    const versionsSeenBy = (tenantId: string, presentationId: string) =>
      role.client.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", tenantId);
        return tx.$queryRawUnsafe<Array<{ id: string; tenant_id: string }>>(
          "SELECT id, tenant_id::text AS tenant_id FROM impound_presentation_versions WHERE presentation_id = $1::uuid",
          presentationId,
        );
      });

    try {
      const [{ su, bypass }] = await role.client.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>("SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user");
      assert.deepEqual({ su, bypass }, { su: false, bypass: false }, "o papel do app no teste é NOSUPERUSER NOBYPASSRLS");
      const [{ force }] = await admin.$queryRawUnsafe<Array<{ force: boolean }>>("SELECT relforcerowsecurity AS force FROM pg_class WHERE relname = 'impound_presentation_versions'");
      assert.equal(force, true, "impound_presentation_versions com FORCE RLS");

      await seed(tenantA, userA, profileA, yardA, processA, releaseA, presentationA, "a", "AAA1A11");
      await seed(tenantB, userB, profileB, yardB, processB, releaseB, presentationB, "b", "BBB1B11");

      const { createApp } = await import("../src/app.js");
      server = createApp().listen(0);
      if (!server.listening) await new Promise<void>((resolve) => server!.once("listening", resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

      const targetB = `/api/v1/impound-processes/${processB}/presentations/${presentationB}`;
      // Histórico de versões da B semeado direto (mestre na versão 2 + uma linha de versão). Não passa pelo PATCH
      // da B porque isso grava em custody_events, onde outra suíte paralela instala/derruba um gatilho global de
      // falha injetada (b_rap_reparo_fail_event) — no CI isso devolveu 400 à B (run 50589401792).
      await admin.$executeRawUnsafe(
        `INSERT INTO impound_presentation_versions (
          id, tenant_id, presentation_id, previous_due_at, due_at, reason, recorded_by, recorded_at,
          process_id, version, kind, snapshot, previous_version_id
        )
        SELECT $1::uuid, tenant_id, presentation_id, $4::timestamptz, $5::timestamptz, $6, $7::uuid, $8::timestamptz,
               process_id, 2, 'CORRECTION', snapshot || jsonb_build_object('dueAt', $9::text), id
        FROM impound_presentation_versions
        WHERE tenant_id = $2::uuid AND presentation_id = $3::uuid AND version = 1`,
        randomUUID(), tenantB, presentationB, new Date("2026-12-20T12:00:00.000Z"), new Date("2026-12-22T12:00:00.000Z"), "Correção legítima da própria organização", userB, new Date("2026-12-19T12:00:00.000Z"), "2026-12-22T12:00:00.000Z",
      );
      await admin.$executeRawUnsafe(
        "UPDATE impound_presentations SET due_at = $1::timestamptz, version = 2, updated_by = $2::uuid WHERE tenant_id = $3::uuid AND id = $4::uuid",
        new Date("2026-12-22T12:00:00.000Z"), userB, tenantB, presentationB,
      );
      assert.equal((await versionsSeenBy(tenantB, presentationB)).length, 2, "controle positivo: B vê a própria versão sob o papel sem bypass");

      const before = await snapshotB();
      assert.equal((before.versions as unknown[]).length, 2);

      await t.test("camada 1 (HTTP, papel sem bypass): A não corrige nem conclui a reapresentação da B", async () => {
        const correction = { due_at: "2026-12-30T12:00:00.000Z", reason: "Tentativa de outra organização", expected_version: 2 };
        const ghost = await request("PATCH", `/api/v1/impound-processes/${randomUUID()}/presentations/${randomUUID()}`, tenantA, userA, correction);
        assert.equal(ghost.status, 404, JSON.stringify(ghost.body));

        for (const path of [
          targetB,
          `/api/v1/impound-processes/${processA}/presentations/${presentationB}`,
          `/api/v1/impound-processes/${processB}/presentations/${presentationA}`,
        ]) {
          const denied = await request("PATCH", path, tenantA, userA, correction);
          assert.equal(denied.status, 404, `${path} ${JSON.stringify(denied.body)}`);
          assert.deepEqual(denied.body, ghost.body, "404 da B é indistinguível do 404 de um id inexistente");
          const deniedV1 = await request("PATCH", path, tenantA, userA, { ...correction, expected_version: 1 });
          assert.equal(deniedV1.status, 404, "versão errada também não revela existência (sem 409)");
          assert.deepEqual(deniedV1.body, ghost.body);
        }

        const ghostComplete = await request("POST", `/api/v1/impound-processes/${randomUUID()}/presentations/${randomUUID()}/complete`, tenantA, userA);
        assert.equal(ghostComplete.status, 404, JSON.stringify(ghostComplete.body));
        const deniedComplete = await request("POST", `${targetB}/complete`, tenantA, userA);
        assert.equal(deniedComplete.status, 404, JSON.stringify(deniedComplete.body));
        assert.deepEqual(deniedComplete.body, ghostComplete.body, "complete da B pela A: 404 indistinguível");

        const list = await request("GET", "/api/v1/impound-presentations", tenantA, userA);
        assert.equal(list.status, 200, JSON.stringify(list.body));
        const ids = (list.body as { items: Array<{ id: string }> }).items.map((item) => item.id);
        assert.ok(!ids.includes(presentationB), "a lista de A não traz a reapresentação da B");
        assert.ok(ids.includes(presentationA), "controle positivo: a lista de A traz a própria");

        const history = await request("GET", `/api/v1/impound-processes/${processB}/custody-history`, tenantA, userA);
        assert.equal(history.status, 404, `histórico de custódia da B pela A: ${JSON.stringify(history.body)}`);
        assert.ok(!JSON.stringify(history.body).includes("due_at_corrected"));

        assert.deepEqual(await versionsSeenBy(tenantA, presentationB), [], "o histórico de versões da B não aparece sob o contexto de A");
        assert.deepEqual(await snapshotB(), before, "nada da B mudou depois das tentativas HTTP da A");
      });

      await t.test("camada 2 (repositório sobre conexão com bypass): o filtro tenant_id barra A sozinho", async () => {
        // Import dinâmico: o módulo carrega `env` e o cliente do app; só depois do DATABASE_URL do papel efêmero.
        const { PrismaPresentationRepository } = await import("../src/modules/impound/impound.presentation-prisma.repository.js");
        const repository = new PrismaPresentationRepository(admin);
        assert.equal(await repository.findById(tenantA, processB, presentationB), undefined, "findById(A, B) não devolve a reapresentação da B");
        await assert.rejects(
          repository.correct({ tenantId: tenantA, processId: processB, presentationId: presentationB, dueAt: new Date("2026-12-30T12:00:00.000Z"), reason: "Tentativa de outra organização", expectedVersion: 2, actorId: userA, occurredAt: new Date() }),
          (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
          "correct(A, B) responde 404",
        );
        await assert.rejects(
          repository.complete({ tenantId: tenantA, processId: processB, presentationId: presentationB, presentedAt: new Date(), actorId: userA }),
          (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
          "complete(A, B) responde 404",
        );
        const listed = await repository.list({ tenantId: tenantA, limit: 100, offset: 0, now: new Date() });
        assert.ok(!listed.items.some((item) => item.id === presentationB), "list(A) não traz a reapresentação da B");
        assert.deepEqual(await snapshotB(), before, "nada da B mudou depois das tentativas pelo repositório");
      });
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const tenantId of [tenantA, tenantB]) {
          for (const table of ["audit_logs", "custody_events", "impound_presentation_versions", "impound_presentations", "user_access_scopes", "impound_releases", "impound_processes", "yards", "branches", "jurisdiction_profiles", "users"]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
          await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        }
      });
      await role.drop();
      await admin.$disconnect();
    }
  });
}
