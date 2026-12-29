import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../src/database/rls.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaFiscalRepository, RlsPrismaFiscalRepository } from "../src/modules/fiscal/fiscal-prisma.repository.js";
import { FiscalService, PrismaFiscalYardAuthorizer, type FiscalGroupAuthorizer } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import { parseTaxRule } from "../src/modules/fiscal/fiscal.validators.js";
import { PrismaGroupManagerMarksReader } from "../src/modules/group-panel/group-panel.prisma.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-FISCAL-GRUPO-FUSO — o vínculo de grupo vale por dia de negócio de São Paulo, `[valid_from, valid_to)`.
// Datas FIXAS no passado e relógio INJETADO: nenhum caso lê o relógio real. O dia da virada é 23/11/2026;
// em São Paulo ele começa às 03:00:00.000Z. Das 00:00Z às 02:59Z o dia UTC já é 23, e em São Paulo ainda é 22.
const DIA = "2026-11-23";
const BORDAS = [
  { rotulo: "20:59 de 22/11 em São Paulo", instante: "2026-11-22T23:59:00.000Z", jaVirou: false },
  { rotulo: "21:00 de 22/11 em São Paulo", instante: "2026-11-23T00:00:00.000Z", jaVirou: false },
  { rotulo: "23:59 de 22/11 em São Paulo", instante: "2026-11-23T02:59:59.999Z", jaVirou: false },
  { rotulo: "00:00 de 23/11 em São Paulo", instante: "2026-11-23T03:00:00.000Z", jaVirou: true },
  { rotulo: "00:01 de 23/11 em São Paulo", instante: "2026-11-23T03:01:00.000Z", jaVirou: true },
] as const;
const SENTIDOS = [
  { nome: "ENTRADA", membro: (jaVirou: boolean) => jaVirou },
  { nome: "SAÍDA", membro: (jaVirou: boolean) => !jaVirou },
] as const;

const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;
function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(({ prisma }) => prisma as PrismaClient));
}

