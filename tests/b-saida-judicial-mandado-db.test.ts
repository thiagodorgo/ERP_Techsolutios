import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-SAIDA-JUDICIAL-MANDADO exige DATABASE_URL apontando para o PostgreSQL próprio da tarefa.");

// B-SAIDA-JUDICIAL-MANDADO — a saída por ordem judicial só grava com o mandado desta passagem anexado, guardado,
// vivo, do tipo certo e não usado por liberação não revogada; a conferência é sob a trava do processo e o ato
// só sai se ela passar. A régua inteira mora em performJudicialExit -> confirmJudicialOrderDocument
// (storedCustodyDocumentWhere + acceptedCustodyDocuments): mutar qualquer predicado aqui derruba este teste.
test("B-SAIDA-JUDICIAL-MANDADO · sem mandado guardado, vivo, desta passagem, do tipo certo e não usado, 422 e nada sai; com ele, Renajud passa", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  let server: Server | undefined;

  try {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    // O HTTP oculta erros do driver; o aviso sanitizado fica no TAP se a saída falhar.
    process.env.LOG_LEVEL = "warn";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetImpoundRuntimeForTests }, { resetChargeRuntimeForTests }] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"),
        import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/store/core-saas.store.js"),
        import("../src/modules/impound/impound.service.js"),
        import("../src/modules/charging/charge.service.js"),
      ]);
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    const store = new InMemoryCoreSaasStore();
    const core = new CoreSaasRegistry(store);
    const tenant = { id: randomUUID(), name: `Mandado ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    const user = {
      id: randomUUID(), tenantId: tenant.id, name: "Operador Mandado", email: `mandado-${randomUUID().slice(0, 8)}@example.com`,
      roles: ["manager"] as const, branchIds: [] as const, teams: [] as const, status: "active" as const, createdAt: new Date(),
    };
    store.saveTenant(tenant);
    store.saveUser(user);
    await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `mandado-${tenant.id.slice(0, 8)}` } });
    const outroTenantId = (await admin.tenant.create({ data: { id: randomUUID(), name: "Outra org", slug: `mandado-fora-${randomUUID().slice(0, 8)}` } })).id;
    await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
    await admin.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil Mandado", scope: "PUBLIC_AGREEMENT" } });
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const branchId = await insertFilialSql(admin, tenant.id);
    const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Patio Mandado", address: "Endereco" } });

    // Processo pronto para sair por ordem judicial: entrou agora (sem diária vencida) e com guincho lançado
    // (débito apurado). Assim a ÚNICA trava em jogo é o mandado — cada caso abaixo quer isolar um predicado.
    const seed = async (tag: string) => {
      const process = await admin.impoundProcess.create({
        data: {
          tenant_id: tenant.id, yard_id: yard.id, profile_id: profile.id,
          regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
          regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
          status: "ACTIVE_CUSTODY", entered_at: new Date(Date.now() - 60_000), origin_authority: `Autoridade ${tag}`,
          vehicle_unidentified: false, vehicle_plate: `MAND${tag}`,
        },
      });
      await admin.processCharge.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "REMOVAL", quantity: "1.00", unit_amount: "150.00", total_amount: "150.00" } });
      return process;
    };

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "manager",
      "x-permissions": "impound:read,impound:transition,release:process,charging:read",
    };
    const body = (documentId?: string) => ({
      court_case_number: "0001234-56.2026.8.26.0100", court_name: "1a Vara Civel", officer_name: "Oficial de Justica",
      officer_functional_id: "FUNC-123", order_reference: "Mandado 99/2026",
      ...(documentId ? { document_id: documentId } : {}),
      exit_at: new Date().toISOString(),
    });
    const post = (processId: string, documentId?: string) => fetch(`${baseUrl}/api/v1/impound-processes/${processId}/judicial-exit`, { method: "POST", headers, body: JSON.stringify(body(documentId)) });

    // Anexo de custódia com o mandado desta passagem, salvo as variações que cada caso aplica.
    const mandado = (processId: string, overrides: Record<string, unknown> = {}) =>
      admin.attachment.create({
        data: {
          tenant_id: tenant.id, entity_type: "custody_document", entity_id: processId,
          file_url: "local://mandado", status: "stored", metadata: { documentType: "mandado" }, ...overrides,
        },
        select: { id: true },
      });

    // Asserção comum de toda recusa: 422 com a razão certa e NENHUMA mutação (processo segue na custódia, sem ato).
    const refused = async (label: string, processId: string, documentId?: string) => {
      const selo = `${label}`;
      const before = await admin.impoundProcess.findUniqueOrThrow({ where: { id: processId } });
      const exitsBefore = await admin.processExit.count({ where: { tenant_id: tenant.id, process_id: processId } });
      const response = await post(processId, documentId);
      const text = await response.text();
      assert.equal(response.status, 422, `${selo}: ${text}`);
      assert.equal((JSON.parse(text) as { error: { reason: string } }).error.reason, "judicial_order_document_required", selo);
      assert.equal(await admin.processExit.count({ where: { tenant_id: tenant.id, process_id: processId } }), exitsBefore, `${selo}: nenhum ato gravado`);
      const after = await admin.impoundProcess.findUniqueOrThrow({ where: { id: processId } });
      assert.equal(after.status, before.status, `${selo}: o processo não sai`);
      assert.equal(after.frozen_at?.toISOString() ?? null, before.frozen_at?.toISOString() ?? null, `${selo}: não congela`);
    };

    // ── Controle positivo: com o mandado guardado e vivo, a saída registra e grava o mandado no ato.
    const okProcess = await seed("OK");
    const okDoc = (await mandado(okProcess.id)).id;
    const okResponse = await post(okProcess.id, okDoc);
    const okText = await okResponse.text();
    assert.equal(okResponse.status, 201, okText);
    assert.equal((JSON.parse(okText) as { data: { orderDocumentId: string } }).data.orderDocumentId, okDoc, "o mandado volta no ato");
    assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: okProcess.id } })).status, "RELEASED_BY_COURT");
    assert.equal((await admin.processExit.findFirstOrThrow({ where: { tenant_id: tenant.id, process_id: okProcess.id } })).order_document_id, okDoc);

    // ── Renajud não trava a ordem judicial que já tem mandado (a exceção é do ato gravado).
    const renajud = await seed("REN");
    const renajudDoc = (await mandado(renajud.id)).id;
    await admin.$executeRaw`
      INSERT INTO process_legal_restrictions (tenant_id, process_id, type, reason, origin, valid_from, valid_to)
      VALUES (${tenant.id}::uuid, ${renajud.id}::uuid, 'RENAJUD', 'Restrição de trânsito', 'MANUAL', clock_timestamp() - interval '1 day', NULL)`;
    const renajudResponse = await post(renajud.id, renajudDoc);
    const renajudText = await renajudResponse.text();
    assert.equal(renajudResponse.status, 201, renajudText);
    assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: renajud.id } })).status, "RELEASED_BY_COURT");

    // ── Controle vermelho: cada predicado da régua derruba a saída.
    const sem = await seed("SEM");
    await refused("sem document_id", sem.id);

    const inexistente = await seed("INE");
    await refused("id que não existe", inexistente.id, randomUUID());

    const apagado = await seed("APA");
    const apagadoDoc = (await mandado(apagado.id, { deleted_at: new Date() })).id;
    await refused("mandado apagado", apagado.id, apagadoDoc);

    const pendente = await seed("PEN");
    const pendenteDoc = (await mandado(pendente.id, { status: "pending_review" })).id;
    await refused("mandado ainda não guardado (pending_review)", pendente.id, pendenteDoc);

    const outroProcesso = await seed("OUT");
    const estranho = await seed("EST");
    const estranhoDoc = (await mandado(estranho.id)).id;
    await refused("mandado de outra passagem (outro processo)", outroProcesso.id, estranhoDoc);

    const outroTipo = await seed("TIP");
    const outroTipoDoc = (await mandado(outroTipo.id, { metadata: { documentType: "oficio" } })).id;
    await refused("documento guardado de tipo errado (oficio)", outroTipo.id, outroTipoDoc);

    const entidadeErrada = await seed("ENT");
    const entidadeErradaDoc = (await mandado(entidadeErrada.id, { entity_type: "other" })).id;
    await refused("anexo que não é documento de custódia", entidadeErrada.id, entidadeErradaDoc);

    const outraOrg = await seed("ORG");
    const outraOrgDoc = (await mandado(outraOrg.id, { tenant_id: outroTenantId })).id;
    await refused("mandado de outra organização", outraOrg.id, outraOrgDoc);

    const usado = await seed("USD");
    const usadoDoc = (await mandado(usado.id)).id;
    await admin.impoundRelease.create({ data: { tenant_id: tenant.id, process_id: usado.id, status: "AUTHORIZED", authority_document_id: usadoDoc } });
    await refused("mandado já usado por liberação não revogada", usado.id, usadoDoc);

    // ── O que a pessoa confirma é o que fica gravado: valor conferido diferente do apurado não grava nada.
    const conferido = await seed("VAL");
    const conferidoDoc = (await mandado(conferido.id)).id;
    const confirm = (value: string) => fetch(`${baseUrl}/api/v1/impound-processes/${conferido.id}/judicial-exit`, {
      method: "POST", headers, body: JSON.stringify({ ...body(conferidoDoc), confirmed_debt_amount: value }),
    });
    const changed = await confirm("1.00");
    assert.equal(changed.status, 409, await changed.clone().text());
    assert.equal(((await changed.json()) as { error: { reason: string } }).error.reason, "exit_debt_changed");
    assert.equal(await admin.processExit.count({ where: { tenant_id: tenant.id, process_id: conferido.id } }), 0);
    assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id: conferido.id } })).status, "ACTIVE_CUSTODY");
    assert.equal((await confirm("150.00")).status, 201);

    // ── Cobrança confirmada entre a leitura e a saída: o ato e o termo saem com o saldo relido sob a trava.
    const corrida = await seed("MEI");
    await mandado(corrida.id);
    const [{ ImpoundExitService }, { RlsPrismaImpoundRepository }, { createDefaultChargeService }] = await Promise.all([
      import("../src/modules/impound/impound.exit.service.js"),
      import("../src/modules/impound/impound-prisma.repository.js"),
      import("../src/modules/charging/charge.service.js"),
    ]);
    const repository = new RlsPrismaImpoundRepository(role.client as never);
    const charges = await createDefaultChargeService();
    const exitService = new ImpoundExitService(
      repository,
      (t, p, now) => charges.getReleaseChargeState(t, p, now),
      async (t, p) => {
        const read = await charges.getPublicSummary(t, p);
        await admin.processCharge.create({ data: { tenant_id: t, process_id: p, kind: "ADDITIONAL", quantity: "1.00", unit_amount: "50.00", total_amount: "50.00" } });
        return read;
      },
      (t, p, now, actorId) => charges.accrueProcess(t, p, now, actorId),
    );
    const registered = await exitService.exitByCourtOrder(
      { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: ["impound:transition", "release:process"] },
      (await repository.findProcessById(tenant.id, corrida.id))!,
      body((await mandado(corrida.id)).id),
    );
    assert.equal(registered.exit.debtOpenAmount, "200.00", "o ato leva a cobrança confirmada no meio do caminho");
    const term = await admin.impoundProcessDocument.findFirstOrThrow({ where: { tenant_id: tenant.id, process_id: corrida.id, document_type: "JUDICIAL_RELEASE_TERM" } });
    assert.equal((term.payload as { debtOpenAmount: string }).debtOpenAmount, "200.00", "o termo diz o mesmo valor");

    // Nenhum dos veículos recusados saiu do pátio.
    for (const id of [sem.id, inexistente.id, apagado.id, pendente.id, outroProcesso.id, outroTipo.id, entidadeErrada.id, outraOrg.id, usado.id]) {
      assert.equal((await admin.impoundProcess.findUniqueOrThrow({ where: { id } })).status, "ACTIVE_CUSTODY", id);
    }
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});