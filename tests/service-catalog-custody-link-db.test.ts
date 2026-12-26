import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { Prisma, PrismaClient } from "@prisma/client";
import { Client as PgClient } from "pg";

import { acquireNamedLockExclusive } from "../src/database/financial-period-lock.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { createPrismaRemovalCatalogResolver } from "../src/modules/authority/authority-removal.repository.js";
import { PrismaServiceCatalogRepository, RlsPrismaServiceCatalogRepository } from "../src/modules/service-catalog/service-catalog-prisma.repository.js";
import { ServiceCatalogService } from "../src/modules/service-catalog/service-catalog.service.js";
import type { UpdateServiceCatalogInput } from "../src/modules/service-catalog/service-catalog.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectRejected,
  waitForOwnBlockedOrSettled,
  withApplicationName,
  type SettledOutcome,
} from "./helpers/pg-barrier.js";
import { exigenciasDoServico } from "./helpers/service-requirements.js";

// D-DONO-2312-CHAMADO-SERVICO-RECIBO — T-06 (-db): o campo "Abre custódia com o perfil" contra o
// PostgreSQL REAL, sob papel NOSUPERUSER NOBYPASSRLS. O memory (T-01..T-05) já cobre as regras; aqui
// prova-se o que só o banco dá:
//   · grava/limpa `custody_profile_id` pela FK composta → jurisdiction_profiles(tenant_id,id);
//   · 2º serviço ATIVO com ligação → 409 `custody_profile_already_linked` nomeando o existente;
//   · perfil de OUTRA organização → recusado como inexistente (404), mesmo com a FK presente;
//   · CORRIDA: duas conexões ligando ao MESMO tempo → 1 grava / 1 recusa, graças à trava nomeada
//     `service_catalog:custody_link:<tenant>` (pg_advisory_xact_lock no lar único). A barreira é
//     DETERMINÍSTICA: o vencedor segura a trava numa transação crua com as MESMAS peças do produto
//     (setTenantRlsContext + acquireNamedLockExclusive + INSERT), o perdedor é o REPOSITÓRIO REAL
//     observado bloqueado no `pg_advisory_xact_lock`, e só então o vencedor commita.
//
// M-03 (mutação literal): remover `acquireNamedLockExclusive` do create do prisma → o perdedor não
// bloqueia mais e este teste fica VERMELHO (o "só uma vence" deixa de valer).

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const applicationName = buildApplicationName("servcustody-link");
const FRAGMENT = "pg_advisory_xact_lock";

function custodyLinkKey(tenantId: string): string {
  return `service_catalog:custody_link:${tenantId}`;
}