if (!connectionString) {
  test("B-FISCAL-GRUPO-FUSO: integração exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  for (const sentido of SENTIDOS) {
    test(`FUSO-1 ${sentido.nome}: a herança da configuração do grupo vira à meia-noite de São Paulo`, async () => {
      await comPapel(async (admin, role) => {
        const c = await cenario(admin, role, { comFonte: true });
        const alvo = sentido.nome === "ENTRADA" ? c.entra : c.sai;
        for (const borda of BORDAS) {
          const listed = await servico(role, borda.instante).list(alvo.actor);
          const herdadas = listed.issuerSettings.filter((setting) => setting.scopeType === "GROUP").length;
          assert.equal(herdadas, sentido.membro(borda.jaVirou) ? 1 : 0, borda.rotulo);
        }
      });
    });

    test(`FUSO-2 ${sentido.nome}: a regra de GRUPO pelo serviço vira à meia-noite de São Paulo`, async () => {
      await comPapel(async (admin, role) => {
        const c = await cenario(admin, role, { comFonte: true });
        const alvo = sentido.nome === "ENTRADA" ? c.entra : c.sai;
        for (const borda of BORDAS) {
          const feito = await tentar(() => servico(role, borda.instante).createTaxRule(alvo.actor, regraDeGrupo(c.group)));
          assert.equal(feito, sentido.membro(borda.jaVirou) ? "ok" : "not_found", borda.rotulo);
        }
      });
    });

    test(`FUSO-3 ${sentido.nome}: o emissor de GRUPO pelo serviço vira à meia-noite de São Paulo`, async () => {
      await comPapel(async (admin, role) => {
        const c = await cenario(admin, role, { comFonte: true });
        const alvo = sentido.nome === "ENTRADA" ? c.entra : c.sai;
        for (const borda of BORDAS) {
          const feito = await tentar(() => servico(role, borda.instante).createIssuerSetting(alvo.actor, emissorDeGrupo(c.group)));
          assert.equal(feito, sentido.membro(borda.jaVirou) ? "ok" : "not_found", borda.rotulo);
        }
      });
    });

    test(`FUSO-4 ${sentido.nome}: a conferência do vínculo na gravação (repositório sob RLS) vira à meia-noite de São Paulo`, async () => {
      await comPapel(async (admin, role) => {
        const c = await cenario(admin, role, { comFonte: true });
        const alvo = sentido.nome === "ENTRADA" ? c.entra : c.sai;
        for (const borda of BORDAS) {
          const feito = await tentar(() => withTenantRls(role.client, alvo.tenant, (tx) =>
            new PrismaFiscalRepository(tx, relogio(borda.instante)).createTaxRule({ tenantId: alvo.tenant, createdBy: alvo.actor.userId, ...parseTaxRule(regraDeGrupo(c.group)) })));
          assert.equal(feito, sentido.membro(borda.jaVirou) ? "ok" : "not_found", borda.rotulo);
        }
      });
    });

    test(`FUSO-5 ${sentido.nome}: o acesso do gestor do grupo a pátio fora do alcance vira à meia-noite de São Paulo`, async () => {
      await comPapel(async (admin, role) => {
        const c = await cenario(admin, role, { comFonte: true });
        const alvo = sentido.nome === "ENTRADA" ? c.entra : c.sai;
        for (const borda of BORDAS) {
          const feito = await tentar(() => servico(role, borda.instante).createTaxRule(alvo.actor, regraDePatio(alvo.patioForaDoAlcance)));
          assert.equal(feito, sentido.membro(borda.jaVirou) ? "ok" : "yard_scope_forbidden", borda.rotulo);
        }
      });
    });
  }

  test("FUSO-6: na véspera, quem ainda não entrou não vira a fonte fiscal do grupo nem grava na fonte", async () => {
    await comPapel(async (admin, role) => {
      const c = await cenario(admin, role, { comFonte: false });
      for (const borda of BORDAS.filter((item) => !item.jaVirou)) {
        const feito = await tentar(() => servico(role, borda.instante).createTaxRule(c.entra.actor, regraDeGrupo(c.group)));
        assert.equal(feito, "not_found", borda.rotulo);
      }
      const fontes = await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM economic_group_fiscal_sources WHERE group_id = $1::uuid", c.group);
      assert.equal(Number(fontes[0]!.n), 0, "nenhuma fonte gravada antes da meia-noite de São Paulo");
      const regras = await admin.$queryRawUnsafe<Array<{ n: bigint }>>("SELECT count(*) AS n FROM fiscal_tax_rules WHERE economic_group_id = $1::uuid", c.group);
      assert.equal(Number(regras[0]!.n), 0, "nenhuma regra de grupo gravada antes da meia-noite de São Paulo");
    });
  });

  test("FUSO-7: a organização FONTE que sai grava configuração de grupo até 23:59 e é recusada a partir de 00:00 de São Paulo", async () => {
    await comPapel(async (admin, role) => {
      const c = await cenario(admin, role, { comFonte: false });
      for (const borda of BORDAS) {
        const regra = await tentar(() => servico(role, borda.instante).createTaxRule(c.sai.actor, regraDeGrupo(c.group)));
        assert.equal(regra, borda.jaVirou ? "not_found" : "ok", `regra, ${borda.rotulo}`);
        const emissor = await tentar(() => servico(role, borda.instante).createIssuerSetting(c.sai.actor, emissorDeGrupo(c.group)));
        assert.equal(emissor, borda.jaVirou ? "not_found" : "ok", `emissor, ${borda.rotulo}`);
      }
      const fontes = await admin.$queryRawUnsafe<Array<{ fonte: string }>>("SELECT source_tenant_id::text AS fonte FROM economic_group_fiscal_sources WHERE group_id = $1::uuid", c.group);
      assert.deepEqual(fontes, [{ fonte: c.sai.tenant }], "a fonte é a organização que gravou primeiro, dentro da vigência");
    });
  });

  test("T-04: gestor de G alcança todos os pátios de organização membro de G e não alcança organização só de G2", async () => {
    await comPapel(async (admin, role) => {
      const suffix = randomUUID().slice(0, 8);
      const groupG = randomUUID();
      const groupG2 = randomUUID();
      const managerTenant = randomUUID();
      const tenantG = randomUUID();
      const tenantG2 = randomUUID();
      const managerIdentity = randomUUID();
      await admin.$executeRawUnsafe(
        "INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2),($3::uuid,$4)",
        groupG, `Grupo G ${suffix}`, groupG2, `Grupo G2 ${suffix}`,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6),($7::uuid,$8,$9)",
        managerTenant, "Organização gestora G", `group-manager-${suffix}`,
        tenantG, "Organização membro G", `group-g-${suffix}`,
        tenantG2, "Organização membro G2", `group-g2-${suffix}`,
      );
      await admin.$executeRawUnsafe(
        "INSERT INTO economic_group_members (tenant_id,group_id,valid_from) VALUES ($1::uuid,$2::uuid,'2026-01-01'),($3::uuid,$2::uuid,'2026-01-01'),($4::uuid,$5::uuid,'2026-01-01')",
        managerTenant, groupG, tenantG, tenantG2, groupG2,
      );
      await admin.authIdentity.create({ data: { id: managerIdentity } });
      await admin.economicGroupManager.create({
        data: { tenant_id: managerTenant, group_id: groupG, identity_id: managerIdentity },
      });

      const createActor = async (tenantId: string, label: string) => {
        const userId = randomUUID();
        const email = `group-${label}-${suffix}@example.test`;
        await admin.user.create({ data: { id: userId, tenant_id: tenantId, name: `Gestor ${label}`, email } });
        await admin.authIdentityLink.create({
          data: { identity_id: managerIdentity, tenant_id: tenantId, user_id: userId, attached_via: "backfill" },
        });
        const actor: FiscalActor = {
          tenantId,
          userId,
          email,
          authType: "jwt",
          roles: ["manager"],
          permissions: ["fiscal_config:manage"],
        };
        return actor;
      };
      const actorG = await createActor(tenantG, "g");
      const actorG2 = await createActor(tenantG2, "g2");
      const yardG1 = randomUUID();
      const yardG2 = randomUUID();
      const yardOnlyG2 = randomUUID();
      const branchG = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantG);
      const branchG2 = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantG2);
      await admin.$executeRawUnsafe(
        "INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$12::uuid,$3,$4),($5::uuid,$2::uuid,$12::uuid,$6,$7),($8::uuid,$9::uuid,$13::uuid,$10,$11)",
        yardG1, tenantG, "Pátio G1", "Rua G1", yardG2, "Pátio G2", "Rua G2",
        yardOnlyG2, tenantG2, "Pátio apenas G2", "Rua G2 exclusiva", branchG, branchG2,
      );
      const clock = relogio("2026-12-18T12:00:00.000Z");
      const authorizer = new PrismaFiscalYardAuthorizer(
        role.client,
        new RlsUserAccessScopeRepository(role.client),
        new PrismaGroupManagerMarksReader(role.client),
        clock,
      );

      assert.equal(await tentar(() => authorizer.assertAccess(actorG, yardG1)), "ok");
      assert.equal(await tentar(() => authorizer.assertAccess(actorG, yardG2)), "ok");
      assert.equal(await tentar(() => authorizer.assertAccess(actorG2, yardOnlyG2)), "yard_scope_forbidden");
    });
  });
}

