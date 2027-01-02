import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import type { JurisdictionProfile } from "@prisma/client";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, portador } from "./helpers/users-seg-desativado-sessao.js";

// Executar somente na janela de banco: login real, bootstrap e revogação de sessão.
const connectionString = process.env.DATABASE_URL;
type BootstrapData = {
  access: {
    yard: { enabled: boolean; reason: string | null; yards: { id: string; name: string }[] };
    channel: { mobile_app: { allowed: boolean }; tow_app: { allowed: boolean } };
  };
};
// O processo guarda o retrato do perfil normativo; a fixture copia o do perfil criado.
const regimeOf = (profile: JurisdictionProfile) => ({
  regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
  regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
  regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements ?? [],
});

test("T-DB-1: operator e legacy_yard_operator autenticados executam a vistoria no próprio pátio; sessão revogada é recusada", {
  skip: connectionString ? false : "Requer PostgreSQL migrado na janela de banco.",
}, async () => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const h = await montarSessaoReal(connectionString!);
  try {
    // Um só runtime Prisma para os dois perfis; os serviços compartilham o singleton do cliente.
    for (const role of ["operator", "legacy_yard_operator"] as const) {
    const org = await novaOrganizacao(h, "yard-channel", { roleKey: role });
    await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    // Papel local da fixture: reproduz o provisionamento do catálogo, sem grants individuais.
    for (const key of ROLE_PERMISSIONS[role]) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: org.roleId, permission_id: permission.id } },
        create: { role_id: org.roleId, permission_id: permission.id }, update: {},
      });
    }
    const branch = await h.admin.branch.create({ data: {
      tenant_id: org.tenantId, name: "Filial de teste", code: "YARD-CHANNEL", kind: "FILIAL",
    } });
    const yard = await h.admin.yard.create({ data: {
      tenant_id: org.tenantId, branch_id: branch.id, name: "Pátio autorizado", address: "Endereço de teste",
    } });
    const otherYard = await h.admin.yard.create({ data: {
      tenant_id: org.tenantId, branch_id: branch.id, name: "Pátio sem concessão", address: "Endereço de teste",
    } });
    await h.admin.userAccessScope.create({ data: {
      tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id,
      created_by: org.userId, updated_by: org.userId,
    } });
    const session = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });
    const read = (token: string) => requestJson(h.baseUrl, "/api/v1/mobile/bootstrap", { headers: portador(token) });
    const bootstrap = await read(session.accessToken);
    assert.equal(bootstrap.status, 200);
    const data = bootstrap.body.data as BootstrapData;
    assert.deepEqual(data.access.yard, {
      enabled: true, reason: null, yards: [{ id: yard.id, name: yard.name }],
    });
    assert.equal(data.access.channel.mobile_app.allowed, true);
    assert.equal(data.access.channel.tow_app.allowed, false);

    const vehicle = await h.admin.vehicleType.create({ data: {
      tenant_id: org.tenantId, name: "Carro de teste", category: "CAR",
    } });
    const profile = await h.admin.jurisdictionProfile.create({ data: {
      tenant_id: org.tenantId, name: "Perfil de teste", scope: "PUBLIC_AGREEMENT",
    } });
    const process = await h.admin.impoundProcess.create({ data: {
      tenant_id: org.tenantId, profile_id: profile.id, vehicle_type_id: vehicle.id,
      vehicle_plate: "ABC1D23", origin_authority: "Órgão de teste", status: "RECEPTION",
      entered_at: new Date(), yard_id: yard.id, branch_id: branch.id,
      ...regimeOf(profile),
    } });
    const template = await h.admin.checklistTemplate.create({ data: {
      tenant_id: org.tenantId, name: "Vistoria de chegada", type: "custom", status: "published",
      schema: { vehicleInspectionType: "CAR" }, published_at: new Date(),
      components: { create: [
        { component_key: "estado", type: "single_choice", label: "Estado", order_index: 0, config: { options: ["S", "N", "A"] }, validation_rules: {}, visibility_rules: {} },
        { component_key: "assinatura", type: "signature", label: "Assinatura", order_index: 1, config: {}, validation_rules: {}, visibility_rules: {} },
      ] },
    }, include: { components: true } });
    await h.admin.checklistApplicabilityRule.create({ data: {
      tenant_id: org.tenantId, template_id: template.id, vehicle_inspection_type: "CAR", role: "custody_yard",
    } });
    const sync = async (type: string, payload: Record<string, unknown>, actionId = randomUUID()) => {
      const response = await requestJson(h.baseUrl, "/api/v1/mobile/sync/checklist-actions", {
        method: "POST", headers: portador(session.accessToken), body: {
          client_batch_id: randomUUID(), actions: [{ client_action_id: actionId, type, payload, local_created_at: new Date().toISOString() }],
        },
      });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const result = response.body.data as { accepted: Array<Record<string, any>>; already_applied: Array<Record<string, any>> };
      const receipt = result.accepted[0] ?? result.already_applied[0];
      assert.ok(receipt, JSON.stringify(response.body));
      return receipt;
    };
    const actionId = randomUUID();
    const created = await sync("checklist.yard_run_create", { processId: process.id, phase: "entry" }, actionId);
    const runId = created.server_run_id as string;
    assert.ok(runId);
    const replay = await sync("checklist.yard_run_create", { processId: process.id, phase: "entry" }, actionId);
    assert.equal(replay.server_run_id, runId);
    assert.equal(await h.admin.impoundProcessChecklistLink.count({ where: { tenant_id: org.tenantId, process_id: process.id } }), 1);
    const answer = template.components.find((item) => item.component_key === "estado")!;
    const signature = template.components.find((item) => item.component_key === "assinatura")!;
    await sync("checklist.item_answer", { run_id: runId, component_id: answer.id, value: "S" });
    await sync("checklist.item_answer", { run_id: runId, component_id: signature.id, value: "data:image/png;base64,dGVzdA==" });
    // Binário real pela rota de upload; requer o storage descartável configurado pela janela.
    const form = new FormData();
    form.append("componentId", answer.id);
    form.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1sAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "chegada.png");
    const photo = await fetch(`${h.baseUrl}/api/v1/mobile/checklist-runs/${runId}/attachments`, {
      method: "POST", headers: portador(session.accessToken), body: form,
    });
    assert.equal(photo.status, 201, await photo.text());
    const completed = await sync("checklist.complete", { run_id: runId, has_divergence: true, observation: "Avaria de chegada" });
    assert.equal(completed.server_state.run.status, "pending_acknowledgement");
    const acknowledged = await sync("checklist_acknowledgement.create", { run_id: runId, message: "Ciente da avaria" });
    assert.equal(acknowledged.server_state.run.status, "completed_with_divergence");
    const received = await requestJson(h.baseUrl, `/api/v1/impound-processes/${process.id}/reception-documents/confirm`, {
      method: "POST", headers: portador(session.accessToken), body: { paper: ["trv"], version: 0 },
    });
    assert.equal(received.status, 200, JSON.stringify(received.body));

    const otherProcess = await h.admin.impoundProcess.create({ data: {
      tenant_id: org.tenantId, profile_id: profile.id, vehicle_type_id: vehicle.id,
      vehicle_plate: "ABC1D24", origin_authority: "Órgão de teste", status: "ACTIVE_CUSTODY",
      entered_at: new Date(), yard_id: otherYard.id, branch_id: branch.id, ...regimeOf(profile),
    } });
    const otherOrg = await novaOrganizacao(h, "yard-other", { roleKey: "operator" });
    const otherProfile = await h.admin.jurisdictionProfile.create({ data: {
      tenant_id: otherOrg.tenantId, name: "Outro perfil", scope: "PUBLIC_AGREEMENT",
    } });
    const foreign = await h.admin.impoundProcess.create({ data: {
      tenant_id: otherOrg.tenantId, profile_id: otherProfile.id, vehicle_plate: "ABC1D25", origin_authority: "Órgão de teste",
      status: "ACTIVE_CUSTODY", entered_at: new Date(), ...regimeOf(otherProfile),
    } });
    const list = await requestJson(h.baseUrl, "/api/v1/mobile/yard-processes", { headers: portador(session.accessToken) });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.deepEqual((list.body.data as { items: { process_id: string }[] }).items.map((item) => item.process_id), [process.id]);
    for (const id of [otherProcess.id, foreign.id]) {
      const availability = await requestJson(h.baseUrl, `/api/v1/mobile/yard-checklists/${id}/available?phase=entry`, {
        headers: portador(session.accessToken),
      });
      assert.equal(availability.status, 404, JSON.stringify(availability.body));
      const deniedCreation = await requestJson(h.baseUrl, "/api/v1/mobile/sync/checklist-actions", {
        method: "POST", headers: portador(session.accessToken), body: {
          client_batch_id: randomUUID(), actions: [{ client_action_id: randomUUID(), type: "checklist.yard_run_create",
            payload: { processId: id, phase: "entry" }, local_created_at: new Date().toISOString() }],
        },
      });
      assert.equal(deniedCreation.status, 200, JSON.stringify(deniedCreation.body));
      const rejected = (deniedCreation.body.data as { rejected: { error: { reason: string } }[] }).rejected;
      assert.equal(rejected[0]?.error.reason, "process_not_found", JSON.stringify(deniedCreation.body));
      const reception = await requestJson(h.baseUrl, `/api/v1/impound-processes/${id}/reception-documents/confirm`, {
        method: "POST", headers: portador(session.accessToken), body: { paper: ["trv"], version: 0 },
      });
      assert.equal(reception.status, 404, JSON.stringify(reception.body));
      assert.equal(await h.admin.impoundProcessChecklistLink.count({ where: { process_id: id } }), 0);
    }

    const renewed = await requestJson(h.baseUrl, "/api/v1/auth/refresh", {
      method: "POST", body: { refresh_token: session.refreshToken },
    });
    assert.equal(renewed.status, 200);
    const renewedData = renewed.body.data as { access_token: string; refresh_token: string } & BootstrapData;
    assert.deepEqual(renewedData.access.yard, data.access.yard);
    assert.equal(renewedData.access.channel.mobile_app.allowed, true);
    const renewedBootstrap = await read(renewedData.access_token);
    assert.equal(renewedBootstrap.status, 200);
    assert.deepEqual((renewedBootstrap.body.data as BootstrapData).access.yard, data.access.yard);

    const logout = await requestJson(h.baseUrl, "/api/v1/auth/logout", {
      method: "POST", body: { refresh_token: renewedData.refresh_token },
    });
    assert.equal(logout.status, 200);
    assert.deepEqual(logout.body.data, { revoked: true });
    assert.equal((await read(renewedData.access_token)).status, 401);
    const revokedRefresh = await requestJson(h.baseUrl, "/api/v1/auth/refresh", {
      method: "POST", body: { refresh_token: renewedData.refresh_token },
    });
    assert.equal(revokedRefresh.status, 401);

    const nextSession = await entrar(h, { tenantId: org.tenantId, email: org.email, password: org.password });
    await h.admin.user.update({ where: { id: org.userId }, data: { status: "inactive" } });
    assert.equal((await read(nextSession.accessToken)).status, 401);
    }
  } finally {
    await desmontarSessaoReal(h);
  }
});

