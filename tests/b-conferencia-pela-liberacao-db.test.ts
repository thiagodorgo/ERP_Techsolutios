import { withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";
// B-CONFERENCIA-PELA-LIBERACAO (entrega 1) — quem libera e recebe confere o veículo do pátio dele, a qualquer hora,
// com o nome gravado. Prova de banco, papel NOSUPERUSER NOBYPASSRLS, duas organizações e três pátios.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { RlsPrismaLegacyCheckRepository } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { LegacyBilledPeriodCheckService, type LegacyCheckPorts } from "../src/modules/release/legacy-billed-period-check.service.js";
import { createPrismaLegacyBilledPeriodReader } from "../src/modules/release/release-legacy-billed-period.js";
import { RlsPrismaReleaseRepository } from "../src/modules/release/release-prisma.repository.js";
import { ReleaseService } from "../src/modules/release/release.service.js";
import { createReleaseRouter } from "../src/modules/release/release.routes.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

// B-CONFERENCIA-PELA-LIBERACAO — o dev mediu (C1) e atravessou: quem tem charging:settle E release:process são
// exatamente estes perfis de banco; a lista é escrita à mão e não deriva do catálogo. platform_admin não existe no
// banco (só no catálogo); super_admin representa o recusado pela identidade de plataforma no serviço.
const HOLDERS = ["legacy_release_operator", "legacy_unit_manager", "legacy_yard_supervisor", "manager", "tenant_admin"];
// Têm release:process, mas NÃO charging:settle: só uma das duas chaves.
const ONE_KEY = ["legacy_yard_operator", "legacy_unit_authority_manager"];
const PLATFORM = ["super_admin"];

const url = process.env.DATABASE_URL;
const APP = "conferencia-liberacao-svc";
// Os perfis canônicos só existem em banco provisionado (seed). O job `backend` roda com o banco apenas migrado: ali as
// provas pela rota não são registradas; elas correm no job `backend-postgres` (RBAC_DB_PARITY=1), como as irmãs.
const PROVISIONADO = process.env.RBAC_DB_PARITY === "1";
const ENTRY = new Date("2026-06-10T17:30:00.000Z"); // 14:30 no pátio
const NOW = new Date("2026-06-20T18:00:00.000Z"); // 15:00 no pátio: 10 diárias desde a entrada
const MS_PER_DAY = 86_400_000;

if (!url) {
  test("B-CONFERENCIA-PELA-LIBERACAO db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  type Org = {
    tenantId: string;
    userId: string;
    yards: [string, string];
    branch: string;
    profileId: string;
    batchId: string;
    actor: ChargeActorContext;
  };
  let role: EphemeralRole;
  let own: Org;
  let other: Org;
  let charges: ChargeService;
  let repo: RlsPrismaChargeRepository;
  let service: LegacyBilledPeriodCheckService;

  type Refusal = { statusCode?: number; code?: string; reason?: string; message: string; days?: readonly string[]; nextStep?: string };
  const reasonIs = (reason: string) => (error: unknown): boolean => (error as Refusal).reason === reason;
  const confirmed = (through: string | null, overrides: Record<string, unknown> = {}) => ({
    status: "confirmed", other_charges: { answer: "none" }, expected_check_id: null,
    ...(through === null ? { nothing_billed: true } : { legacy_billed_through: through }), ...overrides,
  });
  const removal = { kind: "REMOVAL", description: "Reboque", amount: "150.00" };
  const posted = (items: unknown[], existing: string[] = []) => ({ other_charges: { answer: "posted", new_items: items, existing_charge_ids: existing } });

  const actorOf = (tenantId: string, userId: string, extras: Partial<Pick<ChargeActorContext, "roles" | "permissions">> = {}): ChargeActorContext => ({
    tenantId, userId,
    roles: extras.roles ?? ["manager"],
    permissions: extras.permissions ?? ["charging:settle", "charging:create", "release:process"],
  });

  async function createUser(tenantId: string, scope: { scope_type: string; yard_id?: string; branch_id?: string; jurisdiction_profile_id?: string }): Promise<string> {
    const id = randomUUID();
    await admin.user.create({ data: { id, tenant_id: tenantId, name: "Quem confere", email: `lib-${id.slice(0, 8)}@example.com` } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: id, created_by: id, updated_by: id, ...scope } });
    return id;
  }

  async function createOrg(): Promise<Org> {
    const tenantId = randomUUID();
    await admin.tenant.create({ data: { id: tenantId, name: "Conferência pela liberação", slug: `conf-lib-${tenantId.slice(0, 8)}` } });
    const userId = await createUser(tenantId, { scope_type: "ORGANIZATION" });
    const branch = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: "F1" } })).id;
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalog.id,
    } });
    const yard = async (name: string) => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch, name, address: "Endereço" } })).id;
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "liberacao", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } });
    return { tenantId, userId, yards: [await yard("Pátio A"), await yard("Pátio B")], branch, profileId: profile.id, batchId: batch.id, actor: actorOf(tenantId, userId) };
  }

  async function seed(org: Org = own, options: {
    yard?: 0 | 1; promoted?: boolean; noYard?: boolean; entry?: Date; paidOn?: string | null; profileId?: string;
  } = {}): Promise<string> {
    const process = await admin.impoundProcess.create({ data: {
      tenant_id: org.tenantId, profile_id: options.profileId ?? org.profileId, origin_authority: "Autoridade",
      ...(options.noYard ? {} : { yard_id: org.yards[options.yard ?? 0] }),
      vehicle_plate: randomUUID().slice(0, 7).toUpperCase(), vehicle_brand: "Marca", vehicle_model: "Modelo", status: "ACTIVE_CUSTODY",
      entered_at: options.entry ?? ENTRY, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
      regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS",
      regime_release_requirements: [],
    } });
    const key = randomUUID();
    const record = await admin.historicalRecord.create({ data: {
      tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, record_class: "work", period_state: "historical",
      payload: { ve_data_pagto: options.paidOn === undefined ? "2026-06-15" : options.paidOn, ve_valor_pago: "98765.43" }, payload_schema_version: "veiculos@1", import_batch_id: org.batchId,
    } });
    if (options.promoted) {
      await admin.historicalLink.create({ data: {
        tenant_id: org.tenantId, historical_record_id: record.id, target_entity_type: "impound_process", target_entity_id: process.id,
        relation: "promoted_to_work", match_confidence: "exact", import_batch_id: org.batchId,
      } });
    } else {
      await admin.legacyRecordMap.create({ data: {
        tenant_id: org.tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
        target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1", import_batch_id: org.batchId,
      } });
    }
    return process.id;
  }

  // Sem data de pagamento no antigo a diária corre depois do último dia cobrado (quem já pagou: b-pagou-para-diaria-legado-db).
  const seedUnpaid = (): Promise<string> => seed(own, { paidOn: null });

  const lines = (processId: string) => admin.processCharge.findMany({ where: { process_id: processId }, orderBy: [{ kind: "asc" }, { ref_date: "asc" }, { created_at: "asc" }] });
  const checks = (processId: string) => admin.legacyBilledPeriodCheck.findMany({ where: { impound_process_id: processId }, orderBy: { seq: "asc" } });
  const audits = (processId: string) => admin.auditLog.findMany({
    where: { action: { startsWith: "release.legacy_billed_period." }, metadata: { path: ["processId"], equals: processId } }, orderBy: { created_at: "asc" },
  });
  const snapshot = async (processId: string) => JSON.stringify([await lines(processId), (await checks(processId)).map((check) => check.id), await audits(processId)]);
  const dayOf = (line: { ref_date: Date | null }) => line.ref_date!.toISOString().slice(8, 10);

  async function erp(processId: string): Promise<{ days: string[]; total: string }> {
    const all = await lines(processId);
    const net = (id: string) => all.filter((line) => line.id === id || line.adjustment_of_charge_id === id).reduce((sum, line) => sum + Number(line.total_amount), 0);
    return {
      days: all.filter((line) => line.kind === "DAILY" && net(line.id) !== 0).map(dayOf).sort(),
      total: all.reduce((sum, line) => sum + Number(line.total_amount), 0).toFixed(2),
    };
  }

  const settle = (processId: string, onlyChargeIds?: readonly string[]) =>
    repo.settleProcess({ tenantId: own.tenantId, processId, estornos: [], note: "balcão", actorId: own.userId, occurredAt: NOW, ...(onlyChargeIds ? { onlyChargeIds } : {}) });

  async function leave(processId: string): Promise<string> {
    await admin.impoundProcess.update({ where: { id: processId }, data: { status: "RELEASE_IN_PROGRESS", frozen_at: NOW } });
    const release = await admin.impoundRelease.create({ data: {
      tenant_id: own.tenantId, process_id: processId, kind: "STANDARD", status: "AUTHORIZED", recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um",
      authority_approved_at: new Date(), authority_approved_by: own.userId,
    } });
    const state = await charges.getReleaseChargeState(own.tenantId, processId, NOW);
    try {
      const view = await new RlsPrismaReleaseRepository(role.client).consumeReleaseAtomic({
        tenantId: own.tenantId, processId, releaseId: release.id, expectedFrom: "RELEASE_IN_PROGRESS", settledTotal: state!.settledTotal,
        overAccruedDailyIds: state!.overAccruedDailyIds, eventPayload: { event: "RELEASE" }, actorId: own.userId, occurredAt: NOW,
        chargeBasis: { expectedDailyCount: state!.nAccrueAtFreeze, enteredAt: ENTRY, frozenAt: NOW },
      });
      return view.release.status;
    } catch (error) {
      await admin.impoundRelease.delete({ where: { id: release.id } });
      await admin.impoundProcess.update({ where: { id: processId }, data: { status: "ACTIVE_CUSTODY", frozen_at: null } });
      throw error;
    }
  }

  function buildService(overrides: Partial<LegacyCheckPorts> = {}): LegacyBilledPeriodCheckService {
    const accessScopes = new RlsUserAccessScopeRepository(role.client);
    const impound = new ImpoundService(new RlsPrismaImpoundRepository(role.client), undefined, accessScopes);
    return new LegacyBilledPeriodCheckService({
      repository: new RlsPrismaLegacyCheckRepository(role.client),
      getProcess: (actor, id) => impound.get(actor, id),
      accessScopes,
      accrueProcess: (...args) => charges.accrueProcess(...args),
      resolveTariff: async () => ({ id: randomUUID(), unitPrice: 45, currency: "BRL" }) as never,
      clock: () => NOW,
      ...overrides,
    });
  }

  // A saída para reparo precisa do ReleaseService real (a M-08 corta o assertLegacyBilledPeriodConfirmed DO reparo).
  function buildReleaseService(): ReleaseService {
    return new ReleaseService(
      new RlsPrismaReleaseRepository(role.client),
      new RlsPrismaImpoundRepository(role.client),
      (tenantId, processId, now) => charges.getReleaseChargeState(tenantId, processId, now),
      (tenantId, processId, now, actorId) => charges.accrueProcess(tenantId, processId, now, actorId),
      undefined,
      {
        accessScopes: new RlsUserAccessScopeRepository(role.client),
        yards: { findYardById: async (tenantId: string, yardId: string) => ({ id: yardId, tenant_id: tenantId, name: "Pátio", address: "Rua", timezone: "America/Sao_Paulo", branch_id: null }) },
      } as never,
      undefined,
      createPrismaLegacyBilledPeriodReader(role.client),
    );
  }

  async function behindLock<T>(processId: string, waiters: number, start: () => Promise<T>): Promise<T> {
    const holder = new pg.Client({ connectionString: url });
    const monitor = new pg.Client({ connectionString: url });
    await Promise.all([holder.connect(), monitor.connect()]);
    let open = false;
    try {
      await holder.query("BEGIN");
      open = true;
      await holder.query("SELECT id FROM impound_processes WHERE id = $1::uuid FOR UPDATE", [processId]);
      const operation = start();
      operation.catch(() => undefined);
      let blocked = 0;
      for (let attempt = 0; attempt < 5_000 && blocked < waiters; attempt += 1) {
        const result = await monitor.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0",
          [APP],
        );
        blocked = Number(result.rows[0].n);
        await new Promise(setImmediate);
      }
      assert.equal(blocked, waiters, "barreira não atingida");
      await holder.query("COMMIT");
      open = false;
      return await operation;
    } finally {
      if (open) await holder.query("ROLLBACK");
      await Promise.all([holder.end(), monitor.end()]);
    }
  }

  before(async () => {
    own = await createOrg();
    other = await createOrg();
    role = await createEphemeralRole(admin, url, (roleUrl) => createPrismaClient(`${roleUrl}${roleUrl.includes("?") ? "&" : "?"}application_name=${APP}`));
    repo = new RlsPrismaChargeRepository(role.client);
    charges = new ChargeService(repo, async () => ({ id: randomUUID(), unitPrice: 45, currency: "BRL" }) as never);
    service = buildService();
  });

  after(async () => {
    try { await role?.drop(); } finally { await admin.$disconnect(); }
  });

  // ── HTTP: rotas reais (createReleaseRouter) com permissões lidas do banco, ator JWT e papel NOSUPERUSER NOBYPASSRLS. ──
  async function startWorld(): Promise<{
    server: Server;
    call: (actor: Actor, method: string, route: string, body?: unknown) => Promise<Reply>;
    actorFor: (roleKey: string, tenantId: string, yardId?: string) => Promise<Actor>;
    byRole: Record<string, Actor>;
    tenantA: string; yardX: string; px: string; pxs: string[];
  }> {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const tenantId = randomUUID();
    await admin.tenant.create({ data: { id: tenantId, name: "Conferência rota", slug: `conf-rota-${tenantId.slice(0, 8)}` } });
    const branch = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: "F1" } })).id;
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const profile = await admin.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [], daily_service_catalog_id: catalog.id,
    } });
    const yardX = (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch, name: "Pátio X", address: "Rua X" } })).id;
    const batch = await admin.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: "rota", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } });
    // Um veículo para cada conferente: registrar no mesmo veículo emendaria a correção de outra pessoa (409).
    const pxs: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const processId = (await admin.impoundProcess.create({ data: {
        tenant_id: tenantId, profile_id: profile.id, yard_id: yardX, origin_authority: "Autoridade", vehicle_plate: randomUUID().slice(0, 7).toUpperCase(),
        vehicle_brand: "Marca", vehicle_model: "Modelo", status: "ACTIVE_CUSTODY", entered_at: ENTRY, regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
      } })).id;
      const key = randomUUID();
      await admin.historicalRecord.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, record_class: "work", period_state: "historical",
        payload: { ve_data_pagto: "2026-06-15" }, payload_schema_version: "veiculos@1", import_batch_id: batch.id,
      } });
      await admin.legacyRecordMap.create({ data: {
        tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: key, source_key_normalized: key,
        target_model: "ImpoundProcess", target_id: processId, relation_type: "1:1", import_batch_id: batch.id,
      } });
      pxs.push(processId);
    }
    const px = pxs[0]!;

    const actorFor = async (roleKey: string, tenantIdActor: string, yardId?: string): Promise<Actor> => {
      const userId = randomUUID();
      await admin.$executeRawUnsafe(
        "INSERT INTO users (id, tenant_id, name, email, status) VALUES ($1::uuid, $2::uuid, $3, $4, 'active')",
        userId, tenantIdActor, roleKey, `${userId}@example.invalid`,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO user_role_assignments (tenant_id, user_id, role_id) SELECT $1::uuid, $2::uuid, id FROM roles WHERE key = $3 AND tenant_id IS NULL",
        tenantIdActor, userId, roleKey,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)",
        tenantIdActor, userId, yardId ? "YARD" : "ORGANIZATION", yardId ?? null,
      );
      return { tenantId: tenantIdActor, userId };
    };

    const roleKeys = await withPlatformAdminFixtureLock(admin, () =>
      // platform_admin é pseudo-papel: outra suíte pode mantê-lo como fixture nesta base compartilhada.
      admin.$queryRaw<Array<{ key: string }>>`SELECT key FROM roles WHERE tenant_id IS NULL AND key <> 'platform_admin' ORDER BY key`,
    );
    const byRole: Record<string, Actor> = {};
    for (const row of roleKeys) byRole[row.key] = await actorFor(row.key, tenantId);

    // Só roles que existem no banco entram na tabela escrita à mão. Conferido ANTES de abrir o servidor: servidor aberto
    // sem quem o feche segura o processo de teste até o limite do job.
    const { DEFAULT_ROLES } = await import("../src/modules/core-saas/permissions/catalog.js");
    assert.deepEqual(roleKeys.map((row) => row.key).sort(), [...DEFAULT_ROLES.filter((roleKey: string) => roleKey !== "platform_admin")].sort(), "papéis do banco na medição");

    const { default: express } = await import("express");
    let current: Actor | undefined;
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
      request.actor = { ...current!, email: "conferencia@example.invalid", authType: "jwt", roles: [], permissions: [] } as unknown as typeof request.actor;
      next();
    });
    app.use("/api/v1", createReleaseRouter());
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const call = async (actor: Actor, method: string, route: string, body?: unknown): Promise<Reply> => {
      current = actor;
      const response = await fetch(base + route, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    };

    return { server, call, actorFor, byRole, tenantA: tenantId, yardX, px, pxs };
  }

  const ROUTES = (px: string) => [
    ["GET", `/impound-processes/${px}/release/legacy-billed-period/review`],
    ["POST", `/impound-processes/${px}/release/legacy-billed-period`],
    ["GET", `/impound-processes/legacy-billed-periods/queue`],
  ] as const;

  if (PROVISIONADO) test("liberacao, supervisor e gestor de unidade conferem no patio deles", async () => {
    const world = await startWorld();
    try {
      const roles = ["legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager"] as const;
      for (const [index, key] of roles.entries()) {
        const pid = world.pxs[index]!;
        const actor = await world.actorFor(key, world.tenantA, world.yardX);
        const review = await world.call(actor, "GET", ROUTES(pid)[0][1]);
        assert.equal(review.status, 200, `${key} revisa: ${JSON.stringify(review.body)}`);
        const registered = await world.call(actor, "POST", ROUTES(pid)[1][1], confirmed("2026-06-14"));
        assert.equal(registered.status, 201, `${key} registra: ${JSON.stringify(registered.body)}`);
        const corrected = await world.call(actor, "POST", ROUTES(pid)[1][1], confirmed("2026-06-15", { expected_check_id: registered.body.data.id, note: "recibo novo" }));
        assert.equal(corrected.status, 201, `${key} corrige: ${JSON.stringify(corrected.body)}`);

        // O nome de quem conferiu aparece no histórico (e o motivo descasca o nome no registro lido do banco).
        const afterReview = await world.call(actor, "GET", ROUTES(pid)[0][1]);
        assert.equal(afterReview.body.data.history[0].checkedBy, key, `${key} nome no histórico`);
        // Auditoria: registro e correção com o ator certo.
        const entries = await admin.auditLog.findMany({ where: { actor_user_id: actor.userId, action: { in: ["release.legacy_billed_period.registered", "release.legacy_billed_period.corrected"] } }, orderBy: { created_at: "asc" } });
        assert.deepEqual(entries.map((entry) => entry.action), ["release.legacy_billed_period.registered", "release.legacy_billed_period.corrected"], `${key} auditoria tem registro e correção`);
      }
    } finally {
      await new Promise<void>((resolve) => world.server.close(() => resolve()));
      delete (globalThis as { prisma?: unknown }).prisma;
    }
  });

  if (PROVISIONADO) test("quem nao libera nem recebe nao confere", async () => {
    const world = await startWorld();
    try {
      const all = async () => {
        const out: Record<string, string> = {};
        for (const key of Object.keys(world.byRole)) {
          const actor = world.byRole[key]!;
          const replies: string[] = [];
          for (const [method, route] of ROUTES(world.px)) {
            const reply = await world.call(actor, method, route, method === "POST" ? confirmed("2026-06-14") : undefined);
            if (reply.status === 403) {
              const reason = reply.body.error?.reason;
              replies.push(reason === "platform_identity_forbidden" ? "platform" : "missing");
              assert.equal(reason === "platform_identity_forbidden" || reason === "permission_required", true, `${key}: recusa ${reason}`);
            } else {
              // 200 de revisão/fila ou 201 de registro: o que importa é a permissão ter deixado passar o portão.
              replies.push("ok");
            }
          }
          out[key] = replies.join("/");
        }
        return out;
      };
      const byHand = await all();
      const expectedOut = Object.fromEntries(Object.keys(world.byRole).map((key) => [
        key,
        HOLDERS.includes(key) ? "ok/ok/ok" : PLATFORM.includes(key) ? "platform/platform/platform" : "missing/missing/missing",
      ]));
      for (const key of Object.keys(world.byRole)) assert.equal(byHand[key], expectedOut[key], `${key}: ${byHand[key]} esperado ${expectedOut[key]}`);
      // Só uma das duas chaves: release:process sem charging:settle continua a 403 de permissão (a M-02 apaga o portão do
      // charging:settle e deixaria estes gravar).
      for (const key of ONE_KEY) assert.equal(byHand[key], "missing/missing/missing", `${key} tem só uma das duas chaves`);

      // Negação individual vence o perfil: a Liberação perde charging:settle e volta a levar 403.
      const liberacao = world.byRole.legacy_release_operator!;
      await admin.$executeRawUnsafe(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, expires_at, reason, created_by, updated_by)
         SELECT $1::uuid, $2::uuid, id, 'deny', now() + interval '30 days', 'Negação sintética', $2::uuid, $2::uuid FROM permissions WHERE key = $3`,
        liberacao.tenantId, liberacao.userId, "charging:settle",
      );
      for (const [method, route] of ROUTES(world.px)) {
        const reply = await world.call(liberacao, method, route, method === "POST" ? confirmed("2026-06-14") : undefined);
        assert.equal(reply.status, 403, `Liberação com negação individual ${method} ${route}`);
        assert.equal(reply.body.error?.reason, "permission_required");
      }
    } finally {
      await new Promise<void>((resolve) => world.server.close(() => resolve()));
      delete (globalThis as { prisma?: unknown }).prisma;
    }
  });

  test("outro patio e outra organizacao: o mesmo 404 e nada gravado", async () => {
    const mine = await seedUnpaid();
    const registered = await service.register(own.actor, mine, confirmed("2026-06-14"));
    assert.deepEqual(registered.effect, { reversedDailies: 0, postedDailies: 5, postingBlocked: false });

    const foreign = await seed(other);
    const otherYard = await seed(own, { yard: 1 });
    const yardActor = actorOf(own.tenantId, await createUser(own.tenantId, { scope_type: "YARD", yard_id: own.yards[0] }));
    const refusals = new Set<string>();
    for (const [actor, processId] of [[own.actor, foreign], [yardActor, otherYard], [own.actor, randomUUID()]] as const) {
      const untouched = await snapshot(processId);
      for (const attempt of [() => service.register(actor, processId, confirmed("2026-06-14")), () => service.review(actor, processId, undefined)]) {
        await assert.rejects(attempt(), (error: Refusal) => {
          refusals.add(JSON.stringify([error.statusCode, error.code, error.reason, error.message]));
          return error.statusCode === 404;
        });
      }
      assert.equal(await snapshot(processId), untouched, "outro pátio/outra organização/inexistente não grava nada");
    }
    assert.equal(refusals.size, 1, "a mesma resposta para outra organização, outro pátio e inexistente");

    // Concessão trocada entre o portão e a trava: quem decide é a releitura sob a trava. Dentro do pátio, confere;
    // fora dele, o mesmo 404 e nada é gravado (a mutação M-03 apaga justamente essa releitura).
    for (const [yard, denied] of [[own.yards[1], true], [own.yards[0], false]] as const) {
      const userId = await createUser(own.tenantId, { scope_type: "ORGANIZATION" });
      const target = await seed();
      const real = new RlsUserAccessScopeRepository(role.client);
      const revoked = buildService({ accessScopes: { listByUserForTenant: async (user, tenant) => {
        const rows = await real.listByUserForTenant(user, tenant);
        await admin.userAccessScope.updateMany({ where: { user_id: userId }, data: { scope_type: "YARD", yard_id: yard } });
        return rows;
      } } });
      if (denied) {
        await assert.rejects(revoked.register(actorOf(own.tenantId, userId), target, confirmed("2026-06-14")), reasonIs("process_not_found"));
        assert.equal((await checks(target)).length, 0);
      } else {
        assert.equal((await revoked.register(actorOf(own.tenantId, userId), target, confirmed("2026-06-14"))).status, "confirmed");
        assert.equal((await checks(target)).length, 1);
      }
    }
  });

  test("fila e contadores so com os patios da pessoa", async () => {
    const org = await createOrg();
    const authProfile = (await admin.jurisdictionProfile.create({ data: {
      tenant_id: org.tenantId, name: "Perfil da autoridade", scope: "PUBLIC_AGREEMENT", release_requirements: [],
    } })).id;
    const p0 = await seed(org, { yard: 0 });
    const p1 = await seed(org, { yard: 1 });
    const pAuth = await seed(org, { yard: 1, profileId: authProfile });
    const pNoYard = await seed(org, { noYard: true });
    const universe = [p0, p1, pAuth, pNoYard];

    const yard0 = actorOf(org.tenantId, await createUser(org.tenantId, { scope_type: "YARD", yard_id: org.yards[0] }));
    const twoYards = actorOf(org.tenantId, await createUser(org.tenantId, { scope_type: "YARD", yard_id: org.yards[0] }));
    await admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: twoYards.userId, scope_type: "YARD", yard_id: org.yards[1], created_by: twoYards.userId, updated_by: twoYards.userId } });
    const branch = actorOf(org.tenantId, await createUser(org.tenantId, { scope_type: "BRANCH", branch_id: org.branch }));
    const authority = actorOf(org.tenantId, await createUser(org.tenantId, { scope_type: "AUTHORITY", jurisdiction_profile_id: authProfile }));
    const none = actorOf(org.tenantId, (await admin.user.create({ data: { id: randomUUID(), tenant_id: org.tenantId, name: "Sem alcance", email: `none-${randomUUID().slice(0, 8)}@example.com` } })).id);
    const orgWide = org.actor;

    // O conjunto que a revisão aceita, veículo a veículo, é exatamente o que a fila devolve.
    const acceptedOf = async (actor: ChargeActorContext) => {
      const out: string[] = [];
      for (const pid of universe) {
        await service.review(actor, pid, undefined).then(() => out.push(pid)).catch(() => undefined);
      }
      return out;
    };
    const assertQueueMatchesReview = async (actor: ChargeActorContext, expected: string[]) => {
      const page = await service.queue(actor, {});
      assert.deepEqual(page.data.map((row) => row.processId).sort(), [...expected].sort(), "a fila é o conjunto que a revisão aceita");
      const reviewAccepted = await acceptedOf(actor);
      assert.deepEqual([...reviewAccepted].sort(), [...expected].sort(), "revisão aceita o mesmo conjunto");
    };

    await assertQueueMatchesReview(yard0, [p0]);
    await assertQueueMatchesReview(twoYards, [p0, p1, pAuth]);
    await assertQueueMatchesReview(branch, [p0, p1, pAuth]);
    await assertQueueMatchesReview(authority, [pAuth]);
    await assertQueueMatchesReview(none, []);
    await assertQueueMatchesReview(orgWide, [p0, p1, pAuth, pNoYard]);

    // Contadores e "por pátio" saem do mesmo recorte.
    assert.deepEqual((await service.queue(yard0, {})).meta.counts, { pending: 1, divergent: 0, confirmed: 0, promoted: 0 });
    assert.deepEqual((await service.queue(branch, {})).meta.counts, { pending: 3, divergent: 0, confirmed: 0, promoted: 0 });
    assert.deepEqual((await service.queue(orgWide, {})).meta.counts, { pending: 4, divergent: 0, confirmed: 0, promoted: 0 });
    assert.equal((await service.queue(yard0, {})).meta.pendingByYard.length, 1, "por pátio: só o pátio da pessoa");

    // Busca por placa alheia e filtro por pátio alheio: lista vazia, nunca o pátio de fora.
    const foreignPlate = (await admin.impoundProcess.findUniqueOrThrow({ where: { id: p1 } })).vehicle_plate;
    assert.equal((await service.queue(yard0, { q: foreignPlate })).data.length, 0);
    assert.equal((await service.queue(yard0, { yard_id: org.yards[1] })).data.length, 0);
    // Veículo sem pátio: só a empresa inteira ou a autoridade alcançam; o pátio, não.
    assert.equal((await service.queue(yard0, {})).data.some((row) => row.processId === pNoYard), false);
    assert.deepEqual((await service.queue(orgWide, {})).data.map((row) => row.processId).includes(pNoYard), true);
  });

  test("valor digitado so com a empresa inteira", async () => {
    const supervisor = actorOf(own.tenantId, await createUser(own.tenantId, { scope_type: "YARD", yard_id: own.yards[0] }), {
      roles: ["legacy_yard_supervisor"],
      permissions: ["charging:settle", "charging:create", "release:process"],
    });
    const whole = actorOf(own.tenantId, await createUser(own.tenantId, { scope_type: "ORGANIZATION" }));

    // Supervisor com charging:create num pátio só: 403 no valor digitado, e nada gravado.
    const typed = await seed();
    const untouched = await snapshot(typed);
    await assert.rejects(service.register(supervisor, typed, confirmed("2026-06-14", posted([removal]))), (error: Refusal) => {
      assert.equal(error.statusCode, 403);
      assert.equal(error.reason, "charge_permission_required");
      return true;
    });
    assert.equal(await snapshot(typed), untouched, "valor digitado recusado não grava nada");

    // Quem vê a empresa inteira lança o reboque digitado (conta à mão: 5 diárias + R$ 150,00).
    const standing = await seed();
    await service.register(whole, standing, confirmed("2026-06-14", posted([removal])));
    assert.equal((await erp(standing)).total, "375.00", "5 diárias + reboque; o gestor lança");

    // O Supervisor marca a cobrança JÁ lançada (não digita valor): passa.
    const removalId = (await lines(standing)).find((line) => line.kind === "REMOVAL")!.id;
    const marked = await service.register(supervisor, standing, confirmed("2026-06-14", { expected_check_id: (await checks(standing)).at(-1)!.id, note: "conferido de volta", ...posted([], [removalId]) }));
    assert.equal(marked.status, "confirmed");

    // Empresa inteira retirada no meio: recusa sob a trava (a releitura decide; M-07 apaga essa verificação).
    const switched = await seed();
    const real = new RlsUserAccessScopeRepository(role.client);
    const revoked = buildService({ accessScopes: { listByUserForTenant: async (user, tenant) => {
      const rows = await real.listByUserForTenant(user, tenant);
      await admin.userAccessScope.updateMany({ where: { user_id: whole.userId }, data: { scope_type: "YARD", yard_id: own.yards[0] } });
      return rows;
    } } });
    await assert.rejects(revoked.register(actorOf(own.tenantId, whole.userId), switched, confirmed("2026-06-14", posted([removal]))), reasonIs("organization_scope_required"));
    assert.equal((await checks(switched)).length, 0, "sob a trava, sem a empresa inteira, não lança");
  });

  test("conferencia da liberacao e do gestor dao o mesmo livro", async () => {
    // Dois veículos gêmeos: mesma entrada, mesmo recibo. Gestor confere um, Liberação confere o outro.
    const gestorProcess = await seedUnpaid();
    const liberacaoProcess = await seedUnpaid();
    const gestor = actorOf(own.tenantId, await createUser(own.tenantId, { scope_type: "ORGANIZATION" }), { roles: ["manager"] });
    const liberacao = actorOf(own.tenantId, await createUser(own.tenantId, { scope_type: "ORGANIZATION" }), {
      roles: ["legacy_release_operator"], permissions: ["charging:settle", "release:process"],
    });
    const byGestor = await service.register(gestor, gestorProcess, confirmed("2026-06-14"));
    const byLiberacao = await service.register(liberacao, liberacaoProcess, confirmed("2026-06-14"));
    assert.deepEqual([byGestor.effect, byLiberacao.effect], [{ reversedDailies: 0, postedDailies: 5, postingBlocked: false }, { reversedDailies: 0, postedDailies: 5, postingBlocked: false }]);
    // Conta à mão: 5 diárias de R$ 45,00 = R$ 225,00; libra por libra, centavo a centavo.
    assert.deepEqual(await erp(gestorProcess), { days: ["15", "16", "17", "18", "19"], total: "225.00" });
    assert.deepEqual(await erp(liberacaoProcess), { days: ["15", "16", "17", "18", "19"], total: "225.00" });

    // A Liberação recebe e o veículo sai.
    await settle(liberacaoProcess, (await lines(liberacaoProcess)).filter((line) => line.kind === "DAILY").map((line) => line.id));
    assert.equal(await leave(liberacaoProcess), "COMPLETED");
  });

  test("noite, sabado e saida para reparo", async () => {
    // Relógio em 26/12 23:50 e 27/12 02:00 de São Paulo: o dia do pátio é o certo, sem regra de hora nem de fim de semana.
    const saturdayNight = new Date("2026-12-27T02:50:00.000Z"); // 26/12 23:50 SP
    const sundayDawn = new Date("2026-12-27T05:00:00.000Z"); // 27/12 02:00 SP
    const sat = buildService({ clock: () => saturdayNight });
    const sun = buildService({ clock: () => sundayDawn });
    const nightPid = await seed(undefined, { entry: new Date("2026-12-20T17:00:00.000Z"), paidOn: "2026-12-24" });
    assert.equal((await sat.review(own.actor, nightPid)).today, "2026-12-26");
    assert.equal((await sat.register(own.actor, nightPid, confirmed("2026-12-24"))).status, "confirmed");
    const dawnPid = await seed(undefined, { entry: new Date("2026-12-20T17:00:00.000Z"), paidOn: "2026-12-25" });
    assert.equal((await sun.review(own.actor, dawnPid)).today, "2026-12-27");
    assert.equal((await sun.register(own.actor, dawnPid, confirmed("2026-12-25"))).status, "confirmed");

    // Saída para reparo NÃO exige conferência (M-08 acrescentaria justamente essa exigência e mataria o teste).
    const repairable = await seed();
    const release = buildReleaseService();
    const who = { tenantId: own.tenantId, userId: own.userId };
    const repairBody = {
      repair_deadline: new Date(Date.now() + 20 * MS_PER_DAY).toISOString(),
      recipient_name: "Quem leva ao reparo", recipient_phone: "11987654321", recipient_street: "Rua Um",
    };
    const mounted = await release.startForRepair(who, repairable, repairBody);
    assert.equal(mounted.transitioned, false);
    assert.equal(mounted.view.release.kind, "FOR_REPAIR");
    // Autoridade registra (equivalente ao approve, sem o ato de documento de teste) e a SAÍDA transiciona.
    await admin.impoundRelease.update({ where: { id: mounted.view.release.id }, data: { status: "AUTHORIZED", authority_approved_at: saturdayNight, authority_approved_by: own.userId } });
    const exited = await release.startForRepair(who, repairable, repairBody);
    assert.equal(exited.transitioned, true);
    assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: repairable } })).status, "RELEASED_FOR_REPAIR");
    // Volta com a conferência PENDENTE; a definitiva recusa e, conferida, sai.
    await release.returnFromRepair(who, repairable);
    assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: repairable } })).status, "ACTIVE_CUSTODY");
    await assert.rejects(release.start(who, repairable, recipientForStart), reasonIs("legacy_billed_period_unconfirmed"));
    await service.register(own.actor, repairable, confirmed("2026-06-14"));
    await settle(repairable);
    assert.equal(await leave(repairable), "COMPLETED");
  });
}

type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { status: number; body: Record<string, any> };