function relogio(instante: string): () => Date {
  return () => new Date(instante);
}

const liberaGrupo: FiscalGroupAuthorizer = { async assertManager() {} };

function servico(role: EphemeralRole, instante: string): FiscalService {
  const clock = relogio(instante);
  const authorizer = new PrismaFiscalYardAuthorizer(role.client, new RlsUserAccessScopeRepository(role.client), new PrismaGroupManagerMarksReader(role.client), clock);
  return new FiscalService(new RlsPrismaFiscalRepository(role.client, clock), liberaGrupo, authorizer);
}

async function comPapel(run: (admin: PrismaClient, role: EphemeralRole) => Promise<void>): Promise<void> {
  const admin = await getPrisma();
  const role = await createEphemeralRole(admin, connectionString!);
  try {
    const attrs = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
    assert.deepEqual(attrs, [{ rolsuper: false, rolbypassrls: false }], "o papel do teste não pode furar o RLS");
    await run(admin, role);
  } finally {
    await role.drop();
  }
}

async function tentar(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    if (typeof error === "object" && error !== null && "reason" in error) return String((error as { reason?: unknown }).reason);
    throw error;
  }
}

async function cenario(db: PrismaClient, role: EphemeralRole, options: { readonly comFonte: boolean }) {
  const sufixo = randomUUID().slice(0, 8);
  const group = randomUUID();
  const fonte = randomUUID();
  const usuarioFonte = randomUUID();
  await db.$executeRawUnsafe("INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2)", group, `Grupo fuso sintético ${sufixo}`);
  await db.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3)", fonte, "Organização fuso sintética fonte", `fuso-f-${sufixo}`);
  await db.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4)", usuarioFonte, fonte, "Gestor fuso sintético fonte", `fuso-f-${sufixo}@example.test`);
  await db.$executeRawUnsafe("INSERT INTO economic_group_members (tenant_id,group_id,valid_from) VALUES ($1::uuid,$2::uuid,'2026-01-01')", fonte, group);

  async function organizacao(letra: string, validFrom: string, validTo: string | null) {
    const tenant = randomUUID();
    const user = randomUUID();
    const patioNoAlcance = randomUUID();
    const patioForaDoAlcance = randomUUID();
    const identity = randomUUID();
    const email = `fuso-${letra}-${sufixo}@example.test`;
    await db.$executeRawUnsafe("INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3)", tenant, `Organização fuso sintética ${letra}`, `fuso-${letra}-${sufixo}`);
    await db.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4)", user, tenant, `Gestor fuso sintético ${letra}`, email);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenant);
    await db.$executeRawUnsafe(
      "INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$8::uuid,$3,$4),($5::uuid,$2::uuid,$8::uuid,$6,$7)",
      patioNoAlcance, tenant, "Pátio sintético 1", "Endereço sintético 1", patioForaDoAlcance, "Pátio sintético 2", "Endereço sintético 2", branchId,
    );
    await db.$executeRawUnsafe(
      "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)",
      tenant, user, patioNoAlcance,
    );
    await db.$executeRawUnsafe(
      "INSERT INTO economic_group_members (tenant_id,group_id,valid_from,valid_to) VALUES ($1::uuid,$2::uuid,$3::date,$4::date)",
      tenant, group, validFrom, validTo,
    );
    await db.authIdentity.create({ data: { id: identity } });
    await db.authIdentityLink.create({ data: { identity_id: identity, tenant_id: tenant, user_id: user, attached_via: "backfill" } });
    await db.economicGroupManager.create({ data: { tenant_id: fonte, group_id: group, identity_id: identity } });
    const actor: FiscalActor = { tenantId: tenant, userId: user, email, authType: "jwt", roles: ["manager"], permissions: ["fiscal_config:manage"] };
    return { tenant, actor, patioForaDoAlcance };
  }

  const entra = await organizacao("e", DIA, null);
  const sai = await organizacao("s", "2026-01-01", DIA);
  if (options.comFonte) {
    const atorFonte: FiscalActor = { tenantId: fonte, userId: usuarioFonte, email: `fuso-f-${sufixo}@example.test`, authType: "jwt", roles: ["manager"], permissions: ["fiscal_config:manage"] };
    await servico(role, BORDAS[0].instante).createIssuerSetting(atorFonte, emissorDeGrupo(group));
  }
  return { group, entra, sai };
}

function regraDeGrupo(group: string) {
  return { scopeType: "GROUP", economicGroupId: group, taxLevel: "STATE", taxCode: `ICMS-${randomUUID().slice(0, 8)}`, ratePercent: "12", regime: "1", effectiveFrom: "2026-01-01", source: "Lei" };
}

function emissorDeGrupo(group: string) {
  return { scopeType: "GROUP", economicGroupId: group, issuerDocument: "12345678000190", issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/fuso-grupo", effectiveFrom: "2026-01-01" };
}

function regraDePatio(yardId: string) {
  return { scopeType: "YARD", yardId, taxLevel: "MUNICIPAL", taxCode: `ISS-${randomUUID().slice(0, 8)}`, ratePercent: "5", regime: "1", effectiveFrom: "2026-01-01", source: "Lei" };
}
