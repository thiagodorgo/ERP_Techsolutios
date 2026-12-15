import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import {
  closeServer,
  createEphemeralRole,
  getBaseUrl,
  requestJson,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  withApplicationName,
} from "./helpers/pg-barrier.js";

// B-LEG-M02-13a (T-A01/T-A02) — Ficha de Avaliação: os 6 campos OPCIONAIS do laudo de vistoria de recepção, no
// PostgreSQL 16 REAL, sob papel efêmero NOSUPERUSER NOBYPASSRLS, com o app inteiro (`createApp`) no modo prisma,
// pela rota HTTP. Molde: tests/b-leg-m02-10b-intake-version-db.test.ts.
//
//   A-01 · PUT .../inspection persiste os 6 campos e o GET devolve os mesmos valores (200); null quando ausentes.
//   A-02 · Laudo CONCLUÍDO não é sobrescrito pelo PUT (409); a correção por versão nova grava os 6 campos no
//          snapshot da versão e na projeção vigente.
//   A-05/A-06 · Processo de outra organização responde 404 uniforme; PUT sem `impound:inspect` responde 403.
//   E-3 · plate_condition/fuel_type são texto livre capado a 120 (sem lista fechada); > 120 é 400.
//   fuel_quantity Decimal(10,1) servido como STRING (mesmo invariante do odometer_km).