if (!connectionString) {
  test("T-06 · -db exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  const connection = withApplicationName(connectionString, applicationName);
  process.env.DATABASE_URL = connection;

  let admin: PrismaClient; // conexão na BASE: CREATE/DROP DATABASE
  let db: PrismaClient; // conexão no banco ALVO (superusuário do cluster descartável): semeadura
  let role: EphemeralRole;
  let databaseName: string;
  let targetUrl: string;

  after(async () => {
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin?.$disconnect();
  });

  test("T-06-db/setup: base própria + migrate deploy + papel efêmero sem bypass", async () => {
    admin = createPrismaClient(connection!);
    const base = decodeURIComponent(new URL(connection!).pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_sccl_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const url = new URL(connection!);
    url.pathname = `/${databaseName}`;
    targetUrl = url.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe" });
    db = createPrismaClient(targetUrl);
    role = await createEphemeralRole(db, targetUrl);
    const attrs = (await db.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(attrs[0], { rolsuper: false, rolbypassrls: false }, "o código roda em papel sem superusuário e sem bypass de RLS");
    await assertApplicationNamePropagated(role.client as never, applicationName);
  });

  async function seedTenant(tag: string): Promise<string> {
    const slug = `sccl-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = (await db.$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function seedProfile(tenantId: string, name: string, active = true): Promise<string> {
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, active) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', $3) RETURNING id`,
      tenantId,
      name,
      active,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function custodyProfileIdInDb(serviceId: string): Promise<string | null> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT custody_profile_id FROM service_catalog WHERE id = $1::uuid`,
      serviceId,
    )) as Array<{ custody_profile_id: string | null }>;
    return rows[0]?.custody_profile_id ?? null;
  }

  async function countActiveCustodyLinks(tenantId: string): Promise<number> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM service_catalog WHERE tenant_id = $1::uuid AND is_active = true AND custody_profile_id IS NOT NULL`,
      tenantId,
    )) as Array<{ n: number }>;
    return rows[0]!.n;
  }

  function custRepository() {
    return new RlsPrismaServiceCatalogRepository(role.client as never);
  }

  async function fulfilled(outcome: Promise<SettledOutcome<unknown>>, label: string): Promise<void> {
    const settled = await outcome;
    assert.equal(
      settled.status,
      "fulfilled",
      `${label}: ${settled.status === "rejected" ? String((settled.reason as { message?: unknown })?.message ?? settled.reason) : "não liquidou limpo"}`,
    );
  }

  // O VENCEDOR da corrida: transação crua com as MESMAS peças do create do produto (contexto de RLS +
  // a trava nomeada) segurada antes do commit, e só então o INSERT do serviço ATIVO ligado.
  function holdCustodyLink(tenantId: string, profileId: string, name: string) {
    let signalReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      signalReady = resolve;
    });
    let releaseWinner!: () => void;
    const mayCommit = new Promise<void>((resolve) => {
      releaseWinner = resolve;
    });
    const outcome = captureSettled(
      role.client.$transaction(
        async (tx: Prisma.TransactionClient) => {
          await setTenantRlsContext(tx, tenantId);
          await acquireNamedLockExclusive(tx, custodyLinkKey(tenantId));
          signalReady();
          await mayCommit;
          await tx.serviceCatalog.create({
            data: {
              tenant_id: tenantId,
              name,
              status: "active",
              is_active: true,
              custody_profile_id: profileId,
            },
          });
        },
        { timeout: 30_000, maxWait: 10_000 },
      ),
    );
    return { ready, release: releaseWinner, outcome };
  }

  test("T-06-db: grava a ligação, recusa o 2º ATIVO (409 nomeando) e o perfil de OUTRA organização (404)", async () => {
    const tenantId = await seedTenant("a");
    const profileId = await seedProfile(tenantId, "Convênio municipal");
    const repo = custRepository();

    // 1) grava e expõe a ligação.
    const first = await repo.create({ tenantId, name: "Guincho leve", requiresDestination: false, status: "active", custodyProfileId: profileId });
    assert.equal(first.custodyProfileId, profileId);
    assert.equal(first.custodyProfileName, "Convênio municipal");
    assert.equal(await countActiveCustodyLinks(tenantId), 1);

    // 2) o 2º ATIVO é recusado nomeando quem já abre custódia.
    const dup = await captureSettled(
      repo.create({ tenantId, name: "Guincho pesado", requiresDestination: false, status: "active", custodyProfileId: profileId }),
    );
    const dupErr = expectRejected(await dup, "2º ativo com a mesma ligação") as { statusCode?: number; reason?: string; details?: { existingServiceName?: string } };
    assert.equal(dupErr.statusCode, 409);
    assert.equal(dupErr.reason, "custody_profile_already_linked");
    assert.equal(dupErr.details?.existingServiceName, "Guincho leve");
    assert.equal(await countActiveCustodyLinks(tenantId), 1);

    // 3) perfil de OUTRA organização é recusado como inexistente (a FK composta não o alcança; 404).
    const otherTenant = await seedTenant("b");
    const foreignProfile = await seedProfile(otherTenant, "Perfil de outra organização");
    const foreign = await captureSettled(
      repo.create({ tenantId, name: "Guincho indevido", requiresDestination: false, status: "active", custodyProfileId: foreignProfile }),
    );
    const foreignErr = expectRejected(await foreign, "perfil de outra organização") as { statusCode?: number; reason?: string };
    assert.equal(foreignErr.statusCode, 404);
    assert.equal(foreignErr.reason, "not_found");
    assert.equal(await countActiveCustodyLinks(tenantId), 1);

    // 4) perfil DESATIVADO é recusado.
    const inactiveProfile = await seedProfile(tenantId, "Perfil desativado", false);
    const inactive = await captureSettled(
      repo.create({ tenantId, name: "Guincho inativo-perfil", requiresDestination: false, status: "active", custodyProfileId: inactiveProfile }),
    );
    const inactiveErr = expectRejected(await inactive, "perfil desativado") as { statusCode?: number; reason?: string };
    assert.equal(inactiveErr.statusCode, 422);
    assert.equal(inactiveErr.reason, "custody_profile_inactive");
    assert.equal(await countActiveCustodyLinks(tenantId), 1);
  });

  test("T-06-db: FK composta aceita perfil próprio e recusa perfil de outra organização", async () => {
    const tenantId = await seedTenant("fk-a");
    const otherTenantId = await seedTenant("fk-b");
    const ownProfile = await seedProfile(tenantId, "Perfil próprio");
    const foreignProfile = await seedProfile(otherTenantId, "Perfil alheio");
    // A conexão administrativa isola a FK das validações da aplicação e das políticas RLS.
    const pg = new PgClient({ connectionString: targetUrl });
    await pg.connect();
    try {
      const insert = `INSERT INTO service_catalog (tenant_id, name, is_active, custody_profile_id)
        VALUES ($1::uuid, $2, false, $3::uuid) RETURNING custody_profile_id`;
      const accepted = await pg.query(insert, [tenantId, "FK próprio", ownProfile]);
      assert.equal(accepted.rows[0]?.custody_profile_id, ownProfile);
      await assert.rejects(pg.query(insert, [tenantId, "FK alheio", foreignProfile]), (error: unknown) => {
        const pgError = error as { code?: string; constraint?: string };
        assert.equal(pgError.code, "23503");
        assert.equal(pgError.constraint, "service_catalog_tenant_id_custody_profile_id_fkey");
        return true;
      });
      const rows = await pg.query(`SELECT name FROM service_catalog WHERE tenant_id = $1::uuid ORDER BY name`, [tenantId]);
      assert.deepEqual(rows.rows.map((row) => row.name), ["FK próprio"]);
    } finally {
      await pg.end();
    }
  });

  test("T-06-db: corrida — duas conexões ligando ao MESMO tempo, só uma vence", async () => {
    const tenantId = await seedTenant("corrida");
    const profileId = await seedProfile(tenantId, "Convênio municipal");
    const repo = custRepository();

    // Vencedor segura a trava nomeada e só então grava o 1º serviço ativo.
    const winner = holdCustodyLink(tenantId, profileId, "Guincho leve");
    await winner.ready;

    // Perdedor: o REPOSITÓRIO REAL, que tenta ligar ao mesmo tempo.
    let loserSettled = false;
    const loser = captureSettled(
      repo.create({ tenantId, name: "Guincho pesado", requiresDestination: false, status: "active", custodyProfileId: profileId }),
    ).then((outcome) => {
      loserSettled = true;
      return outcome;
    });

    try {
      const observed = await waitForOwnBlockedOrSettled(role.client as never, {
        applicationName,
        queryFragment: FRAGMENT,
        loser,
        label: "2ª ligação concorrente bloqueada no pg_advisory_xact_lock da custódia",
      });
      assert.match(observed, /^bloqueado:/, `a 2ª ligação deve esperar a trava: ${observed}`);
      assert.equal(loserSettled, false, "a 2ª ligação TEM de estar bloqueada na trava nomeada — nunca commitada");
    } finally {
      winner.release();
      await winner.outcome;
      await loser;
    }
    await fulfilled(winner.outcome, "1ª ligação vencedora");
    const err = expectRejected(await loser, "2ª ligação perdedora") as { statusCode?: number; reason?: string; details?: { existingServiceName?: string } };
    assert.equal(err.statusCode, 409);
    assert.equal(err.reason, "custody_profile_already_linked");
    assert.equal(err.details?.existingServiceName, "Guincho leve");

    // Invariante do produto: UM único serviço ativo com a ligação.
    assert.equal(await countActiveCustodyLinks(tenantId), 1);
  });

  // T-07 (-db): o PATCH null (nos DOIS formatos de nome) LIMPA a coluna e, depois de desligar, o portal
  // volta a recusar à vista (resolver de catálogo fail-closed → null). Vermelho no head da VOLTA (a coluna
  // ficava intacta com {custodyProfileId:null} E {custody_profile_id:null}); verde com DEF-CLEAR-PRISMA+LUNA-1.
  test("T-07-db: PATCH null (camelCase e snake_case) limpa a coluna e o portal volta a recusar", async () => {
    const tenantId = await seedTenant("clear");
    const profileId = await seedProfile(tenantId, "Convênio municipal");
    const service = new ServiceCatalogService(custRepository());
    const actor = {
      tenantId,
      userId: randomUUID(),
      roles: ["manager"],
      permissions: ["service_catalog:create", "service_catalog:update", "service_catalog:read"],
    } as never;

    // LIGA: a criação com o perfil grava a coluna e o portal resolve UM catálogo de custódia.
    const linked = await service.create(actor, exigenciasDoServico({ name: "Guincho claro", custodyProfileId: profileId }));
    assert.equal(linked.custodyProfileId, profileId);
    assert.equal(await custodyProfileIdInDb(linked.id), profileId);
    assert.equal(await countActiveCustodyLinks(tenantId), 1);
    assert.equal(
      await createPrismaRemovalCatalogResolver(role.client as never)(tenantId),
      linked.id,
      "com a ligação, o portal resolve exatamente um catálogo de custódia",
    );

    // DESLIGA no formato camelCase: a coluna volta a NULL.
    const clearedCamel = await service.update(actor, linked.id, { custodyProfileId: null });
    assert.equal(clearedCamel.custodyProfileId, undefined);
    assert.equal(await custodyProfileIdInDb(linked.id), null);
    assert.equal(await countActiveCustodyLinks(tenantId), 0);

    // RE-LIGA e DESLIGA no formato snake_case: a coluna volta a NULL de novo.
    await service.update(actor, linked.id, { custodyProfileId: profileId });
    assert.equal(await custodyProfileIdInDb(linked.id), profileId);
    const clearedSnake = await service.update(actor, linked.id, { custody_profile_id: null });
    assert.equal(clearedSnake.custodyProfileId, undefined);
    assert.equal(await custodyProfileIdInDb(linked.id), null);
    assert.equal(await countActiveCustodyLinks(tenantId), 0);

    // Depois de desligar, o pedido do órgão volta a ser recusado: sem catálogo resolvido (fail-closed).
    assert.equal(
      await createPrismaRemovalCatalogResolver(role.client as never)(tenantId),
      null,
      "sem ligação, o resolver devolve null — o portal recusa à vista",
    );
  });

  // Suspende somente a entrega do SELECT; as duas operações usam transações reais.
  function delayedReadUpdate(input: UpdateServiceCatalogInput) {
    let announce!: () => void;
    let proceed!: () => void;
    const read = new Promise<void>((resolve) => { announce = resolve; });
    const resume = new Promise<void>((resolve) => { proceed = resolve; });
    const outcome = captureSettled(withTenantRls(role.client as never, input.tenantId, async (tx) => {
      const model = new Proxy(tx.serviceCatalog, { get(target, prop) {
        if (prop === "findFirst") return async (args: Prisma.ServiceCatalogFindFirstArgs) => {
          const value = await target.findFirst(args);
          announce();
          await resume;
          return value;
        };
        return Reflect.get(target, prop, target);
      }});
      const proxy = new Proxy(tx, { get(target, prop) {
        return prop === "serviceCatalog" ? model : Reflect.get(target, prop, target);
      }});
      return new PrismaServiceCatalogRepository(proxy).update(input);
    }));
    return { read, proceed, outcome };
  }

  test("SONDA-1-db: edição atrasada não ressuscita vínculo limpo", async () => {
    const tenantId = await seedTenant("stale");
    const profileId = await seedProfile(tenantId, "Perfil");
    const repo = custRepository();
    const row = await repo.create({ tenantId, name: "Antigo", requiresDestination: false, status: "active", custodyProfileId: profileId });
    const delayed = delayedReadUpdate({ tenantId, serviceId: row.id, name: "Renomeado" });
    await delayed.read;
    const clear = captureSettled(repo.update({ tenantId, serviceId: row.id, custodyProfileId: null }));
    try {
      // Com a trava corrigida o segundo espera; no código antigo ele conclui antes.
      await waitForOwnBlockedOrSettled(role.client as never, { applicationName, loser: clear, label: "limpeza concorrente" });
    } finally { delayed.proceed(); }
    await fulfilled(delayed.outcome, "edição omitindo vínculo");
    await fulfilled(clear, "limpeza do vínculo");
    assert.equal(await custodyProfileIdInDb(row.id), null, "edição omitindo vínculo não desfaz limpeza");
  });

  test("SONDA-2-db: edição atrasada não cria dois vínculos ativos", async () => {
    const tenantId = await seedTenant("dual");
    const profileId = await seedProfile(tenantId, "Perfil");
    const repo = custRepository();
    const a = await repo.create({ tenantId, name: "Serviço A", requiresDestination: false, status: "active", isActive: false });
    const delayed = delayedReadUpdate({ tenantId, serviceId: a.id, custodyProfileId: profileId });
    await delayed.read;
    const concurrent = captureSettled((async () => {
      await repo.update({ tenantId, serviceId: a.id, isActive: true });
      return repo.create({ tenantId, name: "Serviço B", requiresDestination: false, status: "active", custodyProfileId: profileId });
    })());
    try {
      await waitForOwnBlockedOrSettled(role.client as never, { applicationName, loser: concurrent, label: "ativação concorrente" });
    } finally { delayed.proceed(); }
    const first = await delayed.outcome;
    const second = await concurrent;
    const count = await countActiveCustodyLinks(tenantId);
    assert.equal(count, 1, `deve haver exatamente um serviço ativo ligado; resultados: ${JSON.stringify([first, second])}`);
    const rejected = [first, second].find((outcome) => outcome.status === "rejected");
    assert.ok(rejected && rejected.status === "rejected", "a segunda ligação deve ser recusada");
    assert.equal((rejected.reason as { reason?: string }).reason, "custody_profile_already_linked");
  });

  test("SONDA-3-db: perfil desativado não prende edição, desativação ou limpeza", async () => {
    const tenantId = await seedTenant("inactive");
    const profileId = await seedProfile(tenantId, "Perfil");
    const repo = custRepository();
    const row = await repo.create({ tenantId, name: "Ativo", requiresDestination: false, status: "active", custodyProfileId: profileId });
    await db.$executeRawUnsafe("UPDATE jurisdiction_profiles SET active=false, name='Perfil atualizado' WHERE id=$1::uuid", profileId);
    assert.equal((await repo.findById(tenantId, row.id))?.custodyProfileName, "Perfil atualizado");
    assert.equal((await repo.list({ tenantId, limit: 20, offset: 0 })).items[0]?.custodyProfileName, "Perfil atualizado");
    const change = await captureSettled(repo.update({ tenantId, serviceId: row.id, description: "Alterada" }));
    const sameLink = await captureSettled(repo.update({ tenantId, serviceId: row.id, custodyProfileId: profileId }));
    const deactivate = await captureSettled(repo.update({ tenantId, serviceId: row.id, isActive: false }));
    await fulfilled(Promise.resolve(sameLink), "manter vínculo existente explícito");
    await fulfilled(Promise.resolve(change), "editar descrição");
    await fulfilled(Promise.resolve(deactivate), "desativar serviço");
    assert.equal(await custodyProfileIdInDb(row.id), profileId);
    assert.equal((await repo.update({ tenantId, serviceId: row.id, isActive: true }))?.isActive, true);
    await repo.update({ tenantId, serviceId: row.id, custodyProfileId: null });
    assert.equal(await custodyProfileIdInDb(row.id), null);
    const error = expectRejected(await captureSettled(repo.update({ tenantId, serviceId: row.id, custodyProfileId: profileId })), "ligação nova com perfil inativo") as { reason?: string };
    assert.equal(error.reason, "custody_profile_inactive");
  });

  test("SONDA-4-db: campo omitido não é regravado no UPDATE", async () => {
    const tenantId = await seedTenant("no-rewrite");
    const profileId = await seedProfile(tenantId, "Perfil");
    const repo = custRepository();
    const row = await repo.create({ tenantId, name: "Antigo", requiresDestination: false, status: "active", custodyProfileId: profileId });
    // UPDATE OF dispara pela coluna presente no comando, mesmo quando o valor é igual.
    await db.$executeRawUnsafe(`CREATE FUNCTION custody_rewrite_probe() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'custody_field_rewritten'; END; $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER custody_rewrite_probe BEFORE UPDATE OF custody_profile_id ON service_catalog FOR EACH ROW EXECUTE FUNCTION custody_rewrite_probe()`);
    const edited = await repo.update({ tenantId, serviceId: row.id, name: "Novo" });
    assert.equal(edited?.name, "Novo");
    assert.equal(await custodyProfileIdInDb(row.id), profileId);
  });

}