test("D01-DB-MIG: migração 52 concede exatamente seis pares globais e é idempotente", {
  skip: connectionString ? false : "Requer PostgreSQL migrado na janela de banco.",
}, async () => {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(connectionString!);
  const rollback = new Error("rollback da fixture");
  const grants = [
    ["operator", "impound:yard_checklist_create"],
    ["operator", "checklist_runs:acknowledge"],
    ["legacy_yard_operator", "impound:yard_checklist_create"],
    ["legacy_yard_operator", "checklist_runs:acknowledge"],
    ["legacy_yard_operator", "checklist_runs:update"],
    ["legacy_yard_operator", "checklist_runs:complete"],
  ];
  try {
    const source = await readFile(new URL("../prisma/migrations/20270120520100_yard_operator_grants/migration.sql", import.meta.url), "utf8");
    const statements = source.replace(/--[^\n]*/g, "").split(";").map((sql) => sql.trim()).filter((sql) => sql && !/^(BEGIN|COMMIT)$/i.test(sql));
    await assert.rejects(admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      // Garante os dois papéis canônicos sem depender do seed do ambiente.
      for (const key of ["operator", "legacy_yard_operator"]) {
        if (!await tx.role.findFirst({ where: { tenant_id: null, key } })) {
          await tx.role.create({ data: { key, name: key, scope: "tenant" } });
        }
      }
      const before = await tx.rolePermission.findMany({ select: { role_id: true, permission_id: true } });
      const pairs = [];
      for (const [roleKey, permissionKey] of grants) {
        const r = await tx.role.findFirstOrThrow({ where: { tenant_id: null, key: roleKey } });
        const p = await tx.permission.findUniqueOrThrow({ where: { key: permissionKey } });
        pairs.push({ role_id: r.id, permission_id: p.id });
      }
      const pairKey = (row: { role_id: string; permission_id: string }) => `${row.role_id}:${row.permission_id}`;
      const expected = [...new Set([...before, ...pairs].map(pairKey))].sort();
      // Retirada RESTRITIVA dos seis grants na transação descartável prova o INSERT real.
      await tx.rolePermission.deleteMany({ where: { OR: pairs } });
      for (let pass = 0; pass < 2; pass++) {
        for (const sql of statements) await tx.$executeRawUnsafe(sql);
        const after = await tx.rolePermission.findMany({ select: { role_id: true, permission_id: true } });
        assert.deepEqual(after.map(pairKey).sort(), expected, `rodada ${pass + 1}: nenhum par extra`);
      }
      throw rollback;
    }), (error) => error === rollback);
  } finally {
    await admin.$disconnect();
  }
});
