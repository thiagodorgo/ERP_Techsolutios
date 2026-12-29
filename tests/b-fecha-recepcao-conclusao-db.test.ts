import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { assertApplicationNamePropagated, buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

// B-FECHA-RECEPCAO-TELA (F1a) — T-REC-02 no PostgreSQL real, app inteiro (`createApp`) no modo prisma, papel efêmero
// NOSUPERUSER NOBYPASSRLS. Molde: tests/b-leg-m02-10b-intake-version-db.test.ts (barreira observada, sem relógio) e
// tests/b-leg-m02-03c-yard-scope-db.test.ts (concessão YARD). Roda num banco só migrado: tudo é semeado aqui.

const connectionString = process.env.DATABASE_URL;
const aplicacao = buildApplicationName("recepcao");
const baseAdmin = process.env.ADMIN_DATABASE_URL ?? connectionString;
const adminConnectionString = baseAdmin ? withApplicationName(baseAdmin, aplicacao) : baseAdmin;
const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];

type Json = Record<string, any>;
type Cabecalhos = Record<string, string>;

if (!connectionString) {
  test("T-REC-02 no PostgreSQL requer DATABASE_URL", { skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte." });
} else {
  let admin: any;
  let role: EphemeralRole;
  let runtime: any;
  let server: Server | undefined;
  let url = "";
  let prototipo: any;
  const seed = {} as { orgA: string; orgB: string; perfilA: string; patio1: string; um: Cabecalhos; dois: Cabecalhos; outroPatio: Cabecalhos; outraOrg: Cabecalhos };

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    await runtime?.$disconnect();
    await admin?.$disconnect();
  });

  const vistoria = (id: string): string => `/api/v1/impound-processes/${id}/inspection`;
  const concluir = (id: string, headers: Cabecalhos) => requestJson(url, `${vistoria(id)}/complete`, { method: "POST", headers, body: {} });
  const gravar = (id: string, headers: Cabecalhos, body: Json) => requestJson(url, vistoria(id), { method: "PUT", headers, body });
  // Papel do legado só lê com o cabeçalho da tela de onde a leitura parte (a web o manda em toda chamada). Hoje esta leitura
  // está ligada à tela de Processos; o caminho do dossiê é conferido no ponta a ponta da F1b, não aqui.
  const ler = (id: string, headers: Cabecalhos) => requestJson(url, vistoria(id), { headers: { ...headers, "x-screen-path": "/patios/processos" } });
  const motivo = (resposta: { body: unknown }): string => (resposta.body as Json).error?.reason;

  async function linhas(tx: { sql: string; id: string }): Promise<Json[]> {
    return admin.$queryRawUnsafe(tx.sql, tx.id);
  }
  const eventos = async (id: string): Promise<Json[]> => linhas({ sql: "SELECT actor_id::text FROM custody_events WHERE process_id = $1::uuid AND type = 'INSPECTION'", id });
  const registro = async (id: string): Promise<Json> =>
    (await linhas({ sql: "SELECT id::text, completed_at, completed_by::text, paint_state, updated_at FROM impound_intake_inspections WHERE process_id = $1::uuid", id }))[0]!;
  const auditorias = async (inspectionId: string): Promise<Json[]> =>
    linhas({ sql: "SELECT actor_user_id::text AS ator FROM audit_logs WHERE action = 'impound.inspection.completed' AND entity_id = $1", id: inspectionId });

  /** Processo em recepção com a vistoria preenchida e a foto obrigatória, pronta para concluir. */
  async function prontoParaConcluir({ perfilId = seed.perfilA, tipoId = null }: {
    perfilId?: string;
    tipoId?: string | null;
  } = {}): Promise<string> {
    const [processo] = (await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_type_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${seed.orgA}::uuid, ${perfilId}::uuid, ${seed.patio1}::uuid, ${tipoId}::uuid,
        ${`REC${randomUUID().slice(0, 4).toUpperCase()}`}, 'Orgao de transito', 'RECEPTION', now())
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    const id = processo!.id;
    const gravada = await gravar(id, seed.um, {
      inspected_at: new Date().toISOString(),
      bodywork_state: "Sem avarias aparentes",
      paint_state: "Sem riscos aparentes",
      tires_state: "Em bom estado",
      internal_objects: "Nenhum",
      missing_equipment: "Nenhum",
    });
    assert.equal(gravada.status, 200, JSON.stringify(gravada.body));
    const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    await new RlsPrismaImpoundRepository(runtime).addInspectionPhoto({
      tenantId: seed.orgA,
      processId: id,
      inspectionId: (gravada.body as Json).data.id,
      stage: "ENTRY",
      position: "FRONT",
      fileUrl: "local://sintetico",
      fileName: "frente.jpg",
      contentType: "image/jpeg",
      sizeBytes: 10,
      storageProvider: "local",
      storageKey: `sintetico/${randomUUID()}`,
      actorId: seed.um["x-user-id"]!,
      occurredAt: new Date(),
    } as any);
    return id;
  }

  /** Estaciona a PRIMEIRA chamada de `metodo` dentro da transação dela e devolve o controle. */
  function estacionar(metodo: string, quando: "antes" | "depois") {
    const original = prototipo[metodo];
    let liberar!: () => void;
    let avisar!: () => void;
    const espera = new Promise<void>((resolve) => { liberar = resolve; });
    const chegou = new Promise<void>((resolve) => { avisar = resolve; });
    let primeira = true;
    prototipo[metodo] = async function (this: unknown, ...args: unknown[]) {
      const minha = primeira;
      primeira = false;
      if (minha && quando === "antes") { avisar(); await espera; }
      const saida = await original.apply(this, args);
      if (minha && quando === "depois") { avisar(); await espera; }
      return saida;
    };
    return { chegou, liberar, restaurar: () => { prototipo[metodo] = original; } };
  }

  test("preparo: papel sem superusuário e sem bypass de RLS, duas organizações e dois pátios", async () => {
    process.env.NODE_ENV = "test";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(adminConnectionString!);
    role = await createEphemeralRole(admin, adminConnectionString!, createPrismaClient);
    runtime = role.client;
    const [postura] = (await runtime.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Json[];
    console.log(`# papel de execução: rolsuper=${postura!.rolsuper} rolbypassrls=${postura!.rolbypassrls}`);
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false });
    await assertApplicationNamePropagated(runtime, aplicacao);
    (globalThis as { prisma?: unknown }).prisma = runtime;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, impound, repositorio] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/impound/impound.service.js"),
      import("../src/modules/impound/impound-prisma.repository.js"),
    ]);
    impound.resetImpoundRuntimeForTests();
    prototipo = repositorio.PrismaImpoundRepository.prototype;
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime), runtime)).listen(0, "127.0.0.1");
    url = await getBaseUrl(server);

    const tag = randomUUID().slice(0, 8);
    const orgA = await admin.tenant.create({ data: { name: `Recepcao A ${tag}`, slug: `recepcao-a-${tag}`, modules: MODULOS } });
    const orgB = await admin.tenant.create({ data: { name: `Recepcao B ${tag}`, slug: `recepcao-b-${tag}`, modules: MODULOS } });
    seed.orgA = orgA.id;
    seed.orgB = orgB.id;
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, orgA.id);
    const patio1 = await admin.yard.create({ data: { tenant_id: orgA.id, branch_id: branchId, name: "Patio Um", address: "Rua Sintetica, 1" } });
    const patio2 = await admin.yard.create({ data: { tenant_id: orgA.id, branch_id: branchId, name: "Patio Dois", address: "Rua Sintetica, 2" } });
    seed.patio1 = patio1.id;
    const [perfil] = (await admin.$queryRaw`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, required_photo_sets)
      VALUES (${orgA.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', '["FRONT"]'::jsonb) RETURNING id::text AS id
    `) as Array<{ id: string }>;
    seed.perfilA = perfil!.id;

    async function pessoa(tenantId: string, nome: string, papel: string, yardId?: string): Promise<Cabecalhos> {
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: nome, email: `${nome}-${tag}@recepcao.test`, status: "active" } });
      await admin.userAccessScope.create({
        data: {
          tenant_id: tenantId,
          user_id: user.id,
          scope_type: yardId ? "YARD" : "ORGANIZATION",
          ...(yardId ? { yard_id: yardId } : {}),
          created_by: user.id,
          updated_by: user.id,
        },
      });
      return { "x-tenant-id": tenantId, "x-user-id": user.id, "x-role": papel };
    }
    seed.um = await pessoa(orgA.id, "um", "legacy_yard_operator", patio1.id);
    seed.dois = await pessoa(orgA.id, "dois", "legacy_yard_operator", patio1.id);
    seed.outroPatio = await pessoa(orgA.id, "outropatio", "legacy_yard_operator", patio2.id);
    seed.outraOrg = await pessoa(orgB.id, "outraorg", "tenant_admin");
  });

  test("F6 moto e reboque: lista, revisão e conclusão concordam entre memória e Prisma", async () => {
    const [{ RlsPrismaImpoundRepository }, { InMemoryImpoundRepository }, { getMemoryVehicleTypeRepositoryForTests }, { buildYardPhotoRequirements, resolveRequiredPhotoSets }, { buildInspectionReviewRow }] = await Promise.all([
      import("../src/modules/impound/impound-prisma.repository.js"),
      import("../src/modules/impound/impound.repository.js"),
      import("../src/modules/vehicle-types/vehicle-types.service.js"),
      import("../src/modules/impound/impound.intake.js"),
      import("../src/modules/impound/impound.inspection-review.js"),
    ]);
    const repo = new RlsPrismaImpoundRepository(runtime);
    for (const [category, name, kind, excluded] of [["MOTORCYCLE", "Motocicleta F6", "MOTORCYCLE", "ROOF"], ["TRUCK", "Reboque F6", "TRAILER", "ENGINE"]] as const) {
      const type = await admin.vehicleType.create({ data: { tenant_id: seed.orgA, name, category } });
      const [profile] = await admin.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope, required_photo_sets) VALUES (${seed.orgA}::uuid, ${name}, 'PUBLIC_AGREEMENT', ${JSON.stringify(["FRONT", "REAR", excluded])}::jsonb) RETURNING id::text AS id` as Array<{ id: string }>;
      const id = await prontoParaConcluir({ perfilId: profile!.id, tipoId: type.id });
      const response = await ler(id, seed.um);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const published = buildYardPhotoRequirements(["FRONT", "REAR", excluded], kind).filter((item) => item.required).map((item) => item.position);
      assert.deepEqual((response.body as Json).requiredSets, published);
      assert.deepEqual(published, ["FRONT", "REAR"]);
      const rejected = await concluir(id, seed.um);
      assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
      assert.match(JSON.stringify(rejected.body), /photo_set_missing:REAR/);
      const process = (await repo.findProcessById(seed.orgA, id))!;
      const state = (await repo.getIntakeState(seed.orgA, id))!;
      const [facts] = await repo.listInspectionReviewFacts(seed.orgA, [process]);
      assert.deepEqual(buildInspectionReviewRow(process, facts).entryPhotos.missingSets, ["REAR"]);

      // A mesma ficha e as mesmas fotos, carregadas no repositório de memória.
      const memory = new InMemoryImpoundRepository();
      const internals = memory as any;
      internals.processes.set(id, process);
      internals.inspections.set(id, state.inspection);
      internals.photos.push(...(await repo.listInspectionPhotos(seed.orgA, state.inspection!.id)).map((photo) => ({ ...photo, tenantId: seed.orgA, inspectionId: state.inspection!.id, processId: id })));
      memory.setProfileRequiredSetsForTests(seed.orgA, profile!.id, ["FRONT", "REAR", excluded]);
      (getMemoryVehicleTypeRepositoryForTests() as any).vehicleTypes.set(type.id, { id: type.id, tenantId: seed.orgA, name, category, isActive: true, createdAt: new Date(), updatedAt: new Date() });
      const memoryState = (await memory.getIntakeState(seed.orgA, id))!;
      assert.deepEqual(resolveRequiredPhotoSets(memoryState.profileRequiredSets, memoryState.vehicleInspectionType), resolveRequiredPhotoSets(state.profileRequiredSets, state.vehicleInspectionType));
      assert.deepEqual(memoryState.storedSets, state.storedSets);

      await repo.addInspectionPhoto({ tenantId: seed.orgA, processId: id, inspectionId: state.inspection!.id, stage: "ENTRY", position: "REAR", fileUrl: "local://sintetico", fileName: "traseira.jpg", contentType: "image/jpeg", sizeBytes: 10, storageProvider: "local", storageKey: `sintetico/${randomUUID()}`, actorId: seed.um["x-user-id"]!, occurredAt: new Date() });
      const completed = await concluir(id, seed.um);
      assert.equal(completed.status, 200, JSON.stringify(completed.body));
    }
  });

  test("T-REC-02 conclusão concorrente, dado apagado no meio, revisão velha e recorte de pátio", async (t) => {
    await t.test("duas pessoas concluem ao mesmo tempo: a segunda espera, recebe 200 e nada muda", async () => {
      const id = await prontoParaConcluir();
      const parada = estacionar("insertEventTx", "antes");
      let primeira: Awaited<ReturnType<typeof concluir>>;
      let segunda: Awaited<ReturnType<typeof concluir>>;
      const p1 = concluir(id, seed.um);
      const p2 = parada.chegou.then(() => concluir(id, seed.dois));
      try {
        await parada.chegou;
        await waitForOwnBlockedStatement(admin, { applicationName: aplicacao, fragment: "impound_intake_inspections", label: "segunda conclusão na fila da vistoria" });
        parada.liberar();
        [primeira, segunda] = await Promise.all([p1, p2]);
      } finally {
        parada.liberar();
        parada.restaurar();
        await Promise.allSettled([p1, p2]);
      }
      assert.equal(primeira!.status, 200, JSON.stringify(primeira!.body));
      assert.equal(segunda!.status, 200, JSON.stringify(segunda!.body));
      assert.deepEqual((segunda!.body as Json).data, (primeira!.body as Json).data, "as duas respostas são o mesmo registro");
      const gravado = await registro(id);
      assert.equal(gravado.completed_by, seed.um["x-user-id"], "o autor é quem concluiu primeiro");
      assert.deepEqual((await eventos(id)).map((linha) => linha.actor_id), [seed.um["x-user-id"]], "um só evento de vistoria na cadeia");

      // Repetição mais tarde (resposta perdida): mesmo registro, sem evento e sem outra linha de auditoria.
      const repetida = await concluir(id, seed.dois);
      assert.equal(repetida.status, 200);
      assert.deepEqual(await registro(id), gravado);
      assert.equal((await eventos(id)).length, 1);
      assert.equal((await auditorias(gravado.id)).length, 1, "a auditoria registra a conclusão uma vez");
      const integridade = await requestJson(url, `/api/v1/impound-processes/${id}/verify`, { headers: { ...seed.um, "x-screen-path": "/patios/processos" } });
      assert.equal(integridade.status, 200, JSON.stringify(integridade.body));
      assert.match(JSON.stringify(integridade.body), /"valid":true/);
    });

    await t.test("campo apagado por um salvamento em curso: a conclusão relê sob trava e recusa sem gravar", async () => {
      const id = await prontoParaConcluir();
      const antes = await registro(id);
      const parada = estacionar("upsertInspection", "depois"); // o salvamento já escreveu e ainda não confirmou
      let salvou: Awaited<ReturnType<typeof gravar>>;
      let concluiu: Awaited<ReturnType<typeof concluir>>;
      const p1 = gravar(id, seed.dois, { paint_state: "" });
      const p2 = parada.chegou.then(() => concluir(id, seed.um));
      try {
        await parada.chegou;
        await waitForOwnBlockedStatement(admin, { applicationName: aplicacao, fragment: "impound_intake_inspections", label: "conclusão na fila do salvamento" });
        parada.liberar();
        [salvou, concluiu] = await Promise.all([p1, p2]);
      } finally {
        parada.liberar();
        parada.restaurar();
        await Promise.allSettled([p1, p2]);
      }
      assert.equal(salvou!.status, 200, JSON.stringify(salvou!.body));
      assert.equal(concluiu!.status, 409, JSON.stringify(concluiu!.body));
      assert.equal(motivo(concluiu!), "reception_inspection_incomplete");
      const depois = await registro(id);
      assert.equal(depois.completed_at, null);
      assert.equal(depois.completed_by, null);
      assert.equal(depois.paint_state, null);
      assert.equal((await eventos(id)).length, 0, "nenhum evento na cadeia");
      assert.equal((await auditorias(antes.id)).length, 0);
    });

    await t.test("revisão: vem na leitura e na gravação, a velha recebe 409 e a mesma pessoa grava dois campos seguidos", async () => {
      const id = await prontoParaConcluir();
      const revisao0 = ((await ler(id, seed.um)).body as Json).draftRevision;
      assert.match(String(revisao0), /^[0-9a-f]{64}$/);
      const campo1 = await gravar(id, seed.um, { bodywork_state: "Porta riscada", expected_draft_revision: revisao0 });
      assert.equal(campo1.status, 200, JSON.stringify(campo1.body));
      const revisao1 = (campo1.body as Json).data.draftRevision;
      assert.equal(((await ler(id, seed.um)).body as Json).draftRevision, revisao1, "leitura e gravação concordam");
      const campo2 = await gravar(id, seed.um, { tires_state: "Gastos", expected_draft_revision: revisao1 });
      assert.equal(campo2.status, 200, "a pessoa não conflita consigo mesma");
      const velha = await gravar(id, seed.dois, { tires_state: "Novos", expected_draft_revision: revisao0 });
      assert.equal(velha.status, 409, JSON.stringify(velha.body));
      assert.equal(motivo(velha), "entry_draft_conflict");
      assert.equal(((await ler(id, seed.um)).body as Json).inspection.tiresState, "Gastos");
    });

    await t.test("abrir ao mesmo tempo: quem chega depois com a vistoria já criada recebe 409 e não troca a data", async () => {
      const [processo] = (await admin.$queryRaw`
        INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, status, entered_at)
        VALUES (${seed.orgA}::uuid, ${seed.perfilA}::uuid, ${seed.patio1}::uuid, 'REC0N01', 'Orgao de transito', 'RECEPTION', now()) RETURNING id::text AS id
      `) as Array<{ id: string }>;
      const id = processo!.id;
      const criada = await gravar(id, seed.um, { inspected_at: "2026-12-20T10:00:00.000Z", expected_draft_revision: "nova" });
      assert.equal(criada.status, 200, JSON.stringify(criada.body));
      const segunda = await gravar(id, seed.dois, { inspected_at: "2026-12-20T11:00:00.000Z", expected_draft_revision: "nova" });
      assert.equal(segunda.status, 409, JSON.stringify(segunda.body));
      assert.equal(motivo(segunda), "entry_draft_conflict");
      assert.equal(((await ler(id, seed.um)).body as Json).inspection.inspectedAt, "2026-12-20T10:00:00.000Z");
    });

    await t.test("outro pátio e outra organização: 404 igual ao de um processo que não existe, sem efeito", async () => {
      const id = await prontoParaConcluir();
      const antes = await registro(id);
      const inexistente = randomUUID();
      for (const quem of [seed.outroPatio, seed.outraOrg]) {
        for (const chamada of [ler, (alvo: string, h: Cabecalhos) => gravar(alvo, h, { paint_state: "invasao" }), concluir]) {
          const negada = await chamada(id, quem);
          const referencia = await chamada(inexistente, quem);
          assert.equal(negada.status, 404, JSON.stringify(negada.body));
          assert.equal(motivo(negada), motivo(referencia), "o mesmo motivo do que não existe");
        }
      }
      assert.deepEqual(await registro(id), antes, "nada mudou no processo alheio");
      assert.equal((await eventos(id)).length, 0);
    });
  });
}