const connectionString = process.env.DATABASE_URL;
const suiteApplicationName = buildApplicationName("m0213a");
const baseConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;
const adminConnectionString = baseConnectionString ? withApplicationName(baseConnectionString, suiteApplicationName) : baseConnectionString;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M02-13a · T-A02 no PostgreSQL requer DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let baseUrl = "";

  const seed: { tenantA: string; tenantB: string; gestorA: string; campoA: string; gestorB: string; perfilA: string; perfilB: string } = {} as any;

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  const cabecalhos = (tenantId: string, userId: string, papel: string): Record<string, string> => ({
    "x-tenant-id": tenantId,
    "x-user-id": userId,
    "x-role": papel,
  });
  const gestorA = (): Record<string, string> => cabecalhos(seed.tenantA, seed.gestorA, "tenant_admin");
  const campoA = (): Record<string, string> => cabecalhos(seed.tenantA, seed.campoA, "field_technician");
  const gestorB = (): Record<string, string> => cabecalhos(seed.tenantB, seed.gestorB, "tenant_admin");

  const VISTORIA = (processId: string): string => `/api/v1/impound-processes/${processId}/inspection`;
  const VERSOES = (processId: string): string => `/api/v1/impound-processes/${processId}/inspection/versions`;

  async function sobRls<T>(tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
    const { withTenantRls } = await import("../src/database/rls.js");
    return withTenantRls(runtime, tenantId, fn);
  }

  /** Processo em custódia SEM vistoria (o PUT cria o laudo). */
  async function processoAberto(tenantId: string, perfilId: string): Promise<string> {
    const [processo] = (await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantId}::uuid, ${perfilId}::uuid, ${`FCH${randomUUID().slice(0, 4).toUpperCase()}`}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '1 day')
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    return processo!.id;
  }

  /** Processo com vistoria CONCLUÍDA (o estado que a correção por versão aceita). */
  async function processoComVistoriaConcluida(tenantId: string, perfilId: string, autor: string): Promise<{ processId: string; inspectionId: string }> {
    const [processo] = (await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantId}::uuid, ${perfilId}::uuid, ${`FCC${randomUUID().slice(0, 4).toUpperCase()}`}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '1 day')
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    const [vistoria] = (await admin.$queryRaw`
      INSERT INTO impound_intake_inspections
        (tenant_id, process_id, inspected_at, agent_name, bodywork_state, paint_state, tires_state, internal_objects,
         missing_equipment, observations, signature_status, completed_at, completed_by, created_by, updated_by)
      VALUES (${tenantId}::uuid, ${processo!.id}::uuid, now() - interval '1 day', 'Agente', 'Lataria', 'Pintura', 'Pneus',
              'Objetos', 'Nenhum', 'Laudo original', 'SIGNED', now() - interval '1 day', ${autor}::uuid, ${autor}::uuid, ${autor}::uuid)
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    return { processId: processo!.id, inspectionId: vistoria!.id };
  }

  async function snapshotVersao(tenantId: string, processId: string, versao: number): Promise<Json> {
    const [linha] = (await sobRls(tenantId, (tx: any) =>
      tx.$queryRaw`SELECT snapshot FROM impound_intake_inspection_versions WHERE process_id = ${processId}::uuid AND version = ${versao}`,
    )) as Array<Json>;
    return linha!.snapshot;
  }

  async function colunasProjecao(tenantId: string, processId: string): Promise<Json> {
    const [linha] = (await sobRls(tenantId, (tx: any) =>
      tx.$queryRaw`SELECT door_count, manufacture_year, plate_condition, fuel_type, fuel_quantity::text AS fuel_quantity, has_key
                     FROM impound_intake_inspections WHERE process_id = ${processId}::uuid`,
    )) as Array<Json>;
    return linha!;
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS, app real no modo prisma, duas organizações semeadas", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";

    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    const [posture] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<Json>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "o papel de aplicação não é superusuário nem ignora RLS");
    await assertApplicationNamePropagated(runtime, suiteApplicationName);
    (globalThis as { prisma?: unknown }).prisma = runtime;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, impound] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
    ]);
    impound.resetImpoundRuntimeForTests();
    const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime);
    server = createApp(service).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `Ficha A ${tag}`, slug: `ficha-a-${tag}`, modules: MODULOS } });
    const tenantB = await admin.tenant.create({ data: { name: `Ficha B ${tag}`, slug: `ficha-b-${tag}`, modules: MODULOS } });
    seed.tenantA = tenantA.id;
    seed.tenantB = tenantB.id;
    const gestor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Gestor do Patio", email: `gestor-${tag}@ficha.test`, status: "active" } });
    const campo = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Guincheiro", email: `campo-${tag}@ficha.test`, status: "active" } });
    const gestorDeB = await admin.user.create({ data: { tenant_id: tenantB.id, name: "Gestor B", email: `gestor-b-${tag}@ficha.test`, status: "active" } });
    seed.gestorA = gestor.id;
    seed.campoA = campo.id;
    seed.gestorB = gestorDeB.id;
    for (const [tenantId, userId] of [[tenantA.id, gestor.id], [tenantA.id, campo.id], [tenantB.id, gestorDeB.id]] as Array<[string, string]>) {
      await admin.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId },
      });
    }
    const [perfilA] = (await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantA.id}::uuid, 'Perfil A', 'PUBLIC_AGREEMENT') RETURNING id::text AS id`) as Array<{ id: string }>;
    const [perfilB] = (await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenantB.id}::uuid, 'Perfil B', 'PUBLIC_AGREEMENT') RETURNING id::text AS id`) as Array<{ id: string }>;
    seed.perfilA = perfilA!.id;
    seed.perfilB = perfilB!.id;
  });

  test("A-01: PUT persiste os 6 campos da ficha e o GET devolve os mesmos valores (200)", async () => {
    const processId = await processoAberto(seed.tenantA, seed.perfilA);
    const salvo = await requestJson(baseUrl, VISTORIA(processId), {
      method: "PUT",
      headers: gestorA(),
      body: {
        agent_name: "Recepcao",
        door_count: 4,
        manufacture_year: 2018,
        plate_condition: "Placa legível, sem avarias",
        fuel_type: "Gasolina comum",
        fuel_quantity: "12.5",
        has_key: true,
      },
    });
    assert.equal(salvo.status, 200, JSON.stringify(salvo.body));
    const dto = salvo.body.data as Json;
    assert.equal(dto.doorCount, 4);
    assert.equal(dto.manufactureYear, 2018);
    assert.equal(dto.plateCondition, "Placa legível, sem avarias");
    assert.equal(dto.fuelType, "Gasolina comum");
    assert.equal(dto.fuelQuantity, "12.5", "Decimal(10,1) servido como STRING com 1 casa");
    assert.equal(typeof dto.fuelQuantity, "string");
    assert.equal(dto.hasKey, true);

    const lido = await requestJson(baseUrl, VISTORIA(processId), { headers: gestorA() });
    assert.equal(lido.status, 200, JSON.stringify(lido.body));
    const view = lido.body as Json;
    assert.equal(view.inspection.doorCount, 4);
    assert.equal(view.inspection.manufactureYear, 2018);
    assert.equal(view.inspection.plateCondition, "Placa legível, sem avarias");
    assert.equal(view.inspection.fuelType, "Gasolina comum");
    assert.equal(view.inspection.fuelQuantity, "12.5");
    assert.equal(view.inspection.hasKey, true);
  });

  test("A-01: ausentes gravam NULL e o GET devolve null (opcionais, não bloqueiam)", async () => {
    const processId = await processoAberto(seed.tenantA, seed.perfilA);
    const salvo = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorA(), body: { agent_name: "Sem ficha" } });
    assert.equal(salvo.status, 200, JSON.stringify(salvo.body));
    const dto = salvo.body.data as Json;
    for (const campo of ["doorCount", "manufactureYear", "plateCondition", "fuelType", "fuelQuantity", "hasKey"]) {
      assert.equal(dto[campo], null, `${campo} ausente = null`);
    }
    const bruto = await colunasProjecao(seed.tenantA, processId);
    assert.deepEqual(bruto, { door_count: null, manufacture_year: null, plate_condition: null, fuel_type: null, fuel_quantity: null, has_key: null });
  });

  test("E-3: plate_condition/fuel_type preservam texto livre; acima de 120 é 400, faixas de int/bool validadas", async () => {
    const processId = await processoAberto(seed.tenantA, seed.perfilA);
    // Texto livre arbitrário (não há lista fechada no servidor) é aceito.
    const livre = await requestJson(baseUrl, VISTORIA(processId), {
      method: "PUT", headers: gestorA(),
      body: { plate_condition: "QUALQUER-TEXTO-FORA-DE-LISTA", fuel_type: "Etanol+GNV improvisado" },
    });
    assert.equal(livre.status, 200, JSON.stringify(livre.body));
    assert.equal((livre.body.data as Json).plateCondition, "QUALQUER-TEXTO-FORA-DE-LISTA");
    assert.equal((livre.body.data as Json).fuelType, "Etanol+GNV improvisado");

    const longo = "x".repeat(121);
    const r1 = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorA(), body: { plate_condition: longo } });
    assert.equal(r1.status, 400, "plate_condition acima de 120 é 400");
    const r2 = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorA(), body: { door_count: 100 } });
    assert.equal(r2.status, 400, "door_count fora de 0–99 é 400");
    const r3 = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorA(), body: { manufacture_year: 1800 } });
    assert.equal(r3.status, 400, "manufacture_year fora da faixa é 400");
    const r4 = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorA(), body: { fuel_quantity: "-1" } });
    assert.equal(r4.status, 400, "fuel_quantity negativo é 400");
    const r5 = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorA(), body: { has_key: "talvez" } });
    assert.equal(r5.status, 400, "has_key não-booleano é 400");
  });

  test("A-05/A-06: PUT sem impound:inspect é 403; processo de outra organização é 404 uniforme", async () => {
    const processId = await processoAberto(seed.tenantA, seed.perfilA);
    const negado = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: campoA(), body: { door_count: 2 } });
    assert.equal(negado.status, 403, JSON.stringify(negado.body));

    const fora = await requestJson(baseUrl, VISTORIA(processId), { headers: gestorB() });
    assert.equal(fora.status, 404, "processo de outra organização responde 404 uniforme");
    const foraPut = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorB(), body: { door_count: 2 } });
    assert.equal(foraPut.status, 404, "PUT cruzando organização também é 404");
  });

  test("A-02: laudo concluído não é sobrescrito pelo PUT (409); a correção por versão grava os 6 campos no snapshot", async () => {
    const { processId } = await processoComVistoriaConcluida(seed.tenantA, seed.perfilA, seed.gestorA);
    // PUT sobre vistoria concluída é recusado (não sobrescreve prova).
    const recusado = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorA(), body: { door_count: 4 } });
    assert.equal(recusado.status, 409, JSON.stringify(recusado.body));

    // Correção por versão nova leva os 6 campos no snapshot e na projeção vigente.
    const corrigido = await requestJson(baseUrl, VERSOES(processId), {
      method: "POST", headers: gestorA(),
      body: {
        reason: "Complemento da ficha de avaliação do veículo",
        expected_version: 1,
        door_count: 2,
        manufacture_year: 2010,
        plate_condition: "Placa amassada",
        fuel_type: "Diesel",
        fuel_quantity: "40.0",
        has_key: false,
      },
    });
    assert.equal(corrigido.status, 201, JSON.stringify(corrigido.body));
    const inspecaoCorrigida = (corrigido.body.data as Json).inspection as Json;
    assert.equal(inspecaoCorrigida.doorCount, 2);
    assert.equal(inspecaoCorrigida.fuelQuantity, "40.0");
    assert.equal(inspecaoCorrigida.hasKey, false);

    const snap = await snapshotVersao(seed.tenantA, processId, 2);
    assert.equal(snap.doorCount, 2, "o snapshot da versão 2 congela door_count");
    assert.equal(snap.manufactureYear, 2010);
    assert.equal(snap.plateCondition, "Placa amassada");
    assert.equal(snap.fuelType, "Diesel");
    assert.equal(snap.fuelQuantity, "40.0", "fuel_quantity no snapshot é STRING");
    assert.equal(snap.hasKey, false);

    const bruto = await colunasProjecao(seed.tenantA, processId);
    assert.deepEqual(bruto, { door_count: 2, manufacture_year: 2010, plate_condition: "Placa amassada", fuel_type: "Diesel", fuel_quantity: "40.0", has_key: false });
  });
}
