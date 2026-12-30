import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL?.trim();

if (!connectionString) {
  test("Correção de apresentação é versionada, atômica e isolada", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("Correção de apresentação é versionada, atômica e isolada", async (t) => {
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
    const yardA1 = randomUUID();
    const yardA2 = randomUUID();
    const yardB1 = randomUUID();
    const processA1 = randomUUID();
    const processA2 = randomUUID();
    const processB1 = randomUUID();
    const releaseA1 = randomUUID();
    const releaseA2 = randomUUID();
    const releaseB1 = randomUUID();
    const presentationA1 = randomUUID();
    const presentationA2 = randomUUID();
    const presentationB1 = randomUUID();
    let server: Server | undefined;
    let failureTriggerInstalled = false;

    const seedTenant = async (tenantId: string, userId: string, profileId: string, suffix: string) => {
      await admin.$executeRawUnsafe("INSERT INTO tenants (id, name, slug) VALUES ($1::uuid, $2, $3)", tenantId, `Organização ${suffix}`, `b-rap-${suffix}-${tenantId.slice(0, 8)}`);
      await admin.$executeRawUnsafe("INSERT INTO users (id, tenant_id, name, email) VALUES ($1::uuid, $2::uuid, $3, $4)", userId, tenantId, `Usuário ${suffix}`, `b-rap-${suffix}-${userId.slice(0, 8)}@example.invalid`);
      await admin.$executeRawUnsafe("INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope) VALUES ($1::uuid, $2::uuid, $3, 'PUBLIC_AGREEMENT')", profileId, tenantId, `Perfil ${suffix}`);
    };
    const seedYard = async (tenantId: string, yardId: string, suffix: string) => {
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
      await admin.$executeRawUnsafe("INSERT INTO yards (id, tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $5::uuid, $3, $4)", yardId, tenantId, `Pátio ${suffix}`, `Endereço ${suffix}`, branchId);
    };
    const seedPresentation = async (tenantId: string, userId: string, profileId: string, yardId: string, processId: string, releaseId: string, presentationId: string, plate: string) => {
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
      // O catálogo dá presentation:void ao papel manager (catalog.ts, PRESENTATION_VOID_KEYS);
      // o ato de anular pela rota do J1-ATOS-VERSAO-DB precisa dela para chegar à trava de versão.
      "x-permissions": "presentation:read,presentation:manage,presentation:void",
    });
    const request = async (method: string, path: string, tenantId: string, userId: string, body?: Record<string, unknown>) => {
      const response = await fetch(`${baseUrl}${path}`, { method, headers: headers(tenantId, userId), ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    };
    const snapshot = async () => {
      const presentation = await admin.impoundPresentation.findUniqueOrThrow({ where: { id: presentationA1 } });
      const versions = await admin.impoundPresentationVersion.findMany({ where: { tenant_id: tenantA, presentation_id: presentationA1, kind: "CORRECTION" }, orderBy: { recorded_at: "asc" } });
      const events = await admin.custodyEvent.findMany({ where: { tenant_id: tenantA, process_id: processA1, type: "PRESENTATION" }, orderBy: { seq: "asc" } });
      const process = await admin.impoundProcess.findUniqueOrThrow({ where: { id: processA1 } });
      return {
        dueAt: presentation.due_at.toISOString(),
        version: presentation.version,
        updatedBy: presentation.updated_by,
        presentedAt: presentation.presented_at,
        voidedAt: presentation.voided_at,
        versions: versions.map((row) => ({ previousDueAt: row.previous_due_at.toISOString(), dueAt: row.due_at.toISOString(), reason: row.reason, recordedBy: row.recorded_by })),
        events: events.map((row) => row.payload),
        processStatus: process.status,
        custodySeqHead: process.custody_seq_head,
      };
    };
    let baseUrl = "";

    try {
      const [{ su, bypass }] = await role.client.$queryRawUnsafe<Array<{ su: boolean; bypass: boolean }>>("SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user");
      assert.deepEqual({ su, bypass }, { su: false, bypass: false });

      await seedTenant(tenantA, userA, profileA, "a");
      await seedTenant(tenantB, userB, profileB, "b");
      await seedYard(tenantA, yardA1, "A1");
      await seedYard(tenantA, yardA2, "A2");
      await seedYard(tenantB, yardB1, "B1");
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)",
        tenantA, userA, yardA1,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)",
        tenantB, userB, yardB1,
      );
      await seedPresentation(tenantA, userA, profileA, yardA1, processA1, releaseA1, presentationA1, "AAA1A11");
      await seedPresentation(tenantA, userA, profileA, yardA2, processA2, releaseA2, presentationA2, "AAA2A22");
      await seedPresentation(tenantB, userB, profileB, yardB1, processB1, releaseB1, presentationB1, "BBB1B11");

      // Serviço de produção e repositórios RLS reais: não depender de cabeçalhos que não constroem request.actor.
      const [{ PresentationService }, { RlsPrismaPresentationRepository }, { RlsPrismaImpoundRepository }, { RlsUserAccessScopeRepository }] = await Promise.all([
        import("../src/modules/impound/impound.presentation.service.js"),
        import("../src/modules/impound/impound.presentation-prisma.repository.js"),
        import("../src/modules/impound/impound-prisma.repository.js"),
        import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
      ]);
      const scoped = new PresentationService(
        new RlsPrismaPresentationRepository(role.client), undefined,
        new RlsPrismaImpoundRepository(role.client), new RlsUserAccessScopeRepository(role.client),
      );
      const actorA = { tenantId: tenantA, userId: userA, roles: ["manager"], permissions: ["presentation:void"] } as const;
      const beforeBlocked = await admin.impoundPresentation.findUniqueOrThrow({ where: { id: presentationA2 } });
      const eventsBeforeBlocked = await admin.custodyEvent.findMany({ where: { tenant_id: tenantA, process_id: processA2 }, orderBy: { seq: "asc" } });
      const isHidden = (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 404 && (error as { reason?: string }).reason === "presentation_not_found";
      await assert.rejects(() => scoped.create(actorA, processA2), isHidden);
      await assert.rejects(() => scoped.void(actorA, processA2, presentationA2, { reason: "Duplicidade" }), isHidden);
      assert.deepEqual(await admin.impoundPresentation.findUniqueOrThrow({ where: { id: presentationA2 } }), beforeBlocked);
      assert.deepEqual(await admin.custodyEvent.findMany({ where: { tenant_id: tenantA, process_id: processA2 }, orderBy: { seq: "asc" } }), eventsBeforeBlocked);
      assert.equal((await scoped.create(actorA, processA1)).id, presentationA1, "replay autorizado permanece idempotente");
      const original = await scoped.history(actorA, processA1, presentationA1);
      assert.deepEqual(original.versions.map(({ version, kind }) => [version, kind]), [[1, "ORIGINAL"]]);
      assert.equal(original.versions[0]?.snapshot.dueAt, "2026-12-20T12:00:00.000Z");

      const { createApp } = await import("../src/app.js");
      server = createApp().listen(0);
      if (!server.listening) await new Promise<void>((resolve) => server!.once("listening", resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

      const list = await request("GET", "/api/v1/impound-presentations", tenantA, userA);
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.deepEqual((list.body as { items: Array<{ id: string }> }).items.map((item) => item.id), [presentationA1], "A1 aparece; A2 e B1 ficam fora antes de contar/paginar");
      assert.equal((list.body as { total: number }).total, 1);

      for (const target of [
        `/api/v1/impound-processes/${processA2}/presentations/${presentationA2}`,
        `/api/v1/impound-processes/${processB1}/presentations/${presentationB1}`,
      ]) {
        const denied = await request("PATCH", target, tenantA, userA, { due_at: "2026-12-21T12:00:00.000Z", reason: "Correção bloqueada pelo escopo", expected_version: 1 });
        assert.equal(denied.status, 404, JSON.stringify(denied.body));
      }
      const deniedComplete = await request("POST", `/api/v1/impound-processes/${processA2}/presentations/${presentationA2}/complete`, tenantA, userA);
      assert.equal(deniedComplete.status, 404, JSON.stringify(deniedComplete.body));
      assert.equal((await admin.impoundPresentationVersion.count({ where: { presentation_id: { in: [presentationA2, presentationB1] }, kind: "CORRECTION" } })), 0);

      const forbidden = await fetch(`${baseUrl}/api/v1/impound-processes/${processA1}/presentations/${presentationA1}`, {
        method: "PATCH",
        headers: { ...headers(tenantA, userA), "x-permissions": "presentation:read" },
        body: JSON.stringify({ due_at: "2026-12-21T12:00:00.000Z", reason: "Sem permissão de gestão", expected_version: 1 }),
      });
      assert.equal(forbidden.status, 403, JSON.stringify(await forbidden.json()));

      const [proof] = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata)
        VALUES (${tenantA}::uuid, 'impound_presentation', ${presentationA1}::uuid,
                'https://example.invalid/comprovante', 'stored', '{}'::jsonb) RETURNING id
      `;
      const [notice] = await admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at)
        VALUES (${tenantA}::uuid, ${processA1}::uuid, 'REPAIR_PRESENTATION_OVERDUE', 'DUE', '2026-12-20T12:00:00Z')
        RETURNING id
      `;
      await admin.$executeRaw`
        UPDATE impound_presentations SET notification_id = ${notice.id}::uuid
        WHERE tenant_id = ${tenantA}::uuid AND id = ${presentationA1}::uuid
      `;
      const noticePath = `/api/v1/impound-processes/${processA1}/presentations/${presentationA1}/notify`;
      const notifiedAct = {
        notificationId: notice.id, channel: "IN_PERSON", occurredAt: "2026-12-26T11:00:00Z",
        proofId: proof.id, reason: "Aviso documentado",
      };
      const readNoticeAct = async () => {
        const [row] = await admin.$queryRaw<Array<{ status: string; issue_proof_id: string | null; issued_count: number; outbox_count: number; dispatch_count: number }>>`
          SELECT n.status, n.issue_proof_id,
            (SELECT count(*)::int FROM custody_events e
             WHERE e.tenant_id = n.tenant_id AND e.process_id = n.process_id
               AND e.type = 'NOTIFICATION' AND e.payload->>'event' = 'issued') AS issued_count,
            (SELECT count(*)::int FROM impound_outbox_events o
             WHERE o.tenant_id = n.tenant_id AND o.process_id = n.process_id
               AND o.event_type = 'NOTIFICATION_ISSUED') AS outbox_count,
            (SELECT count(*)::int FROM process_notification_dispatches d
             WHERE d.tenant_id = n.tenant_id AND d.notification_id = n.id) AS dispatch_count
          FROM process_notifications n WHERE n.tenant_id = ${tenantA}::uuid AND n.id = ${notice.id}::uuid
        `;
        return row;
      };
      const beforeFailure = await snapshot();
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`
          CREATE FUNCTION b_rap_reparo_fail_event() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.tenant_id = '${tenantA}'::uuid AND NEW.process_id = '${processA1}'::uuid
               AND ((NEW.type = 'PRESENTATION' AND NEW.payload->>'event' IN ('due_at_corrected', 'presented'))
                 OR (NEW.type = 'NOTIFICATION' AND NEW.payload->>'event' = 'issued')) THEN
              RAISE EXCEPTION 'b_rap_reparo_forced_event_failure';
            END IF;
            RETURN NEW;
          END;
          $$;
        `);
        await tx.$executeRawUnsafe(`
          CREATE TRIGGER b_rap_reparo_fail_event BEFORE INSERT ON custody_events
          FOR EACH ROW EXECUTE FUNCTION b_rap_reparo_fail_event()
        `);
      }, { timeout: 180_000, maxWait: 30_000 });
      failureTriggerInstalled = true;
      const failed = await request("PATCH", `/api/v1/impound-processes/${processA1}/presentations/${presentationA1}`, tenantA, userA, {
        due_at: "2026-12-21T12:00:00.000Z", reason: "Falha injetada depois da projeção", expected_version: 1,
      });
      assert.equal(failed.status, 400, JSON.stringify(failed.body));
      assert.equal((failed.body as { error?: { reason?: string } }).error?.reason, "invalid_request");
      assert.deepEqual(await snapshot(), beforeFailure, "resposta de erro deixa mestre, versões, eventos e processo idênticos em conexão independente");
      await t.test("M05-08a T-D03: rota complete reverte a baixa se o evento falhar", async () => {
        const failedComplete = await request("POST", `/api/v1/impound-processes/${processA1}/presentations/${presentationA1}/complete`, tenantA, userA, {
          occurredAt: "2026-12-26T11:00:00Z", reason: "Veículo conferido", proofId: proof.id, expected_version: 1,
        });
        assert.equal(failedComplete.status, 400, JSON.stringify(failedComplete.body));
        assert.deepEqual(await snapshot(), beforeFailure);
        const [stored] = await admin.$queryRaw<Array<{ closure_proof_id: string | null; presented_reason: string | null }>>`
          SELECT closure_proof_id, presented_reason FROM impound_presentations
          WHERE tenant_id = ${tenantA}::uuid AND id = ${presentationA1}::uuid
        `;
        assert.deepEqual(stored, { closure_proof_id: null, presented_reason: null });
      });
      await t.test("M05-08a T-D04: notify preserva o DUE quando o evento falha", async () => {
        const beforeNotice = await readNoticeAct();
        const failedNotice = await request("POST", noticePath, tenantA, userA, notifiedAct);
        assert.equal(failedNotice.status, 400, JSON.stringify(failedNotice.body));
        assert.deepEqual(beforeNotice, { status: "DUE", issue_proof_id: null, issued_count: 0, outbox_count: 0, dispatch_count: 0 });
        assert.deepEqual(await readNoticeAct(), beforeNotice);
        assert.deepEqual(await snapshot(), beforeFailure);
      });
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("DROP TRIGGER b_rap_reparo_fail_event ON custody_events");
        await tx.$executeRawUnsafe("DROP FUNCTION b_rap_reparo_fail_event()");
      }, { timeout: 180_000, maxWait: 30_000 });
      failureTriggerInstalled = false;

      const target = `/api/v1/impound-processes/${processA1}/presentations/${presentationA1}`;
      const [left, right] = await Promise.all([
        request("PATCH", target, tenantA, userA, { due_at: "2026-12-21T12:00:00.000Z", reason: "Primeira tentativa concorrente", expected_version: 1 }),
        request("PATCH", target, tenantA, userA, { due_at: "2026-12-22T12:00:00.000Z", reason: "Segunda tentativa concorrente", expected_version: 1 }),
      ]);
      assert.deepEqual([left.status, right.status].sort(), [200, 409], `${JSON.stringify(left.body)} ${JSON.stringify(right.body)}`);
      const afterRace = await snapshot();
      assert.equal(afterRace.version, 2);
      await t.test("J1-ATOS-VERSAO-DB: atos recusados deixam a obrigação, suas versões e eventos intactos", async () => {
        for (const act of ["complete", "void"]) {
          const stale = await request("POST", `${target}/${act}`, tenantA, userA, {
            occurredAt: "2026-12-26T11:00:00Z", reason: "Comprovante conferido", proofId: proof.id, expected_version: 1,
          });
          assert.equal(stale.status, 409, JSON.stringify(stale.body));
          assert.equal((stale.body as { error?: { reason?: string } }).error?.reason, "presentation_version_conflict");
          assert.deepEqual(await snapshot(), afterRace);
        }
      });
      assert.equal(afterRace.updatedBy, userA);
      assert.equal(afterRace.versions.length, 1);
      assert.equal(afterRace.versions[0]?.previousDueAt, "2026-12-20T12:00:00.000Z");
      assert.equal(afterRace.versions[0]?.dueAt, afterRace.dueAt);
      assert.equal(afterRace.versions[0]?.recordedBy, userA);
      assert.ok(["Primeira tentativa concorrente", "Segunda tentativa concorrente"].includes(afterRace.versions[0]?.reason ?? ""));
      assert.deepEqual(afterRace.events, [{ event: "due_at_corrected", previousVersion: 1, version: 2 }]);
      assert.equal(afterRace.processStatus, "RELEASED_FOR_REPAIR");
      assert.equal(afterRace.custodySeqHead, 1);
      const correctionAudits = await admin.auditLog.findMany({
        where: { tenant_id: tenantA, action: "impound.presentation.corrected", entity_id: presentationA1 },
      });
      assert.equal(correctionAudits.length, 1);
      const auditMetadata = correctionAudits[0]?.metadata as Record<string, unknown>;
      assert.deepEqual(Object.keys(auditMetadata).sort(), [
        "actorType", "correlationId", "ipAddress", "outcome", "presentationId", "previousVersion",
        "processId", "resourceId", "resourceType", "severity", "userAgent", "version",
      ]);
      assert.deepEqual(
        {
          processId: auditMetadata.processId,
          presentationId: auditMetadata.presentationId,
          previousVersion: auditMetadata.previousVersion,
          version: auditMetadata.version,
        },
        { processId: processA1, presentationId: presentationA1, previousVersion: 1, version: 2 },
      );

      await t.test("M05-08a T-D10: correção mista sem permissão pessoal conserva o banco", async () => {
        const result = await request("POST", `${target}/corrections`, tenantA, userA, {
          expectedVersion: 2, reason: "Conferência cadastral",
          patch: { ownerName: "Pessoa sintética", vehicleColor: "Azul" },
        });
        assert.equal(result.status, 403, JSON.stringify(result.body));
        assert.deepEqual(await snapshot(), afterRace);
      });

      for (const statement of [
        "UPDATE impound_presentation_versions SET reason = 'Mutação proibida' WHERE tenant_id = $1::uuid AND presentation_id = $2::uuid",
        "DELETE FROM impound_presentation_versions WHERE tenant_id = $1::uuid AND presentation_id = $2::uuid",
      ]) {
        await assert.rejects(
          role.client.$transaction(async (tx) => {
            await tx.$executeRawUnsafe("SELECT set_config('app.current_tenant_id', $1, true)", tenantA);
            await tx.$executeRawUnsafe(statement, tenantA, presentationA1);
          }),
          /append-only/,
        );
      }
      assert.equal((await snapshot()).versions.length, 1, "UPDATE/DELETE rejeitados preservam a versão append-only");
      const notified = await request("POST", noticePath, tenantA, userA, notifiedAct);
      assert.equal(notified.status, 200, JSON.stringify(notified.body));
      assert.deepEqual(await readNoticeAct(), {
        status: "ISSUED", issue_proof_id: proof.id, issued_count: 1, outbox_count: 1, dispatch_count: 1,
      });
      await t.test("M05-08a T-D06: anulações concorrentes guardam apenas o motivo vencedor", async () => {
        const reasons = ["Duplicidade encontrada", "Registro repetido"];
        const results = await Promise.allSettled(reasons.map(reason => scoped.void(actorA, processA1, presentationA1, {
          reason, occurredAt: "2026-12-26T11:00:00Z", proofId: proof.id, expected_version: 2,
        })));
        assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
        const winner = results.find(result => result.status === "fulfilled");
        const loser = results.find(result => result.status === "rejected");
        assert.equal(winner?.value.voidedBy, userA);
        assert.equal(loser?.reason.statusCode, 409);
        const final = await scoped.history(actorA, processA1, presentationA1);
        assert.equal(final?.presentation.voidReason, winner?.value.voidReason);
        assert.equal(final?.presentation.closureProofId, proof.id);
        const events = await admin.custodyEvent.findMany({ where: {
          tenant_id: tenantA, process_id: processA1, type: "PRESENTATION", payload: { path: ["event"], equals: "voided" },
        } });
        assert.equal(events.length, 1);
      });
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
      if (failureTriggerInstalled) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("DROP TRIGGER IF EXISTS b_rap_reparo_fail_event ON custody_events");
          await tx.$executeRawUnsafe("DROP FUNCTION IF EXISTS b_rap_reparo_fail_event()");
        }, { timeout: 180_000, maxWait: 30_000 });
      }
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const tenantId of [tenantA, tenantB]) {
          for (const table of ["audit_logs", "impound_outbox_events", "custody_events", "impound_presentation_versions", "impound_presentations", "process_notification_dispatches", "process_notifications", "attachments", "user_access_scopes", "impound_releases", "impound_processes", "yards", "branches", "jurisdiction_profiles", "users"]) {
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
