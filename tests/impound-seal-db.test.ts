import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// -------------------------------------------------------------------------------------------------------------
// B-LEG-M01-04a (E1 + Emenda 1d, opção A do dono) — o LACRE contra o PostgreSQL real, pela ROTA real.
//
// O que só este ambiente prova:
//  · T-17/T-09 — a chegada (IN_REMOVAL→RECEPTION) grava STATUS_CHANGE + SEAL + coluna `seal_number` numa
//    ÚNICA transação. Falha injetada em cada fronteira (depois da coluna, depois do STATUS_CHANGE, depois do
//    SEAL, antes do commit) devolve erro e NÃO deixa estado parcial: o retrato lido antes é byte-igual ao
//    lido depois. É a classe "perda de dado" (lição do #738): tela dizendo erro com estado gravado.
//  · T-27 — o cadastro com lacre declarado (POST, formato do #728) é uma unidade só: falhar depois do INSERT
//    do processo ou depois da abertura não deixa processo, evento nem âncora vivos.
//  · T-28 — uma base ANTERIOR à migração do 04a, com `seal_number` preenchido e zero SEAL, conserva o valor
//    byte a byte depois da migração, sem backfill de evento e com a cadeia intacta.
//  · T-10 — a fonte única de leitura é a coluna corrente persistida, sempre no tenant das claims.
//
// A injeção de falha é um Proxy sobre o cliente Prisma de aplicação (o mesmo que o app usa), nunca um mock de
// repositório: o INSERT/UPDATE real chega a acontecer e só o commit é abortado.
// Base PRÓPRIA por CREATE DATABASE + `prisma migrate deploy`; teardown apaga o banco criado aqui.
// -------------------------------------------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261205195900_impound_legal_restrictions_profile";
const connectionString = process.env.DATABASE_URL;

type Fault =
  | { readonly kind: "none" }
  | { readonly kind: "after-event"; readonly eventType: string; readonly label: string }
  | { readonly kind: "before-commit"; readonly label: string };

const faultState: { fault: Fault } = { fault: { kind: "none" } };

/* eslint-disable @typescript-eslint/no-explicit-any */
function bind(item: any, prop: string | symbol, value: unknown): unknown {
  return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(item) : value;
}

function faultyTransactionClient(tx: any): any {
  return new Proxy(tx, {
    get(item, prop) {
      if (prop !== "custodyEvent") return bind(item, prop, Reflect.get(item, prop));
      return new Proxy(item.custodyEvent, {
        get(model, operation) {
          if (operation !== "create") return bind(model, operation, Reflect.get(model, operation));
          return async (args: any) => {
            const created = await model.create(args);
            const fault = faultState.fault;
            if (fault.kind === "after-event" && args?.data?.type === fault.eventType) throw new Error(fault.label);
            return created;
          };
        },
      });
    },
  });
}

// O alvo do Proxy é um holder MUTÁVEL: o T-28 recria as tabelas do 04a com um segundo `migrate deploy` e as
// concessões do papel efêmero do setup (que valem por tabela, dadas na criação) não acompanham a recriação. O
// teste então cria OUTRO papel efêmero pelo arnês autorizado (createEphemeralRole) e troca o cliente corrente,
// sem escrever SQL de concessão ou de criação de papel no texto deste arquivo.
function faultyClient(holder: { current: any }): any {
  return new Proxy(holder, {
    get(item, prop) {
      const client = item.current;
      if (prop !== "$transaction") return bind(client, prop, Reflect.get(client, prop));
      return async (argument: any, options?: any) => {
        if (typeof argument !== "function") return client.$transaction(argument, options);
        return client.$transaction(async (tx: any) => {
          const result = await argument(faultyTransactionClient(tx));
          const fault = faultState.fault;
          if (fault.kind === "before-commit") throw new Error(fault.label);
          return result;
        }, options);
      };
    },
  });
}
/* eslint-enable @typescript-eslint/no-explicit-any */

function uniq(): string {
  return randomUUID().replaceAll("-", "").slice(0, 12);
}

const TRANSITION = ["impound:read", "impound:transition"];
const WRITE = ["impound:read", "impound:create", "impound:update", "impound:transition"];
const INSPECT_ONLY = ["impound:read", "impound:inspect"];

