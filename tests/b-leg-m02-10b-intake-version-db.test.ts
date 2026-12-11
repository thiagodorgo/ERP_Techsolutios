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
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";

// B-LEG-M02-10b (T-06a..T-06e) — a prova DURÁVEL da vistoria de recepção versionada, no PostgreSQL 16 REAL,
// sob papel efêmero NOSUPERUSER NOBYPASSRLS e com o app inteiro (`createApp`) no modo prisma, pela rota HTTP.
// O §2 do plano é explícito: "Não usar Map em memória como prova" — a paridade de caminho está em
// tests/b-leg-m02-10b-intake-version.test.ts; atomicidade, RLS, CHECK, unicidade e concorrência só valem aqui.
//
//   T-06a · falha injetada DEPOIS das escritas (no evento da cadeia e na versão nova) responde erro e NÃO deixa
//           versão, projeção, evento nem auditoria gravados — versão, projeção e evento são UMA transação.
//   T-06b · RLS ENABLE+FORCE e policy pelo texto inteiro; o papel de aplicação não lê sem GUC, não cruza
//           organização e não escreve linha alheia.
//   T-06c · CHECK do motivo (e os outros CHECKs) pelo nome e pelo texto inteiro; versão > 1 sem motivo, ou com
//           motivo fora de 5–500, é recusada NO BANCO.
//   T-06d · índice único (tenant_id, process_id, version) pelo nome e pelo indexdef inteiro; duas correções
//           concorrentes sobre a mesma versão produzem no máximo UMA versão nova (trava FOR UPDATE + versão
//           esperada), com barreira escopada (pg-barrier), sem relógio.
//   T-06e · o evento INSPECTION da correção entra na cadeia hash e a verificação segue válida; outra organização
//           recebe 404 uniforme; `tenant_id` no corpo não tem autoridade; a auditoria não leva o motivo.
//
// Moldes: tests/b-leg-m02-10a-reopen-db.test.ts (app real + papel efêmero + barreira + patch de protótipo
// restaurado no mesmo passo). Semente de domínio direto no banco (processo e vistoria concluída).

const connectionString = process.env.DATABASE_URL;
const suiteApplicationName = buildApplicationName("m0210b");
const baseConnectionString = process.env.ADMIN_DATABASE_URL ?? connectionString;
const adminConnectionString = baseConnectionString ? withApplicationName(baseConnectionString, suiteApplicationName) : baseConnectionString;

const MODULOS = ["dashboard", "mobile", "tenant_checklist", "field_operations", "impound", "work_orders"];
const TABELA = "impound_intake_inspection_versions";
const AUDIT_ACTION = "impound.inspection.corrected";

type Json = Record<string, any>;

