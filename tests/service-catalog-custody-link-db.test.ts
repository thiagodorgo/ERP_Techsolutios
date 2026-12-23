import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import type { Prisma } from "@prisma/client";

import { acquireNamedLockExclusive } from "../src/database/financial-period-lock.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { createPrismaRemovalCatalogResolver } from "../src/modules/authority/authority-removal.repository.js";
import { RlsPrismaServiceCatalogRepository } from "../src/modules/service-catalog/service-catalog-prisma.repository.js";
import { ServiceCatalogService } from "../src/modules/service-catalog/service-catalog.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectRejected,
  waitForOwnBlockedStatement,
  withApplicationName,
  type SettledOutcome,
} from "./helpers/pg-barrier.js";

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

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let admin: any; // conexão na BASE: CREATE/DROP DATABASE
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let db: any; // conexão no banco ALVO (superusuário do cluster descartável): semeadura
  let role: EphemeralRole;
  let databaseName: string;
  let targetUrl: string;

  after(async () => {
    await role?.drop();
    await db?.$disconnect();
    if (admin && databaseName) await (admin as never).$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await (admin as never)?.$disconnect();
  });

  test("T-06-db/setup: base própria + migrate deploy + papel efêmero sem bypass", async () => {
    const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
    admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: connection! }) }) as never;
    const base = decodeURIComponent(new URL(connection!).pathname.replace(/^\//, "")) || "postgres";
    databaseName = `${base}_sccl_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
    await (admin as never).$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const url = new URL(connection!);
    url.pathname = `/${databaseName}`;
    targetUrl = url.toString();
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: targetUrl }, stdio: "pipe" });
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: targetUrl }) }) as never;
    role = await createEphemeralRole(db as never, targetUrl);
    const attrs = (await (db as never).$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
    assert.deepEqual(attrs[0], { rolsuper: false, rolbypassrls: false }, "o código roda em papel sem superusuário e sem bypass de RLS");
    await assertApplicationNamePropagated(role.client as never, applicationName);
  });

  async function seedTenant(tag: string): Promise<string> {
    const slug = `sccl-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = (await (db as never).$queryRawUnsafe(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug)) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function seedProfile(tenantId: string, name: string, active = true): Promise<string> {
    const rows = (await (db as never).$queryRawUnsafe(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, active) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', $3) RETURNING id`,
      tenantId,
      name,
      active,
    )) as Array<{ id: string }>;
    return rows[0]!.id;
  }

  async function custodyProfileIdInDb(serviceId: string): Promise<string | null> {
    const rows = (await (db as never).$queryRawUnsafe(
      `SELECT custody_profile_id FROM service_catalog WHERE id = $1::uuid`,
      serviceId,
    )) as Array<{ custody_profile_id: string | null }>;
    return rows[0]?.custody_profile_id ?? null;
  }

  async function countActiveCustodyLinks(tenantId: string): Promise<number> {
    const rows = (await (db as never).$queryRawUnsafe(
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
      (role.client as never).$transaction(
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

    await waitForOwnBlockedStatement(role.client as never, {
      applicationName,
      fragment: FRAGMENT,
      label: "2ª ligação concorrente bloqueada no pg_advisory_xact_lock da custódia",
    });
    assert.equal(loserSettled, false, "a 2ª ligação TEM de estar bloqueada na trava nomeada — nunca commitada");

    winner.release();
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
    const linked = await service.create(actor, { name: "Guincho claro", custodyProfileId: profileId });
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
}