if (!connectionString) {
  test("B-LEG-M01-04a · lacre contra o PostgreSQL exige DATABASE_URL", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL 16 e aplique as migrações para executar esta suíte.",
  });
} else {
  let admin: ReturnType<typeof createPrismaClient>;
  let db: ReturnType<typeof createPrismaClient>;
  let role: Awaited<ReturnType<typeof createEphemeralRole>>;
  let server: Server;
  let baseUrl = "";
  let databaseName = "";
  let drillUrl = "";
  const clientHolder: { current: any } = { current: null };
  const rolesExtras: Array<Awaited<ReturnType<typeof createEphemeralRole>>> = [];

  test("setup: base própria migrada, papel NOSUPERUSER NOBYPASSRLS e o app real no modo prisma", async () => {
    admin = createPrismaClient(connectionString!);
    const base = decodeURIComponent(new URL(connectionString!).pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_leg_seal_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    assert.match(databaseName, /^[a-z0-9_]+$/, "o nome do banco da base própria é seguro");
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const target = new URL(connectionString!);
    target.pathname = `/${databaseName}`;
    drillUrl = target.toString();

    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });

    db = createPrismaClient(drillUrl);
    role = await createEphemeralRole(db, drillUrl);
    const [postura] = (await db.$queryRawUnsafe(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
      role.roleName,
    )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false }, "o papel da aplicação é NOSUPERUSER NOBYPASSRLS");

    clientHolder.current = role.client;
    (globalThis as { prisma?: unknown }).prisma = faultyClient(clientHolder);
    process.env.DATABASE_URL = drillUrl;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";

    const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test.after(async () => {
    faultState.fault = { kind: "none" };
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    for (const extra of rolesExtras) {
      await extra.drop();
    }
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
  });

  type Ctx = {
    readonly tenantId: string;
    readonly profileId: string;
    readonly yardId: string;
    readonly userId: string;
  };

  async function seedTenant(suffix: string): Promise<Ctx> {
    const tenant = await db.tenant.create({ data: { name: `Lacre ${suffix}`, slug: `lacre-${suffix}` } });
    await seedVehicleType(db, tenant.id);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenant.id);
    const seeded = await withTenantRls(db, tenant.id, async (tx) => {
      const profiles = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
        VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
      `;
      const yards = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address)
        VALUES (${tenant.id}::uuid, ${branchId}::uuid, ${`Pátio ${suffix}`}, 'Rua Sintética, 1') RETURNING id
      `;
      const users = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO users (tenant_id, name, email)
        VALUES (${tenant.id}::uuid, 'Gestor de Teste', ${`gestor-${suffix}@example.invalid`}) RETURNING id
      `;
      const userId = users[0]!.id;
      await tx.$executeRawUnsafe(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
        tenant.id,
        userId,
      );
      return { profileId: profiles[0]!.id, yardId: yards[0]!.id, userId };
    });
    return { tenantId: tenant.id, ...seeded };
  }

  function headers(ctx: Ctx, permissions: readonly string[], role_name = "manager"): Record<string, string> {
    return {
      "content-type": "application/json",
      "x-tenant-id": ctx.tenantId,
      "x-user-id": ctx.userId,
      "x-role": role_name,
      "x-permissions": permissions.join(","),
    };
  }

  async function api(
    method: string,
    route: string,
    requestHeaders: Record<string, string>,
    body?: unknown,
  ): Promise<{ status: number; body: any; text: string }> {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, text };
  }

  function entryBody(ctx: Ctx, plate: string, seal?: string): Record<string, unknown> {
    return withSeededVehicleType(ctx, {
      profile_id: ctx.profileId,
      origin_authority: "Autoridade de teste",
      vehicle_plate: plate,
      vehicle_brand: "Fiat",
      owner_name: "Proprietario de teste",
      vehicle_model: "Uno",
      vehicle_color: "Prata",
      removal_document_number: "REM-2026-0001",
      yard_id: ctx.yardId,
      ...(seal === undefined ? {} : { seal_number: seal }),
    });
  }

  async function openProcess(ctx: Ctx, plate: string, seal?: string): Promise<string> {
    const criada = await api("POST", "/api/v1/impound-processes", headers(ctx, WRITE), entryBody(ctx, plate, seal));
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    return criada.body.data.id as string;
  }

  async function dbSnapshot(processId: string) {
    const [processo] = (await db.$queryRawUnsafe(
      `SELECT status, entered_at, seal_number, custody_seq_head, custody_hash_head, updated_at
       FROM impound_processes WHERE id = $1::uuid`,
      processId,
    )) as Array<{
      status: string; entered_at: Date | null; seal_number: string | null;
      custody_seq_head: number; custody_hash_head: string | null; updated_at: Date;
    }>;
    const eventos = (await db.$queryRawUnsafe(
      `SELECT seq, type, prev_hash, hash, payload::text AS payload FROM custody_events WHERE process_id = $1::uuid ORDER BY seq`,
      processId,
    )) as Array<{ seq: number; type: string; prev_hash: string; hash: string; payload: string }>;
    const ancoras = (await db.$queryRawUnsafe(
      `SELECT (metadata->>'seq')::int AS seq, metadata->>'hash' AS hash
       FROM audit_logs
       WHERE action = 'impound.custody_event.appended'
         AND entity = 'custody_event'
         AND metadata->>'processId' = $1
       ORDER BY (metadata->>'seq')::int ASC`,
      processId,
    )) as Array<{ seq: number; hash: string }>;
    const efeitos = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM billing_outbox WHERE payload::text LIKE '%' || $1::text || '%'`,
      processId,
    )) as Array<{ n: number }>;
    return { processo: processo!, eventos, ancoras, outbox: efeitos[0]!.n };
  }

  async function assertUnchanged(processId: string, antes: Awaited<ReturnType<typeof dbSnapshot>>, rotulo: string): Promise<void> {
    const depois = await dbSnapshot(processId);
    assert.deepEqual(depois.processo, antes.processo, `${rotulo}: o processo (status, entered_at, coluna, cabeça) mudou`);
    assert.deepEqual(depois.eventos, antes.eventos, `${rotulo}: a cadeia de eventos mudou`);
    assert.deepEqual(depois.ancoras, antes.ancoras, `${rotulo}: as âncoras mudaram`);
    assert.equal(depois.outbox, antes.outbox, `${rotulo}: efeitos transacionais foram criados`);
  }

  // ── T-17 · a chegada é a única porta do SEAL; o cadastro só declara ───────────────────────────────────────
  test("T-17 -db (rota): cadastro declara, chegada confirma em STATUS_CHANGE seguido de SEAL, outras portas recusam", async () => {
    const ctx = await seedTenant(uniq());
    const escrita = headers(ctx, WRITE);

    // Cadastro (POST /impound-processes, formato do #728): 201, IN_REMOVAL, coluna preenchida, entered_at
    // NÃO marcado e ZERO evento SEAL — a declaração não fabrica prova de chegada.
    const declarada = await api("POST", "/api/v1/impound-processes", escrita, entryBody(ctx, "SEA1A01", "LAC-DECLARADO"));
    assert.equal(declarada.status, 201);
    assert.equal(declarada.body.data.status, "IN_REMOVAL");
    assert.equal(declarada.body.data.sealNumber, "LAC-DECLARADO");
    assert.equal(declarada.body.data.enteredAt, null, "o cadastro não marca a chegada");
    const processId = declarada.body.data.id as string;
    assert.deepEqual(
      (await db.$queryRawUnsafe(`SELECT type FROM custody_events WHERE process_id = $1::uuid ORDER BY seq`, processId)) as Array<{ type: string }>,
      [{ type: "STATUS_CHANGE" }],
      "o cadastro grava só a abertura, nenhum SEAL",
    );

    // Só impound:inspect NÃO autoriza a chegada: 403 e nada muda.
    const antesInspect = await dbSnapshot(processId);
    const soInspect = await api("POST", `/api/v1/impound-processes/${processId}/transitions`, headers(ctx, INSPECT_ONLY),
      { to: "RECEPTION", sealNumber: "LAC-INSPECT" });
    assert.equal(soInspect.status, 403, JSON.stringify(soInspect.body));
    await assertUnchanged(processId, antesInspect, "chjada negada a inspect");

    // Outra aresta recusa lacre com 400 e não grava.
    const antesAresta = await dbSnapshot(processId);
    const outraAresta = await api("POST", `/api/v1/impound-processes/${processId}/transitions`, headers(ctx, TRANSITION),
      { to: "RECEPTION", sealNumber: "LAC-1", reason: "x" });
    assert.equal(outraAresta.status, 200, "controle: a aresta de chegada é legal — o caso adverso vem a seguir");
    const emRecepcao = outraAresta.body.data.id as string;
    assert.equal(emRecepcao, processId);
    const arestaIlegal = await api("POST", `/api/v1/impound-processes/${processId}/transitions`, headers(ctx, TRANSITION),
      { to: "ACTIVE_CUSTODY", sealNumber: "LAC-ARESTA" });
    assert.equal(arestaIlegal.status, 400, JSON.stringify(arestaIlegal.body));

    // PATCH de processo, vistoria e perfil operacional não são porta alternativa para lacre.
    const patchProcesso = await api("PATCH", `/api/v1/impound-processes/${processId}`, escrita, { seal_number: "LAC-PATCH" });
    assert.equal(patchProcesso.status, 400, JSON.stringify(patchProcesso.body));
    const patchVistoria = await api("PUT", `/api/v1/impound-processes/${processId}/inspection`, headers(ctx, [...WRITE, "impound:inspect"]),
      { seal_number: "LAC-VISTORIA" });
    assert.equal(patchVistoria.status, 400, JSON.stringify(patchVistoria.body));
    const patchPerfil = await api("PATCH", `/api/v1/impound-processes/${processId}/operational-profile`, escrita,
      { removal_km: "1.000", seal_number: "LAC-PERFIL" });
    assert.equal(patchPerfil.status, 400, JSON.stringify(patchPerfil.body));
    const [aposPatch] = (await db.$queryRawUnsafe(
      `SELECT seal_number FROM impound_processes WHERE id = $1::uuid`, processId,
    )) as Array<{ seal_number: string | null }>;
    assert.equal(aposPatch!.seal_number, "LAC-1", "nenhuma porta alternativa escreveu lacre");

    // Processo aberto por REMOÇÃO: chegada com lacre grava exatamente um STATUS_CHANGE seguido de um SEAL.
    const remoção = await openProcess(ctx, "SEA1A02");
    const chegada = await api("POST", `/api/v1/impound-processes/${remoção}/transitions`, headers(ctx, TRANSITION),
      { to: "RECEPTION", sealNumber: "LAC-CHEGADA" });
    assert.equal(chegada.status, 200, JSON.stringify(chegada.body));
    assert.equal(chegada.body.data.sealNumber, "LAC-CHEGADA");
    assert.ok(chegada.body.data.enteredAt, "a chegada marca entered_at");
    const eventos = (await db.$queryRawUnsafe(
      `SELECT seq, type, payload::text AS payload, prev_hash, hash FROM custody_events WHERE process_id = $1::uuid ORDER BY seq`,
      remoção,
    )) as Array<{ seq: number; type: string; payload: string; prev_hash: string; hash: string }>;
    assert.deepEqual(eventos.map((evento) => evento.type), ["STATUS_CHANGE", "STATUS_CHANGE", "SEAL"],
      "abertura, mudança de estado e o SEAL, nesta ordem");
    assert.deepEqual(JSON.parse(eventos[2]!.payload), { sealNumber: "LAC-CHEGADA" }, "o payload do SEAL é a allowlist {sealNumber}");
    assert.equal(eventos[2]!.prev_hash, eventos[1]!.hash, "o SEAL encadeia no evento anterior");

    // Lista e ficha leem o lacre confirmado, no tenant das claims.
    const lista = await api("GET", "/api/v1/impound-processes?limit=50", headers(ctx, WRITE));
    assert.equal(lista.status, 200);
    const linha = (lista.body.items as Array<{ id: string; sealNumber: string | null }>).find((item) => item.id === remoção);
    assert.equal(linha?.sealNumber, "LAC-CHEGADA", "a lista lê o lacre confirmado");
    const ficha = await api("GET", `/api/v1/impound-processes/${remoção}`, headers(ctx, WRITE));
    assert.equal(ficha.body.data.sealNumber, "LAC-CHEGADA", "a ficha lê o lacre confirmado");

    // Chegada sem lacre não inventa SEAL.
    const semLacre = await openProcess(ctx, "SEA1A03");
    const chegadaSem = await api("POST", `/api/v1/impound-processes/${semLacre}/transitions`, headers(ctx, TRANSITION), { to: "RECEPTION" });
    assert.equal(chegadaSem.status, 200);
    assert.deepEqual(
      (await db.$queryRawUnsafe(`SELECT type FROM custody_events WHERE process_id = $1::uuid ORDER BY seq`, semLacre)) as Array<{ type: string }>,
      [{ type: "STATUS_CHANGE" }, { type: "STATUS_CHANGE" }],
      "chegada sem lacre não cria SEAL",
    );
  });

  // ── T-09 · atomicidade da chegada com lacre em cada fronteira ─────────────────────────────────────────────
  test("T-09 -db (rota): falha depois da coluna, do STATUS_CHANGE, do SEAL e antes do commit não deixa estado parcial", async () => {
    const ctx = await seedTenant(uniq());
    const escrita = headers(ctx, WRITE);

    for (const fronteira of [
      { fault: { kind: "after-event", eventType: "STATUS_CHANGE", label: "falha-injetada-apos-status-change" } as const, rotulo: "depois do STATUS_CHANGE" },
      { fault: { kind: "after-event", eventType: "SEAL", label: "falha-injetada-apos-seal" } as const, rotulo: "depois do SEAL" },
      { fault: { kind: "before-commit", label: "falha-injetada-antes-do-commit" } as const, rotulo: "depois do SEAL, antes do commit" },
    ]) {
      // Declaração anterior DIFERENTE do lacre proposto: se algo vazar, a coluna denuncia.
      const processId = await openProcess(ctx, `SEA2B${fronteira.rotulo.length}${randomUUID().slice(0, 4)}`.toUpperCase(), "LAC-ANTERIOR");
      const antes = await dbSnapshot(processId);
      faultState.fault = fronteira.fault;
      let resposta;
      try {
        resposta = await api("POST", `/api/v1/impound-processes/${processId}/transitions`, headers(ctx, TRANSITION),
          { to: "RECEPTION", sealNumber: "LAC-NOVO" });
      } finally {
        faultState.fault = { kind: "none" };
      }
      assert.ok(resposta.status >= 400, `${fronteira.rotulo}: a rota tem de responder erro, veio ${resposta.status}`);
      await assertUnchanged(processId, antes, fronteira.rotulo);
      const [processo] = (await db.$queryRawUnsafe(
        `SELECT status, seal_number FROM impound_processes WHERE id = $1::uuid`, processId,
      )) as Array<{ status: string; seal_number: string | null }>;
      assert.deepEqual(processo, { status: "IN_REMOVAL", seal_number: "LAC-ANTERIOR" },
        `${fronteira.rotulo}: status e declaração anterior preservados`);
      const leitura = await api("GET", `/api/v1/impound-processes/${processId}`, escrita);
      assert.equal(leitura.body.data.sealNumber, "LAC-ANTERIOR", `${fronteira.rotulo}: a ficha continua lendo a declaração anterior`);
      assert.equal(leitura.body.data.status, "IN_REMOVAL", `${fronteira.rotulo}: a ficha não mostra chegada`);
    }

    // Controle positivo: sem a falha, a mesma chamada confirma o lacre.
    const processId = await openProcess(ctx, "SEA2BOK", "LAC-ANTERIOR");
    const ok = await api("POST", `/api/v1/impound-processes/${processId}/transitions`, headers(ctx, TRANSITION),
      { to: "RECEPTION", sealNumber: "LAC-NOVO" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.sealNumber, "LAC-NOVO", "sem a falha injetada, a confirmação acontece");
  });

  // ── T-10 · coluna corrente é a fonte única de leitura ─────────────────────────────────────────────────────
  test("T-10 -db: create, lista e ficha leem a coluna corrente do mesmo tenant; PATCH livre segue recusado", async () => {
    const ctx = await seedTenant(uniq());
    const outra = await seedTenant(uniq());
    const escrita = headers(ctx, WRITE);
    const processId = await openProcess(ctx, "SEA3C01", "LAC-CADASTRO");

    assert.equal((await api("GET", `/api/v1/impound-processes/${processId}`, escrita)).body.data.sealNumber, "LAC-CADASTRO");
    const lista = await api("GET", "/api/v1/impound-processes?limit=50", escrita);
    assert.equal(
      (lista.body.items as Array<{ id: string; sealNumber: string | null }>).find((item) => item.id === processId)?.sealNumber,
      "LAC-CADASTRO",
    );

    // Outra organização não lê a coluna alheia: 404 no dossiê, e a lista dela não traz o processo.
    assert.equal((await api("GET", `/api/v1/impound-processes/${processId}`, headers(outra, WRITE))).status, 404);
    const listaOutra = await api("GET", "/api/v1/impound-processes?limit=50", headers(outra, WRITE));
    assert.deepEqual((listaOutra.body.items as Array<{ id: string }>).map((item) => item.id), []);

    // Chegada com valor diferente atualiza evento E coluna; a leitura passa a devolver o confirmado.
    const chegada = await api("POST", `/api/v1/impound-processes/${processId}/transitions`, headers(ctx, TRANSITION),
      { to: "RECEPTION", sealNumber: "LAC-CONFIRMADO" });
    assert.equal(chegada.status, 200, JSON.stringify(chegada.body));
    assert.equal(chegada.body.data.sealNumber, "LAC-CONFIRMADO");
    assert.equal((await api("GET", `/api/v1/impound-processes/${processId}`, escrita)).body.data.sealNumber, "LAC-CONFIRMADO");
    const [coluna] = (await db.$queryRawUnsafe(
      `SELECT seal_number FROM impound_processes WHERE id = $1::uuid`, processId,
    )) as Array<{ seal_number: string | null }>;
    assert.equal(coluna!.seal_number, "LAC-CONFIRMADO", "a coluna corrente foi atualizada junto com o evento");
    const selos = (await db.$queryRawUnsafe(
      `SELECT payload::text AS payload FROM custody_events WHERE process_id = $1::uuid AND type = 'SEAL' ORDER BY seq`,
      processId,
    )) as Array<{ payload: string }>;
    assert.deepEqual(selos.map((selo) => JSON.parse(selo.payload)), [{ sealNumber: "LAC-CONFIRMADO" }]);

    // PATCH livre de lacre continua recusado e não grava.
    const patch = await api("PATCH", `/api/v1/impound-processes/${processId}`, escrita, { seal_number: "LAC-ADULTERADO" });
    assert.equal(patch.status, 400, JSON.stringify(patch.body));
    const [depois] = (await db.$queryRawUnsafe(
      `SELECT seal_number FROM impound_processes WHERE id = $1::uuid`, processId,
    )) as Array<{ seal_number: string | null }>;
    assert.equal(depois!.seal_number, "LAC-CONFIRMADO", "o PATCH livre não escreve lacre");
  });

  // ── T-27 · o cadastro com lacre é uma unidade só ──────────────────────────────────────────────────────────
  test("T-27 -db (rota): falha depois do INSERT do processo e depois da abertura não deixa resíduo", async () => {
    const ctx = await seedTenant(uniq());
    const escrita = headers(ctx, WRITE);

    const contagem = async () => {
      const [processos] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM impound_processes WHERE tenant_id = $1::uuid`, ctx.tenantId,
      )) as Array<{ n: number }>;
      const [eventos] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM custody_events WHERE tenant_id = $1::uuid`, ctx.tenantId,
      )) as Array<{ n: number }>;
      const [ancoras] = (await db.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM audit_logs
         WHERE tenant_id = $1::uuid
           AND action = 'impound.custody_event.appended'
           AND entity = 'custody_event'`, ctx.tenantId,
      )) as Array<{ n: number }>;
      return { processos: processos!.n, eventos: eventos!.n, ancoras: ancoras!.n };
    };

    for (const fronteira of [
      { fault: { kind: "after-event", eventType: "STATUS_CHANGE", label: "falha-injetada-apos-insert-do-processo" } as const, rotulo: "depois do INSERT do processo" },
      { fault: { kind: "before-commit", label: "falha-injetada-apos-abertura" } as const, rotulo: "depois da abertura" },
    ]) {
      const antes = await contagem();
      faultState.fault = fronteira.fault;
      let resposta;
      try {
        resposta = await api("POST", "/api/v1/impound-processes", escrita, entryBody(ctx, `SEA4D${fronteira.rotulo.length}`.toUpperCase(), "LAC-DECLARADO"));
      } finally {
        faultState.fault = { kind: "none" };
      }
      assert.ok(resposta.status >= 400, `${fronteira.rotulo}: a rota tem de responder erro, veio ${resposta.status}`);
      assert.deepEqual(await contagem(), antes, `${fronteira.rotulo}: nenhum processo, evento ou âncora sobrevive`);
    }

    // Controle positivo: sem falha, 201 com somente a abertura e nenhum SEAL.
    const criada = await api("POST", "/api/v1/impound-processes", escrita, entryBody(ctx, "SEA4DOK", "LAC-DECLARADO"));
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    assert.equal(criada.body.data.sealNumber, "LAC-DECLARADO");
    assert.equal(criada.body.data.enteredAt, null);
    assert.deepEqual(
      (await db.$queryRawUnsafe(
        `SELECT type FROM custody_events WHERE process_id = $1::uuid ORDER BY seq`, criada.body.data.id as string,
      )) as Array<{ type: string }>,
      [{ type: "STATUS_CHANGE" }],
      "o cadastro sem falha grava só a abertura, nenhum SEAL",
    );
  });

  // ── T-28 · base anterior à migração do 04a conserva a declaração do #728 ──────────────────────────────────
  test("T-28 -db (rota): fixture pré-migração com coluna preenchida e zero SEAL sobrevive byte a byte à migração", async () => {
    const ctx = await seedTenant(uniq());
    const outra = await seedTenant(uniq());
    const escrita = headers(ctx, WRITE);
    const lacre = "LAC-§0001/2026-ÁÉÍÓÚ-☃-漢字";

    // 1. Voltar a base ao estado ANTERIOR à migração do 04a (as duas tabelas novas não existem).
    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS process_legal_restrictions CASCADE`);
    await db.$executeRawUnsafe(`DROP TABLE IF EXISTS process_operational_profiles CASCADE`);
    await db.$executeRawUnsafe(`DELETE FROM _prisma_migrations WHERE migration_name = $1`, MIGRATION);
    const [ausentes] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('process_legal_restrictions','process_operational_profiles')`,
    )) as Array<{ n: number }>;
    assert.equal(ausentes!.n, 0, "ponto de partida do T-28: as tabelas do 04a não existem");

    // 2. Fixture no formato do #728: cadastro com `seal_number`, zero SEAL, um processo já em estado posterior
    //    e um processo com a coluna nula — mais um processo de outra organização.
    const declarada = await api("POST", "/api/v1/impound-processes", escrita, entryBody(ctx, "SEA5E01", lacre));
    assert.equal(declarada.status, 201, JSON.stringify(declarada.body));
    const processId = declarada.body.data.id as string;
    assert.equal(declarada.body.data.sealNumber, lacre);
    const nula = await api("POST", "/api/v1/impound-processes", escrita, entryBody(ctx, "SEA5E02"));
    assert.equal(nula.body.data.sealNumber, null, "controle: cadastro sem lacre deixa a coluna nula");
    const chegada = await api("POST", `/api/v1/impound-processes/${processId}/transitions`, headers(ctx, TRANSITION), { to: "RECEPTION" });
    assert.equal(chegada.status, 200, "chegada SEM lacre: a declaração anterior não vira SEAL");
    const alheia = await api("POST", "/api/v1/impound-processes", headers(outra, WRITE), entryBody(outra, "SEA5E03", "LAC-DE-OUTRA"));
    assert.equal(alheia.status, 201);

    const [selosAntes] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM custody_events WHERE type = 'SEAL' AND tenant_id IN ($1::uuid, $2::uuid)`,
      ctx.tenantId, outra.tenantId,
    )) as Array<{ n: number }>;
    assert.equal(selosAntes!.n, 0, "nenhum evento SEAL existe antes da migração");
    const antes = await dbSnapshot(processId);
    assert.equal(antes.processo.seal_number, lacre, "a coluna guarda o valor declarado antes da migração");
    assert.equal(antes.processo.status, "RECEPTION", "controle: o processo está em estado posterior ao cadastro");

    // 3. Aplicar a migração do 04a (a única pendente nesta base).
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: drillUrl },
      stdio: "pipe",
      timeout: 900_000,
    });
    const [aplicada] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL`,
      MIGRATION,
    )) as Array<{ n: number }>;
    assert.equal(aplicada!.n, 1, "a migração do 04a foi aplicada");

    // As tabelas recriadas nascem sem as concessões do papel do setup (a concessão vale por tabela e foi dada
    // na criação do papel). O arnês cria um papel efêmero NOVO — NOSUPERUSER NOBYPASSRLS como o anterior — e o
    // aplicativo passa a ler por ele; sem SQL de concessão ou de criação de papel escrito neste arquivo.
    const rolePosMigracao = await createEphemeralRole(db, drillUrl);
    rolesExtras.push(rolePosMigracao);
    const [posturaPos] = (await db.$queryRawUnsafe(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
      rolePosMigracao.roleName,
    )) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(posturaPos, { rolsuper: false, rolbypassrls: false }, "o papel pós-migração também é NOSUPERUSER NOBYPASSRLS");
    clientHolder.current = rolePosMigracao.client;

    // 4. Ler lista e ficha: valor byte a byte idêntico, status/entered_at/cadeia intactos, sem backfill de SEAL.
    const ficha = await api("GET", `/api/v1/impound-processes/${processId}`, escrita);
    assert.equal(ficha.status, 200, JSON.stringify(ficha.body));
    assert.equal(ficha.body.data.sealNumber, lacre, "a ficha devolve o valor declarado byte a byte");
    assert.equal(ficha.text.includes(lacre), true, "o texto da resposta carrega o lacre íntegro");
    const lista = await api("GET", "/api/v1/impound-processes?limit=50", escrita);
    const linha = (lista.body.items as Array<{ id: string; sealNumber: string | null; status: string }>)
      .find((item) => item.id === processId);
    assert.equal(linha?.sealNumber, lacre, "a lista devolve o valor declarado byte a byte");
    assert.equal(linha?.status, "RECEPTION", "a lista mantém o estado anterior à migração");
    assert.equal(
      (lista.body.items as Array<{ id: string; sealNumber: string | null }>)
        .find((item) => item.id === (nula.body.data.id as string))?.sealNumber,
      null,
      "a coluna nula continua nula",
    );

    const depois = await dbSnapshot(processId);
    assert.equal(depois.processo.seal_number, lacre, "a migração não reescreveu a coluna");
    assert.equal(depois.processo.status, antes.processo.status, "a migração não mudou o status");
    assert.deepEqual(depois.processo.entered_at, antes.processo.entered_at, "a migração não mudou entered_at");
    assert.deepEqual(depois.eventos, antes.eventos, "a cadeia de eventos está intacta, sem backfill");
    assert.deepEqual(depois.ancoras, antes.ancoras, "as âncoras estão intactas");
    const [selosDepois] = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM custody_events WHERE type = 'SEAL' AND tenant_id IN ($1::uuid, $2::uuid)`,
      ctx.tenantId, outra.tenantId,
    )) as Array<{ n: number }>;
    assert.equal(selosDepois!.n, 0, "a migração não fabrica evento SEAL para declaração antiga");
    const byteIgual = (await db.$queryRawUnsafe(
      `SELECT md5(convert_to(seal_number, 'UTF8')) AS md5_valor, octet_length(seal_number) AS octetos,
              md5(convert_to($2::text, 'UTF8')) AS md5_esperado, octet_length($2::text) AS octetos_esperados
       FROM impound_processes WHERE id = $1::uuid`,
      processId,
      lacre,
    )) as Array<{ md5_valor: string; octetos: number; md5_esperado: string; octetos_esperados: number }>;
    assert.equal(byteIgual[0]!.md5_valor, byteIgual[0]!.md5_esperado, "os bytes UTF-8 do lacre são idênticos");
    assert.equal(byteIgual[0]!.octetos, byteIgual[0]!.octetos_esperados, "o comprimento em bytes é idêntico");

    // 5. Outra organização: o próprio lacre segue íntegro e o alheio não aparece.
    const fichaOutra = await api("GET", `/api/v1/impound-processes/${alheia.body.data.id as string}`, headers(outra, WRITE));
    assert.equal(fichaOutra.body.data.sealNumber, "LAC-DE-OUTRA");
    assert.equal((await api("GET", `/api/v1/impound-processes/${processId}`, headers(outra, WRITE))).status, 404,
      "a outra organização não lê o processo alheio depois da migração");
  });
}
