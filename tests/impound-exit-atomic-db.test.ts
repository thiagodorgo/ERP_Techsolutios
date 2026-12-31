import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { authorizedExit, judicialMandado } from "./helpers/exit-authorization.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-08 exige DATABASE_URL apontando para o PostgreSQL proprio da tarefa.");

type Snapshot = {
  readonly status: string | undefined;
  readonly frozenAt: string | null;
  readonly spotStatus: string | undefined;
  readonly spotProcessId: string | null;
  readonly exits: number;
  readonly events: number;
  readonly linked: number;
};

test("T-08/M6: o wrapper RLS delega toda a saida a uma unica transacao", () => {
  const source = readFileSync(new URL("../src/modules/impound/impound-prisma.repository.ts", import.meta.url), "utf8");
  assert.match(
    source,
    /performOtherDestinationExit\(input: OtherDestinationExitInput\): Promise<ImpoundProcessExitResult> \{\s+return withTenantRls\(\s+this\.prismaClient, input\.tenantId,\s+\(tx\) => new PrismaImpoundRepository\(tx\)\.performOtherDestinationExit\(input\),\s+\{ maxWait: 5_000, timeout: 60_000 \},\s+\);\s+\}/,
    "o wrapper nao pode abrir uma segunda transacao para liberar a vaga",
  );
  const transactionBody = source.slice(
    source.indexOf("async performOtherDestinationExit(input: OtherDestinationExitInput)"),
    source.indexOf("private async occupiedSpotIds("),
  );
  assert.match(transactionBody, /await vacateAuctionPickupSpots\(this\.client, input\)/, "a liberacao da vaga precisa permanecer dentro do corpo transacional");
  assert.match(source.slice(source.indexOf("async function vacateAuctionPickupSpots(")), /await yard\.vacate\(/, "a vaga se libera pelo repositorio de patio");

  // B-LEG-M01-01b (T-08/M6) — a saída judicial também delega a uma ÚNICA tx RLS e libera a vaga DENTRO dela.
  assert.match(
    source,
    /performJudicialExit\(input: JudicialExitInput\): Promise<ImpoundProcessExitResult> \{\s+return withTenantRls\(this\.prismaClient, input\.tenantId, \(tx\) => new PrismaImpoundRepository\(tx\)\.performJudicialExit\(input\)\);\s+\}/,
    "o wrapper judicial nao pode abrir uma segunda transacao para liberar a vaga",
  );
  const judicialBody = source.slice(
    source.indexOf("async performJudicialExit(input: JudicialExitInput)"),
    source.indexOf("async readChainSnapshot("),
  );
  assert.match(judicialBody, /await yard\.vacate\(/, "a liberacao da vaga judicial precisa permanecer dentro do corpo transacional");
});

test("T-08: falhas depois do ato e da vaga revertem tudo; replay concorrente grava um unico ato", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  let server: Server | undefined;

  try {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { resetImpoundRuntimeForTests }] =
      await Promise.all([
        import("../src/app.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"),
        import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/store/core-saas.store.js"),
        import("../src/modules/impound/impound.service.js"),
      ]);
    resetImpoundRuntimeForTests();
    const store = new InMemoryCoreSaasStore();
    const core = new CoreSaasRegistry(store);
    const tenant = { id: randomUUID(), name: `T08 ${randomUUID().slice(0, 8)}`, status: "active" as const, modules: [] as const, createdAt: new Date() };
    const user = {
      id: randomUUID(),
      tenantId: tenant.id,
      name: "Operador T-08",
      email: `t08-${randomUUID().slice(0, 8)}@example.com`,
      roles: ["manager"] as const,
      branchIds: [] as const,
      teams: [] as const,
      status: "active" as const,
      createdAt: new Date(),
    };
    store.saveTenant(tenant);
    store.saveUser(user);
    await admin.tenant.create({ data: { id: tenant.id, name: tenant.name, slug: `t08-${tenant.id.slice(0, 8)}` } });
    await admin.user.create({ data: { id: user.id, tenant_id: tenant.id, name: user.name, email: user.email } });
    await admin.userAccessScope.create({
      data: {
        tenant_id: tenant.id,
        user_id: user.id,
        scope_type: "ORGANIZATION",
        created_by: user.id,
        updated_by: user.id,
      },
    });
    const profile = await admin.jurisdictionProfile.create({
      data: { tenant_id: tenant.id, name: "Perfil T-08", scope: "PUBLIC_AGREEMENT" },
    });
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenant.id);
    const sourceYard = await admin.yard.create({
      data: { tenant_id: tenant.id, branch_id: branchId, name: "Patio origem T-08", address: "Endereco origem" },
    });
    const destinationYard = await admin.yard.create({
      data: { tenant_id: tenant.id, branch_id: branchId, name: "Patio destino T-08", address: "Endereco destino" },
    });
    const sourceArea = await admin.yardArea.create({
      data: { tenant_id: tenant.id, yard_id: sourceYard.id, kind: "BLOCK", name: "Origem" },
    });
    const destinationArea = await admin.yardArea.create({
      data: { tenant_id: tenant.id, yard_id: destinationYard.id, kind: "BLOCK", name: "Destino" },
    });

    const seedProcess = async (tag: string) => {
      const process = await admin.impoundProcess.create({
        data: {
          tenant_id: tenant.id,
          yard_id: sourceYard.id,
          profile_id: profile.id,
          regime_scope: profile.scope,
          regime_owner_notif_days: profile.owner_notif_days,
          regime_notice_edict_day: profile.notice_edict_day,
          regime_auction_eligible_day: profile.auction_eligible_day,
          regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model,
          regime_daily_cap: profile.daily_cap,
          regime_release_requirements: profile.release_requirements,
          status: "ACTIVE_CUSTODY",
          entered_at: new Date(Date.now() - 60_000),
          origin_authority: `Autoridade ${tag}`,
          vehicle_unidentified: true,
          unidentified_reason: `Sonda atomica ${tag}`,
        },
      });
      const spot = await admin.yardSpot.create({
        data: {
          tenant_id: tenant.id,
          area_id: sourceArea.id,
          code: `OR-${tag}`,
          status: "OCCUPIED",
          current_process_id: process.id,
        },
      });
      return { process, spot };
    };

    const afterAct = await seedProcess("ACT");
    const afterVacate = await seedProcess("VACATE");
    const concurrent = await seedProcess("RACE");
    const destinationSpot = await admin.yardSpot.create({
      data: { tenant_id: tenant.id, area_id: destinationArea.id, code: "DEST-ATOMIC", status: "FREE" },
    });

    const snapshot = async (processId: string, spotId: string): Promise<Snapshot> => {
      const [process, spot, exits, events, linked] = await Promise.all([
        admin.impoundProcess.findUnique({ where: { id: processId } }),
        admin.yardSpot.findUnique({ where: { id: spotId } }),
        admin.processExit.count({ where: { tenant_id: tenant.id, process_id: processId } }),
        admin.custodyEvent.count({ where: { tenant_id: tenant.id, process_id: processId } }),
        admin.impoundProcess.count({ where: { tenant_id: tenant.id, origin_process_id: processId } }),
      ]);
      return {
        status: process?.status,
        frozenAt: process?.frozen_at?.toISOString() ?? null,
        spotStatus: spot?.status,
        spotProcessId: spot?.current_process_id ?? null,
        exits,
        events,
        linked,
      };
    };

    const app = createApp(new MemoryCoreSaasAdapter(core));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = {
      "content-type": "application/json",
      "x-tenant-id": tenant.id,
      "x-user-id": user.id,
      "x-role": "manager",
      "x-permissions": "impound:read,impound:transition,release:approve",
    };
    const post = (processId: string, body: Record<string, unknown>) => fetch(
      `${baseUrl}/api/v1/impound-processes/${processId}/exits`,
      { method: "POST", headers, body: JSON.stringify(body) },
    );
    const externalBody = async (processId: string) => ({
      ...(await authorizedExit({ tenantId: tenant.id }, processId, admin)),
      destination_type: "OTHER",
      exit_at: new Date().toISOString(),
      reason: "Sonda atomica",
    });

    const actBefore = await snapshot(afterAct.process.id, afterAct.spot.id);
    const suffix = randomUUID().replaceAll("-", "");
    const actFunction = `t08_fail_event_${suffix}`;
    const actTrigger = `t08_fail_event_trg_${suffix}`;
    await admin.$executeRawUnsafe(`CREATE FUNCTION ${actFunction}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.process_id = '${afterAct.process.id}'::uuid THEN RAISE EXCEPTION 't08_after_act'; END IF; RETURN NEW; END $$`);
    await admin.$executeRawUnsafe(`CREATE TRIGGER ${actTrigger} BEFORE INSERT ON custody_events FOR EACH ROW EXECUTE FUNCTION ${actFunction}()`);
    const actResponse = await post(afterAct.process.id, await externalBody(afterAct.process.id));
    const actError = await actResponse.text();
    assert.equal(actResponse.status, 400, actError);
    await admin.$executeRawUnsafe(`DROP TRIGGER ${actTrigger} ON custody_events`);
    await admin.$executeRawUnsafe(`DROP FUNCTION ${actFunction}()`);
    assert.deepEqual(await snapshot(afterAct.process.id, afterAct.spot.id), actBefore, "erro depois do ato reverte processo/vaga/ato/evento/passagem");

    const vacateBefore = await snapshot(afterVacate.process.id, afterVacate.spot.id);
    // Depois da vaga livre: a falha entra na própria linha da vaga, já desocupada.
    const spotFunction = `t08_fail_spot_${suffix}`;
    const spotTrigger = `t08_fail_spot_trg_${suffix}`;
    await admin.$executeRawUnsafe(`CREATE FUNCTION ${spotFunction}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.current_process_id = '${afterVacate.process.id}'::uuid AND NEW.current_process_id IS NULL THEN RAISE EXCEPTION 't08_after_vacate'; END IF; RETURN NEW; END $$`);
    await admin.$executeRawUnsafe(`CREATE TRIGGER ${spotTrigger} AFTER UPDATE ON yard_spots FOR EACH ROW EXECUTE FUNCTION ${spotFunction}()`);
    const vacateResponse = await post(afterVacate.process.id, await externalBody(afterVacate.process.id));
    const vacateError = await vacateResponse.text();
    assert.equal(vacateResponse.status, 400, vacateError);
    await admin.$executeRawUnsafe(`DROP TRIGGER ${spotTrigger} ON yard_spots`);
    await admin.$executeRawUnsafe(`DROP FUNCTION ${spotFunction}()`);
    assert.deepEqual(await snapshot(afterVacate.process.id, afterVacate.spot.id), vacateBefore, "erro depois da vaga reverte os cinco conjuntos");
    assert.equal((await admin.yardSpot.findUnique({ where: { id: destinationSpot.id } }))?.status, "FREE");

    const raceBody = await externalBody(concurrent.process.id);
    const [raceA, raceB] = await Promise.all([post(concurrent.process.id, raceBody), post(concurrent.process.id, raceBody)]);
    assert.equal([raceA.status, raceB.status].filter((status) => status === 201).length, 1, `statuses=${raceA.status},${raceB.status}`);
    assert.equal(await admin.processExit.count({ where: { tenant_id: tenant.id, process_id: concurrent.process.id } }), 1);
    assert.equal(await admin.custodyEvent.count({ where: { tenant_id: tenant.id, process_id: concurrent.process.id } }), 1);

    // B-LEG-M01-01b (T-08) — a saída judicial é uma ÚNICA tx: falha depois do ato (no termo) reverte
    // processo/vaga/ato/evento/termo; replay concorrente grava um único ato judicial.
    const judicialAct = await seedProcess("JACT");
    const judicialRace = await seedProcess("JRACE");
    for (const seeded of [judicialAct, judicialRace]) {
      await admin.processCharge.create({
        data: { tenant_id: tenant.id, process_id: seeded.process.id, kind: "REMOVAL", quantity: "1.00", unit_amount: "150.00", total_amount: "150.00" },
      });
    }
    const judicialHeaders = { ...headers, "x-permissions": "impound:read,impound:transition,release:process" };
    const judicialBody = (documentId?: string) => ({
      court_case_number: "0001234-56.2026.8.26.0100",
      court_name: "1a Vara Civel",
      officer_name: "Oficial de Justica",
      officer_functional_id: "FUNC-123",
      order_reference: "Oficio 123/2026",
      ...(documentId ? { document_id: documentId } : {}),
      exit_at: new Date().toISOString(),
    });
    const postJudicial = (processId: string, documentId: string) => fetch(`${baseUrl}/api/v1/impound-processes/${processId}/judicial-exit`, {
      method: "POST", headers: judicialHeaders, body: JSON.stringify(judicialBody(documentId)),
    });
    const docCount = (processId: string) => admin.impoundProcessDocument.count({ where: { tenant_id: tenant.id, process_id: processId } });

    const judicialBefore = await snapshot(judicialAct.process.id, judicialAct.spot.id);
    const judicialDocBefore = await docCount(judicialAct.process.id);
    const judicialSuffix = randomUUID().replaceAll("-", "");
    const judicialFunction = `t08_fail_term_${judicialSuffix}`;
    const judicialTrigger = `t08_fail_term_trg_${judicialSuffix}`;
    await admin.$executeRawUnsafe(`CREATE FUNCTION ${judicialFunction}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.process_id = '${judicialAct.process.id}'::uuid THEN RAISE EXCEPTION 't08_judicial_term'; END IF; RETURN NEW; END $$`);
    await admin.$executeRawUnsafe(`CREATE TRIGGER ${judicialTrigger} BEFORE INSERT ON impound_process_documents FOR EACH ROW EXECUTE FUNCTION ${judicialFunction}()`);
    const judicialActDoc = (await judicialMandado({ tenantId: tenant.id }, judicialAct.process.id, admin)).document_id;
    const judicialResponse = await postJudicial(judicialAct.process.id, judicialActDoc);
    const judicialError = await judicialResponse.text();
    assert.equal(judicialResponse.status, 400, judicialError);
    await admin.$executeRawUnsafe(`DROP TRIGGER ${judicialTrigger} ON impound_process_documents`);
    await admin.$executeRawUnsafe(`DROP FUNCTION ${judicialFunction}()`);
    assert.deepEqual(await snapshot(judicialAct.process.id, judicialAct.spot.id), judicialBefore, "erro no termo judicial reverte processo/vaga/ato/evento");
    assert.equal(await docCount(judicialAct.process.id), judicialDocBefore, "erro no termo judicial nao deixa termo parcial");

    const raceDoc = (await judicialMandado({ tenantId: tenant.id }, judicialRace.process.id, admin)).document_id;
    const [judicialRaceA, judicialRaceB] = await Promise.all([postJudicial(judicialRace.process.id, raceDoc), postJudicial(judicialRace.process.id, raceDoc)]);
    assert.equal([judicialRaceA.status, judicialRaceB.status].filter((status) => status === 201).length, 1, `statuses=${judicialRaceA.status},${judicialRaceB.status}`);
    assert.equal(await admin.processExit.count({ where: { tenant_id: tenant.id, process_id: judicialRace.process.id } }), 1);
    assert.equal(await admin.custodyEvent.count({ where: { tenant_id: tenant.id, process_id: judicialRace.process.id } }), 1);
    assert.equal(await docCount(judicialRace.process.id), 1);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role.drop();
    await admin.$disconnect();
  }
});