if (!connectionString) {
  test("B-LEG-M02-10b · T-06 no PostgreSQL requer DATABASE_URL", {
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

  const VERSOES = (processId: string): string => `/api/v1/impound-processes/${processId}/inspection/versions`;
  const VISTORIA = (processId: string): string => `/api/v1/impound-processes/${processId}/inspection`;

  async function sobRls<T>(tenantId: string, fn: (tx: any) => Promise<T>): Promise<T> {
    const { withTenantRls } = await import("../src/database/rls.js");
    return withTenantRls(runtime, tenantId, fn);
  }

  /** Processo em custódia com vistoria de recepção CONCLUÍDA (o estado que a correção aceita). */
  async function processoComVistoriaConcluida(tenantId: string, perfilId: string, autor: string): Promise<{ processId: string; inspectionId: string }> {
    const [processo] = (await admin.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${tenantId}::uuid, ${perfilId}::uuid, ${`VRS${randomUUID().slice(0, 4).toUpperCase()}`}, 'Orgao de transito', 'ACTIVE_CUSTODY', now() - interval '1 day')
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    const [vistoria] = (await admin.$queryRaw`
      INSERT INTO impound_intake_inspections
        (tenant_id, process_id, inspected_at, agent_name, bodywork_state, paint_state, tires_state, internal_objects,
         missing_equipment, observations, signature_status, completed_at, completed_by, created_by, updated_by)
      VALUES (${tenantId}::uuid, ${processo!.id}::uuid, now() - interval '1 day', 'Agente de recepcao', 'Lataria sem avarias',
              'Pintura regular', 'Pneus bons', 'Triangulo', 'Nenhum', 'Laudo original', 'SIGNED',
              now() - interval '1 day', ${autor}::uuid, ${autor}::uuid, ${autor}::uuid)
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    return { processId: processo!.id, inspectionId: vistoria!.id };
  }

  async function corrigir(headers: Record<string, string>, processId: string, body: Json) {
    return requestJson(baseUrl, VERSOES(processId), { method: "POST", headers, body });
  }

  async function versoes(tenantId: string, processId: string): Promise<Array<Json>> {
    return sobRls(tenantId, (tx: any) =>
      tx.$queryRaw`SELECT version, state, reason, author_id::text, previous_version_id::text, snapshot
                     FROM impound_intake_inspection_versions WHERE process_id = ${processId}::uuid ORDER BY version`,
    );
  }

  async function projecao(tenantId: string, processId: string): Promise<Json> {
    const [linha] = (await sobRls(tenantId, (tx: any) =>
      tx.$queryRaw`SELECT paint_state, observations, completed_at, updated_at, updated_by::text
                     FROM impound_intake_inspections WHERE process_id = ${processId}::uuid`,
    )) as Array<Json>;
    return linha!;
  }

  async function eventos(tenantId: string, processId: string): Promise<Array<Json>> {
    return sobRls(tenantId, (tx: any) =>
      tx.$queryRaw`SELECT seq, type, payload FROM custody_events WHERE process_id = ${processId}::uuid ORDER BY seq`,
    );
  }

  async function auditorias(tenantId: string, entityId?: string): Promise<Array<Json>> {
    return sobRls(tenantId, (tx: any) =>
      entityId === undefined
        ? tx.$queryRaw`SELECT entity_id::text, metadata FROM audit_logs WHERE action = ${AUDIT_ACTION}`
        : tx.$queryRaw`SELECT entity_id::text, metadata FROM audit_logs WHERE action = ${AUDIT_ACTION} AND entity_id = ${entityId}`,
    );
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
    const tenantA = await admin.tenant.create({ data: { name: `Vistoria A ${tag}`, slug: `vistoria-a-${tag}`, modules: MODULOS } });
    const tenantB = await admin.tenant.create({ data: { name: `Vistoria B ${tag}`, slug: `vistoria-b-${tag}`, modules: MODULOS } });
    seed.tenantA = tenantA.id;
    seed.tenantB = tenantB.id;
    const gestor = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Gestor do Patio", email: `gestor-${tag}@vistoria.test`, status: "active" } });
    const campo = await admin.user.create({ data: { tenant_id: tenantA.id, name: "Guincheiro", email: `campo-${tag}@vistoria.test`, status: "active" } });
    const gestorDeB = await admin.user.create({ data: { tenant_id: tenantB.id, name: "Gestor B", email: `gestor-b-${tag}@vistoria.test`, status: "active" } });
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

  test("T-06a: falha injetada na projeção/evento pela ROTA responde erro e NÃO deixa versão, projeção nem evento gravados", async () => {
    const { processId } = await processoComVistoriaConcluida(seed.tenantA, seed.perfilA, seed.gestorA);
    const antes = {
      projecao: await projecao(seed.tenantA, processId),
      eventos: (await eventos(seed.tenantA, processId)).length,
      auditorias: (await auditorias(seed.tenantA)).length,
    };
    const { PrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const prototipo = PrismaImpoundRepository.prototype as any;

    // (1) Falha no EVENTO da cadeia — o último passo, depois de a versão 1, a projeção e a versão 2 já estarem
    // escritas na transação. Patch de protótipo restaurado no MESMO passo.
    const eventoOriginal = prototipo.insertEventTx;
    let resposta: Awaited<ReturnType<typeof corrigir>>;
    try {
      prototipo.insertEventTx = async () => {
        throw new Error("falha injetada no evento da correção");
      };
      resposta = await corrigir(gestorA(), processId, { reason: "Correção que vai falhar no evento", expected_version: 1, paint_state: "Riscada" });
    } finally {
      prototipo.insertEventTx = eventoOriginal;
    }
    assert.equal(prototipo.insertEventTx, eventoOriginal, "protótipo restaurado");
    // O app devolve a falha genérica pelo tratador de erro que já existe (fora do bloco); o que importa é que NÃO é 201.
    assert.ok(resposta!.status >= 400 && resposta!.status !== 201, `erro na resposta: ${resposta!.status} ${JSON.stringify(resposta!.body)}`);
    assert.deepEqual(await versoes(seed.tenantA, processId), [], "nenhuma versão sobreviveu (nem a 1, nem a 2)");
    assert.deepEqual(await projecao(seed.tenantA, processId), antes.projecao, "a projeção vigente não mudou um campo");
    assert.equal((await eventos(seed.tenantA, processId)).length, antes.eventos, "nenhum evento na cadeia");

    // (2) Falha na gravação da versão NOVA (a 2), depois de a versão 1 e a projeção corrigida já escritas.
    const versaoOriginal = prototipo.insertInspectionVersionRow;
    let chamadas = 0;
    try {
      prototipo.insertInspectionVersionRow = async function (this: unknown, ...args: unknown[]) {
        chamadas += 1;
        if (chamadas === 2) throw new Error("falha injetada na versão nova");
        return versaoOriginal.apply(this, args);
      };
      resposta = await corrigir(gestorA(), processId, { reason: "Correção que vai falhar na versão", expected_version: 1, paint_state: "Riscada" });
    } finally {
      prototipo.insertInspectionVersionRow = versaoOriginal;
    }
    assert.equal(prototipo.insertInspectionVersionRow, versaoOriginal, "protótipo restaurado");
    assert.equal(chamadas, 2, "a falha caiu na versão nova, depois da versão 1");
    assert.ok(resposta!.status >= 400 && resposta!.status !== 201, `erro na resposta: ${resposta!.status}`);
    assert.deepEqual(await versoes(seed.tenantA, processId), []);
    assert.deepEqual(await projecao(seed.tenantA, processId), antes.projecao);
    assert.equal((await eventos(seed.tenantA, processId)).length, antes.eventos);
    assert.equal((await auditorias(seed.tenantA)).length, antes.auditorias, "nenhuma das duas falhas deixou trilha de correção");

    // E o mesmo pedido, sem falha, passa inteiro: a recusa anterior não deixou trava nem resíduo.
    const ok = await corrigir(gestorA(), processId, { reason: "Correção sem falha injetada", expected_version: 1, paint_state: "Riscada" });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.deepEqual((await versoes(seed.tenantA, processId)).map((linha) => linha.version), [1, 2]);
    assert.equal((await projecao(seed.tenantA, processId)).paint_state, "Riscada");
    assert.equal((await eventos(seed.tenantA, processId)).length, antes.eventos + 1);
  });

  test("T-06b: RLS FORCE — papel NOSUPERUSER NOBYPASSRLS não lê sem GUC, não cruza organização e não escreve linha alheia", async () => {
    const [tabela] = (await runtime.$queryRaw`
      SELECT c.relrowsecurity, c.relforcerowsecurity,
             (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ${TABELA}
    `) as Array<Json>;
    assert.ok(tabela, "a tabela existe");
    assert.equal(tabela!.relrowsecurity, true, "RLS ENABLE");
    assert.equal(tabela!.relforcerowsecurity, true, "RLS FORCE (vale também para o dono da tabela)");
    assert.equal(tabela!.policies, 1, "uma policy de organização");
    const [policy] = (await runtime.$queryRaw`
      SELECT polname, pg_get_expr(polqual, polrelid) AS usando, pg_get_expr(polwithcheck, polrelid) AS com_checagem
      FROM pg_policy WHERE polrelid = 'impound_intake_inspection_versions'::regclass
    `) as Array<Json>;
    const esperado = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.equal(policy!.polname, "impound_intake_inspection_versions_tenant_isolation");
    assert.equal(String(policy!.usando).replace(/\s+/g, " ").trim(), esperado);
    assert.equal(String(policy!.com_checagem).replace(/\s+/g, " ").trim(), esperado);

    // Uma versão de A pela rota e uma de B pela rota (cada organização no seu processo).
    const a = await processoComVistoriaConcluida(seed.tenantA, seed.perfilA, seed.gestorA);
    const b = await processoComVistoriaConcluida(seed.tenantB, seed.perfilB, seed.gestorB);
    assert.equal((await corrigir(gestorA(), a.processId, { reason: "Correção de A para RLS", expected_version: 1, observations: "A" })).status, 201);
    assert.equal((await corrigir(gestorB(), b.processId, { reason: "Correção de B para RLS", expected_version: 1, observations: "B" })).status, 201);

    const semGuc = (await runtime.$queryRaw`SELECT count(*)::int AS n FROM impound_intake_inspection_versions`) as Array<{ n: number }>;
    assert.equal(semGuc[0]!.n, 0, "sem GUC, zero versões visíveis");
    const inserir = (tx: any, tenantId: string, processId: string, inspectionId: string) =>
      tx.$executeRawUnsafe(
        `INSERT INTO impound_intake_inspection_versions (tenant_id, process_id, inspection_id, version, state, snapshot)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 99, 'ORIGINAL', '{}'::jsonb)`,
        tenantId,
        processId,
        inspectionId,
      );
    await assert.rejects(inserir(runtime, seed.tenantA, a.processId, a.inspectionId), "sem GUC, a inserção é recusada pelo WITH CHECK");

    const viaA = (await sobRls(seed.tenantA, (tx: any) => tx.$queryRaw`SELECT DISTINCT tenant_id::text FROM impound_intake_inspection_versions`)) as Array<Json>;
    assert.deepEqual(viaA.map((linha) => linha.tenant_id), [seed.tenantA], "o GUC de A só vê versões de A");
    const bPorA = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM impound_intake_inspection_versions WHERE process_id = ${b.processId}::uuid`,
    )) as Array<{ n: number }>;
    assert.equal(bPorA[0]!.n, 0, "A não lê as versões de B nem conhecendo o processo");
    await assert.rejects(
      sobRls(seed.tenantA, (tx: any) => inserir(tx, seed.tenantB, b.processId, b.inspectionId)),
      "com o GUC de A, inserir versão de B é recusado",
    );
    const integroB = (await sobRls(seed.tenantB, (tx: any) =>
      tx.$queryRaw`SELECT count(*)::int AS n FROM impound_intake_inspection_versions WHERE process_id = ${b.processId}::uuid`,
    )) as Array<{ n: number }>;
    assert.equal(integroB[0]!.n, 2, "B tem exatamente as suas 2 versões; nada cruzado entrou");

    // Só-inserção: nem o dono altera ou apaga uma versão gravada.
    await assert.rejects(admin.$executeRawUnsafe(`UPDATE impound_intake_inspection_versions SET reason = 'adulterado' WHERE process_id = $1::uuid`, a.processId), /append-only/);
    await assert.rejects(admin.$executeRawUnsafe(`DELETE FROM impound_intake_inspection_versions WHERE process_id = $1::uuid`, a.processId), /append-only/);
  });

  test("T-06c: CHECK do motivo — versão maior que 1 sem motivo, ou motivo fora de 5–500, é recusada no banco", async () => {
    const constraints = (await runtime.$queryRaw`
      SELECT conname, pg_get_constraintdef(oid) AS definicao FROM pg_constraint WHERE conrelid = 'impound_intake_inspection_versions'::regclass
    `) as Array<Json>;
    const porNome = new Map(constraints.map((linha) => [linha.conname as string, String(linha.definicao).replace(/\s+/g, " ").trim()]));
    assert.deepEqual(
      [...porNome.keys()].sort(),
      [
        "impound_intake_inspection_versions_author_chk",
        "impound_intake_inspection_versions_pkey",
        "impound_intake_inspection_versions_previous_chk",
        "impound_intake_inspection_versions_previous_fkey",
        "impound_intake_inspection_versions_reason_chk",
        "impound_intake_inspection_versions_snapshot_chk",
        "impound_intake_inspection_versions_tenant_id_fkey",
        "impound_intake_inspection_versions_tenant_id_inspection_id_fkey",
        "impound_intake_inspection_versions_tenant_id_process_id_fkey",
        "impound_intake_inspection_versions_version_chk",
      ].sort(),
      "o elenco de constraints é exatamente este",
    );
    assert.equal(
      porNome.get("impound_intake_inspection_versions_reason_chk"),
      "CHECK (((version = 1) OR ((reason IS NOT NULL) AND ((char_length(reason) >= 5) AND (char_length(reason) <= 500)))))",
    );
    assert.equal(porNome.get("impound_intake_inspection_versions_version_chk"), "CHECK ((version >= 1))");
    assert.equal(porNome.get("impound_intake_inspection_versions_author_chk"), "CHECK (((version = 1) OR (author_id IS NOT NULL)))");
    assert.equal(porNome.get("impound_intake_inspection_versions_previous_chk"), "CHECK (((version = 1) = (previous_version_id IS NULL)))");
    assert.equal(porNome.get("impound_intake_inspection_versions_snapshot_chk"), "CHECK ((jsonb_typeof(snapshot) = 'object'::text))");
    assert.equal(
      porNome.get("impound_intake_inspection_versions_tenant_id_process_id_fkey"),
      "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    );
    assert.equal(
      porNome.get("impound_intake_inspection_versions_tenant_id_inspection_id_fkey"),
      "FOREIGN KEY (tenant_id, inspection_id) REFERENCES impound_intake_inspections(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    );
    assert.equal(
      porNome.get("impound_intake_inspection_versions_previous_fkey"),
      "FOREIGN KEY (tenant_id, previous_version_id) REFERENCES impound_intake_inspection_versions(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    );

    // Comportamento no banco, sob o papel de aplicação (o CHECK vale para todo mundo).
    const { processId, inspectionId } = await processoComVistoriaConcluida(seed.tenantA, seed.perfilA, seed.gestorA);
    const [v1] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`INSERT INTO impound_intake_inspection_versions (tenant_id, process_id, inspection_id, version, state, snapshot)
                   VALUES (${seed.tenantA}::uuid, ${processId}::uuid, ${inspectionId}::uuid, 1, 'ORIGINAL', '{}'::jsonb) RETURNING id::text AS id`,
    )) as Array<{ id: string }>;
    const versao2 = (reason: string | null) =>
      sobRls(seed.tenantA, (tx: any) =>
        tx.$executeRawUnsafe(
          `INSERT INTO impound_intake_inspection_versions (tenant_id, process_id, inspection_id, version, state, snapshot, reason, author_id, previous_version_id)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 2, 'CORRECTION', '{}'::jsonb, $4, $5::uuid, $6::uuid)`,
          seed.tenantA,
          processId,
          inspectionId,
          reason,
          seed.gestorA,
          v1!.id,
        ),
      );
    for (const invalido of [null, "abcd", "x".repeat(501)]) {
      await assert.rejects(versao2(invalido), /impound_intake_inspection_versions_reason_chk/, `motivo ${String(invalido).slice(0, 8)} recusado`);
    }
    await versao2("Motivo valido de cinco ou mais");
    assert.deepEqual((await versoes(seed.tenantA, processId)).map((linha) => linha.version), [1, 2], "só a versão com motivo válido entrou");
  });

  test("T-06d: índice único (tenant_id,process_id,version) conferido pelo nome e indexdef inteiro; duas correções concorrentes produzem no máximo uma versão nova", async () => {
    const indices = (await runtime.$queryRaw`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = ${TABELA}
    `) as Array<Json>;
    const porIndice = new Map(indices.map((linha) => [linha.indexname as string, String(linha.indexdef).replace(/\s+/g, " ").trim()]));
    assert.deepEqual(
      [...porIndice.keys()].sort(),
      [
        "impound_intake_inspection_versions_pkey",
        "impound_intake_inspection_versions_tenant_id_id_key",
        "impound_intake_inspection_versions_tenant_id_inspection_id_idx",
        "impound_intake_inspection_versions_tenant_process_version_key",
      ],
      "o elenco de índices é exatamente este",
    );
    assert.equal(
      porIndice.get("impound_intake_inspection_versions_tenant_process_version_key"),
      "CREATE UNIQUE INDEX impound_intake_inspection_versions_tenant_process_version_key ON public.impound_intake_inspection_versions USING btree (tenant_id, process_id, version)",
      "uma versão de cada número por processo",
    );
    assert.equal(
      porIndice.get("impound_intake_inspection_versions_tenant_id_id_key"),
      "CREATE UNIQUE INDEX impound_intake_inspection_versions_tenant_id_id_key ON public.impound_intake_inspection_versions USING btree (tenant_id, id)",
    );

    // Dois processos da MESMA organização têm cada um a sua versão 1 e 2 (o índice inclui o processo).
    const outro = await processoComVistoriaConcluida(seed.tenantA, seed.perfilA, seed.gestorA);
    assert.equal((await corrigir(gestorA(), outro.processId, { reason: "Correção do outro processo", expected_version: 1, observations: "outro" })).status, 201);

    // Corrida: as duas correções partem da versão 1. A primeira ESTACIONA dentro da transação logo depois da
    // trava FOR UPDATE do processo (na leitura das versões); a segunda só é lançada depois disso e, no produto
    // certo, ENFILEIRA na trava — a barreira a observa em pg_stat_activity (Lock, application_name desta suíte)
    // antes de liberar a primeira. Sem trava, ninguém enfileira e a barreira denuncia pela causa certa.
    const { processId } = await processoComVistoriaConcluida(seed.tenantA, seed.perfilA, seed.gestorA);
    const { PrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
    const prototipo = PrismaImpoundRepository.prototype as any;
    const original = prototipo.loadInspectionVersionRows;
    let liberar!: () => void;
    let avisar!: () => void;
    const estacionada = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const chegou = new Promise<void>((resolve) => {
      avisar = resolve;
    });
    let primeiraNoPonto = false;
    prototipo.loadInspectionVersionRows = async function (this: unknown, ...args: unknown[]) {
      if (!primeiraNoPonto) {
        primeiraNoPonto = true;
        avisar();
        await estacionada;
      }
      return original.apply(this, args);
    };
    const primeira = corrigir(gestorA(), processId, { reason: "Primeira correção concorrente", expected_version: 1, observations: "primeira" });
    const segunda = chegou.then(() => corrigir(gestorA(), processId, { reason: "Segunda correção concorrente", expected_version: 1, observations: "segunda" }));
    let um: Awaited<ReturnType<typeof corrigir>> | undefined;
    let dois: Awaited<ReturnType<typeof corrigir>> | undefined;
    try {
      await chegou;
      await waitForOwnBlockedStatement(admin, {
        applicationName: suiteApplicationName,
        fragment: "FROM impound_processes",
        label: "segunda correção enfileirada na trava FOR UPDATE do processo",
      });
      liberar();
      [um, dois] = await Promise.all([primeira, segunda]);
    } finally {
      liberar();
      prototipo.loadInspectionVersionRows = original; // restaura no MESMO passo
      await Promise.allSettled([primeira, segunda]);
    }
    assert.equal(prototipo.loadInspectionVersionRows, original, "protótipo restaurado");
    assert.equal(um!.status, 201, JSON.stringify(um!.body));
    assert.equal(dois!.status, 409, JSON.stringify(dois!.body));
    assert.equal((dois!.body as Json).error.reason, "inspection_version_stale");
    const gravadas = await versoes(seed.tenantA, processId);
    assert.deepEqual(gravadas.map((linha) => linha.version), [1, 2], "UMA versão nova, não duas");
    assert.equal((gravadas[1]!.snapshot as Json).observations, "primeira", "a versão gravada é a da correção que venceu");
    assert.equal((await projecao(seed.tenantA, processId)).observations, "primeira", "a projeção é a da correção que venceu");

    // E o próprio índice, no banco: a mesma (organização, processo, versão) não entra duas vezes.
    await assert.rejects(
      sobRls(seed.tenantA, (tx: any) =>
        tx.$executeRawUnsafe(
          `INSERT INTO impound_intake_inspection_versions (tenant_id, process_id, inspection_id, version, state, snapshot, reason, author_id, previous_version_id)
           SELECT tenant_id, process_id, inspection_id, 2, 'CORRECTION', '{}'::jsonb, 'Duplicata da versão 2', author_id, previous_version_id
             FROM impound_intake_inspection_versions WHERE process_id = $1::uuid AND version = 2`,
          processId,
        ),
      ),
      /impound_intake_inspection_versions_tenant_process_version_key/,
    );
  });

  test("T-06e: o evento INSPECTION da correção entra na cadeia hash e verifyChain segue válido; cross-tenant responde 404 uniforme", async () => {
    const { processId } = await processoComVistoriaConcluida(seed.tenantA, seed.perfilA, seed.gestorA);
    const antes = await eventos(seed.tenantA, processId);
    const motivo = "Hodômetro registrado com dígito trocado";
    const corrigida = await corrigir(gestorA(), processId, { reason: motivo, expected_version: 1, odometer_km: "45210.5", tenant_id: seed.tenantB });
    assert.equal(corrigida.status, 201, JSON.stringify(corrigida.body));
    const versao = (corrigida.body as Json).data.version as Json;
    assert.equal(versao.version, 2);
    assert.equal(versao.inspection.odometerKm, "45210.5");

    const depois = await eventos(seed.tenantA, processId);
    assert.equal(depois.length, antes.length + 1, "um evento por correção");
    const ultimo = depois.at(-1)!;
    assert.equal(ultimo.type, "INSPECTION");
    assert.deepEqual(ultimo.payload, { inspectionId: versao.inspectionId, versionId: versao.id, version: 2 });
    const verificada = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/verify`, { headers: gestorA() });
    assert.equal(verificada.status, 200, JSON.stringify(verificada.body));
    assert.equal((verificada.body as Json).valid, true, "a cadeia hash segue íntegra com o evento da correção");
    assert.equal((verificada.body as Json).eventCount, depois.length, "a verificação percorreu o evento novo");

    // A versão é da organização do ator, nunca da que veio no corpo.
    const [linha] = (await sobRls(seed.tenantA, (tx: any) =>
      tx.$queryRaw`SELECT tenant_id::text FROM impound_intake_inspection_versions WHERE id = ${versao.id}::uuid`,
    )) as Array<Json>;
    assert.equal(linha!.tenant_id, seed.tenantA);

    // Auditoria: só versão e id — nunca o motivo, nunca a organização.
    const trilha = await auditorias(seed.tenantA, versao.id);
    assert.equal(trilha.length, 1, "o ato deixou uma trilha");
    // O envelope padrão de toda auditoria de requisição (já existente) + o metadado do bloco, que é só versão e id.
    const ENVELOPE = ["actorType", "correlationId", "ipAddress", "outcome", "resourceId", "resourceType", "severity", "userAgent"];
    const metadado = trilha[0]!.metadata as Json;
    assert.deepEqual(Object.keys(metadado).filter((chave) => !ENVELOPE.includes(chave)).sort(), ["version", "versionId"]);
    assert.equal(metadado.version, 2);
    assert.equal(metadado.versionId, versao.id);
    assert.equal(metadado.resourceType, "impound_intake_inspection_version");
    const textoDaTrilha = JSON.stringify(trilha[0]);
    assert.equal(textoDaTrilha.includes(motivo), false, "o motivo não vai para a auditoria");
    assert.equal(textoDaTrilha.includes(seed.tenantB), false, "a organização do corpo não vai para a auditoria");

    // Histórico pelo campo (leitura) e recusa da correção pelo campo (403).
    const historico = await requestJson(baseUrl, VERSOES(processId), { headers: campoA() });
    assert.equal(historico.status, 200, JSON.stringify(historico.body));
    assert.deepEqual(((historico.body as Json).data.items as Array<Json>).map((item) => item.version), [1, 2]);
    const negado = await corrigir(campoA(), processId, { reason: "Campo tentando corrigir", expected_version: 2, observations: "x" });
    assert.equal(negado.status, 403, JSON.stringify(negado.body));

    // Outra organização: 404 uniforme na correção e no histórico, e nada gravado.
    const cruzado = await corrigir(gestorB(), processId, { reason: "Gestor de B tentando corrigir", expected_version: 2, observations: "x" });
    assert.equal(cruzado.status, 404, JSON.stringify(cruzado.body));
    const cruzadoLe = await requestJson(baseUrl, VERSOES(processId), { headers: gestorB() });
    assert.equal(cruzadoLe.status, 404, JSON.stringify(cruzadoLe.body));
    assert.deepEqual((await versoes(seed.tenantA, processId)).map((item) => item.version), [1, 2], "nenhuma versão nova pelas tentativas negadas");
    assert.equal((await eventos(seed.tenantA, processId)).length, depois.length, "nenhum evento pelas tentativas negadas");

    // O PUT legado na vistoria concluída: 409 e nada muda (A-06 no banco).
    const put = await requestJson(baseUrl, VISTORIA(processId), { method: "PUT", headers: gestorA(), body: { observations: "sobrescrita" } });
    assert.equal(put.status, 409, JSON.stringify(put.body));
    assert.equal((put.body as Json).error.reason, "inspection_already_completed");
  });
}
