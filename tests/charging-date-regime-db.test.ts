import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { seedVehicleType, withSeededVehicleType } from "./helpers/tipo-de-veiculo-db.js";

// B-LEG-M03-03a — T-06/A-07 do plano v3: o retrato do processo na abertura (diária por data, R-6).
//
// O que se prova aqui, sempre pelo caminho de produção (ImpoundService.create → requireProfileRegime → INSERT →
// gatilho `impound_processes_regime_stamp`):
//   - as QUATRO colunas novas são carimbadas: as duas regras de data do perfil e os termos F/C do serviço de
//     diária apontado pelo perfil (mesma organização);
//   - perfil sem serviço de diária ⇒ os dois termos NULL (R-6: sem termo, sem desconto e sem teto de item);
//   - o payload do INSERT não manda no retrato (o gatilho sobrescreve, como já fazia para regime_daily_cap);
//   - UPDATE de cada uma das quatro colunas é recusado pelo gatilho da imutabilidade (23514);
//   - processo aberto ANTES da migração fica com as regras em false e os termos em NULL e CONTA IGUAL
//     (A-05: nada retroage) — medido pelo `accrueProcess` de verdade, lado a lado com um processo novo;
//   - sob o papel de runtime efêmero NOSUPERUSER NOBYPASSRLS o carimbo continua certo e a escrita cruzada cai.
//
// Regras do plano seguidas: papel efêmero pelo arnês (nunca o dono do banco, que atravessa a RLS); modo de
// persistência ligado ANTES de qualquer import de src; escrever em coluna protegida por gatilho usa
// session_replication_role='replica' DENTRO de uma transação (idioma dos moldes), nunca desligar o gatilho.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M03-03a regime exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const [{ createPgAdapter }, { PrismaClient }] = await Promise.all([import("../src/database/pg-connection.js"), import("@prisma/client")]);
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
  const { ChargeService } = await import("../src/modules/charging/charge.service.js");
  type Tariff = import("../src/modules/tariffs/tariff.types.js").Tariff;
  type TariffResolver = import("../src/modules/tariffs/tariff-resolution.js").TariffResolver;

  const admin = new PrismaClient({ adapter: createPgAdapter(connectionString) });
  const tenantsCriados: string[] = [];
  const MS_PER_DAY = 86_400_000;

  const PERMISSOES = ["impound:read", "impound:create", "charging:read", "charging:create", "jurisdiction:read"] as const;

  type Cenario = {
    tenantId: string;
    userId: string;
    profileId: string;
    servicoDiariaId?: string;
    actor: { tenantId: string; userId: string; roles: ["manager"]; permissions: typeof PERMISSOES };
  };

  type Opcoes = {
    readonly perfil?: Record<string, unknown>;
    readonly diaria?: { readonly freeAllowance: number | null; readonly quantityCap: number | null } | null;
  };

  async function semear(rotulo: string, opcoes: Opcoes = {}): Promise<Cenario> {
    const marca = `${rotulo}-${randomUUID().slice(0, 8)}`;
    const tenant = await admin.tenant.create({ data: { name: `M0303a ${marca}`, slug: `m0303a-${marca}`, modules: [] } });
    await seedVehicleType(admin, tenant.id);
    tenantsCriados.push(tenant.id);
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "M0303a", email: `m0303a-${marca}@example.com` } });
    const servicoDiariaId = opcoes.diaria
      ? (
          await admin.serviceCatalog.create({
            data: {
              tenant_id: tenant.id,
              name: `Diária ${marca}`,
              free_allowance: opcoes.diaria.freeAllowance,
              quantity_cap: opcoes.diaria.quantityCap,
            },
          })
        ).id
      : undefined;
    const profile = await admin.jurisdictionProfile.create({
      data: {
        tenant_id: tenant.id,
        name: `Perfil ${marca}`,
        scope: "PUBLIC_AGREEMENT",
        owner_notif_days: 5,
        notice_edict_day: 10,
        auction_eligible_day: 60,
        auction_edict_business_days: 15,
        daily_model: "ROLLING_24H",
        daily_cap: "SIX_MONTHS",
        release_requirements: [{ code: "crlv", label: "CRLV", required: true }],
        ...(servicoDiariaId ? { daily_service_catalog_id: servicoDiariaId } : {}),
        ...opcoes.perfil,
      },
    });
    return {
      tenantId: tenant.id,
      userId: user.id,
      profileId: profile.id,
      servicoDiariaId,
      actor: { tenantId: tenant.id, userId: user.id, roles: ["manager"], permissions: PERMISSOES },
    };
  }

  const impound = new ImpoundService(new RlsPrismaImpoundRepository(admin));

  // Abre o processo pelo caminho de produção e o põe em custódia com entrada em t0 (molde do B-O6R-12).
  async function abrir(c: Cenario, t0?: Date): Promise<string> {
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, c.tenantId);
    const yard = await admin.yard.create({
      data: { tenant_id: c.tenantId, branch_id: branchId, name: `Pátio ${randomUUID().slice(0, 8)}`, address: "Rua Sintética, 1" },
    });
    const processo = await impound.create(c.actor as never, withSeededVehicleType(c.actor, {
      profile_id: c.profileId,
      origin_authority: "Autoridade solicitante",
      vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`,
      vehicle_unidentified: true,
      unidentified_reason: "Aguardando vistoria de recepção",
      vehicle_brand: "Fiat",
      owner_name: "Proprietario de teste",
      vehicle_model: "Uno",
      vehicle_color: "Prata",
      removal_document_number: `REM-2026-${randomUUID().slice(0, 6)}`,
      yard_id: yard.id,
    }));
    if (t0) await admin.impoundProcess.update({ where: { id: processo.id }, data: { entered_at: t0, status: "ACTIVE_CUSTODY" } });
    return processo.id;
  }

  type Retrato = {
    regime_daily_model: string;
    regime_daily_date_midnight_rule: boolean;
    regime_daily_date_overnight_rule: boolean;
    regime_daily_free_allowance: string | null;
    regime_daily_quantity_cap: string | null;
  };

  const SELECT_RETRATO = `SELECT regime_daily_model,
                                regime_daily_date_midnight_rule,
                                regime_daily_date_overnight_rule,
                                regime_daily_free_allowance::text AS regime_daily_free_allowance,
                                regime_daily_quantity_cap::text AS regime_daily_quantity_cap
                           FROM impound_processes WHERE id = $1::uuid`;

  async function retrato(processId: string): Promise<Retrato> {
    const rows = await admin.$queryRawUnsafe<Retrato[]>(SELECT_RETRATO, processId);
    assert.equal(rows.length, 1, "o processo existe");
    return rows[0]!;
  }

  // F e C chegam como DECIMAL(20,6); a comparação é pelo valor numérico (2.500000 == 2.5).
  const termo = (valor: string | null): number | null => (valor === null ? null : Number(valor));

  function resolverDeDiaria(): TariffResolver {
    return async (input): Promise<Tariff> => ({
      id: randomUUID(),
      tenantId: input.tenantId,
      priceTableId: randomUUID(),
      name: "Diária",
      unitPrice: 10,
      currency: "BRL",
      origin: "test",
      status: "active",
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  const cobrancaDe = () => new ChargeService(new RlsPrismaChargeRepository(admin), resolverDeDiaria());

  // Uma linha aberta ANTES da migração tem as quatro colunas no valor que o ALTER … ADD COLUMN … DEFAULT deixou:
  // regras em false, termos em NULL. O retrato é imutável por gatilho, então a reprodução usa o idioma do
  // repositório para escrever em coluna protegida: session_replication_role='replica' DENTRO da transação.
  async function retratoPreMigracao(processId: string): Promise<void> {
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
      await tx.$executeRawUnsafe(
        `UPDATE impound_processes
            SET regime_daily_date_midnight_rule = false,
                regime_daily_date_overnight_rule = false,
                regime_daily_free_allowance = NULL,
                regime_daily_quantity_cap = NULL
          WHERE id = $1::uuid`,
        processId,
      );
    });
  }

  // O adaptador pg do Prisma embrulha o erro do servidor: o SQLSTATE vem em meta.driverAdapterError.cause.code
  // (P2010 na superfície). Medido nesta base antes de escrever a asserção — extrair só `error.code` devolveria
  // "P2010" e a recusa do gatilho pareceria não acontecer.
  function codigoDe(error: unknown): string | undefined {
    const shape = error as {
      code?: string;
      meta?: { code?: string; driverAdapterError?: { code?: string; cause?: { code?: string } } };
      cause?: { code?: string };
    };
    const embutido = shape.meta?.driverAdapterError?.cause?.code ?? shape.meta?.driverAdapterError?.code ?? shape.meta?.code ?? shape.cause?.code;
    if (embutido) return embutido;
    return shape.code !== undefined && shape.code !== "P2010" ? shape.code : undefined;
  }

  after(async () => {
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    for (const tenantId of tenantsCriados) {
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const tabela of [
          "process_charges",
          "daily_accrual_runs",
          "custody_events",
          "impound_outbox_events",
          "process_notifications",
          "third_party_vehicle_identities",
          "impound_processes",
          "vehicle_types",
          "audit_logs",
          "user_role_assignments",
          "jurisdiction_profiles",
          "service_catalog",
          "yards",
        ]) {
          await tx.$executeRawUnsafe(`DELETE FROM ${tabela} WHERE tenant_id = $1::uuid`, tenantId);
        }
        await tx.$executeRawUnsafe(`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)`, tenantId);
        await tx.$executeRawUnsafe(`DELETE FROM roles WHERE tenant_id = $1::uuid`, tenantId);
        await tx.$executeRawUnsafe(`DELETE FROM users WHERE tenant_id = $1::uuid`, tenantId);
        await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = $1::uuid`, tenantId);
        await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = $1::uuid`, tenantId);
      });
    }
    const { prisma } = await import("../src/database/prisma.js");
    await prisma.$disconnect();
    await admin.$disconnect();
  });

  test("T-06/A-07: o gatilho carimba as quatro colunas do retrato — regras do perfil e F/C do serviço de diária", async () => {
    const meiaNoite = await semear("mn", {
      perfil: { daily_model: "DATE_BASED", daily_date_midnight_rule: true },
      diaria: { freeAllowance: 2.5, quantityCap: 40 },
    });
    assert.deepEqual(await retrato(await abrir(meiaNoite)), {
      regime_daily_model: "DATE_BASED",
      regime_daily_date_midnight_rule: true,
      regime_daily_date_overnight_rule: false,
      regime_daily_free_allowance: "2.500000",
      regime_daily_quantity_cap: "40.000000",
    });

    const pernoite = await semear("pn", {
      perfil: { daily_model: "DATE_BASED", daily_date_overnight_rule: true },
      diaria: { freeAllowance: 0, quantityCap: null },
    });
    const retratoPernoite = await retrato(await abrir(pernoite));
    assert.equal(retratoPernoite.regime_daily_date_overnight_rule, true);
    assert.equal(retratoPernoite.regime_daily_date_midnight_rule, false);
    assert.equal(termo(retratoPernoite.regime_daily_free_allowance), 0);
    assert.equal(retratoPernoite.regime_daily_quantity_cap, null);
  });

  test("T-06/A-07: perfil sem serviço de diária ⇒ F e C NULL; as regras seguem carimbadas", async () => {
    const c = await semear("sem", { perfil: { daily_model: "DATE_BASED", daily_date_midnight_rule: true }, diaria: null });
    assert.deepEqual(await retrato(await abrir(c)), {
      regime_daily_model: "DATE_BASED",
      regime_daily_date_midnight_rule: true,
      regime_daily_date_overnight_rule: false,
      regime_daily_free_allowance: null,
      regime_daily_quantity_cap: null,
    });
  });

  test("T-06/A-07: o payload do INSERT não manda no retrato (o gatilho sobrescreve as quatro colunas)", async () => {
    const c = await semear("forjado", { diaria: { freeAllowance: 1, quantityCap: 5 } });
    const forjado = await admin.$queryRawUnsafe<Array<{ id: string } & Retrato>>(
      `INSERT INTO impound_processes
         (tenant_id, profile_id, vehicle_unidentified, unidentified_reason, status, origin_authority,
          regime_daily_date_midnight_rule, regime_daily_date_overnight_rule, regime_daily_free_allowance, regime_daily_quantity_cap)
       VALUES ($1::uuid, $2::uuid, true, 'B-LEG-M03-03a', 'IN_REMOVAL', 'Órgão', true, true, 99, 99)
       RETURNING id, regime_daily_model, regime_daily_date_midnight_rule, regime_daily_date_overnight_rule,
                 regime_daily_free_allowance::text AS regime_daily_free_allowance,
                 regime_daily_quantity_cap::text AS regime_daily_quantity_cap`,
      c.tenantId,
      c.profileId,
    );
    assert.deepEqual(
      {
        model: forjado[0]!.regime_daily_model,
        midnight: forjado[0]!.regime_daily_date_midnight_rule,
        overnight: forjado[0]!.regime_daily_date_overnight_rule,
        free: termo(forjado[0]!.regime_daily_free_allowance),
        cap: termo(forjado[0]!.regime_daily_quantity_cap),
      },
      { model: "ROLLING_24H", midnight: false, overnight: false, free: 1, cap: 5 },
      "o valor forjado no INSERT foi substituído pelo retrato do perfil",
    );
  });

  test("T-06/A-07: UPDATE de cada uma das quatro colunas é recusado (23514, regime imutável)", async () => {
    const c = await semear("imut", {
      perfil: { daily_model: "DATE_BASED", daily_date_midnight_rule: true },
      diaria: { freeAllowance: 2.5, quantityCap: 40 },
    });
    const processId = await abrir(c);
    const tentativas = [
      ["regime_daily_date_midnight_rule", "false"],
      ["regime_daily_date_overnight_rule", "true"],
      ["regime_daily_free_allowance", "0"],
      ["regime_daily_quantity_cap", "1"],
    ] as const;
    for (const [coluna, valor] of tentativas) {
      await assert.rejects(
        admin.$executeRawUnsafe(`UPDATE impound_processes SET ${coluna} = ${valor} WHERE id = $1::uuid`, processId),
        (error: unknown) => codigoDe(error) === "23514" && String((error as Error).message).includes("imutavel"),
        `o UPDATE de ${coluna} devia ser recusado`,
      );
    }
    assert.deepEqual(await retrato(processId), {
      regime_daily_model: "DATE_BASED",
      regime_daily_date_midnight_rule: true,
      regime_daily_date_overnight_rule: false,
      regime_daily_free_allowance: "2.500000",
      regime_daily_quantity_cap: "40.000000",
    });
  });

  test("T-06/A-05: processo aberto ANTES da migração (false/NULL) conta igual; o novo aplica F, C e a regra de data", async () => {
    const T0 = new Date("2024-05-01T12:00:00.000Z"); // 09:00 em America/Sao_Paulo (fuso do pátio)
    const T10 = new Date(T0.getTime() + 10 * MS_PER_DAY);

    // ROLLING_24H com F=2.5 (parte inteira 2) e C=40: o processo NOVO cobra 10 − 2 = 8; o de ANTES cobra 10.
    const rolling = await semear("retro", { diaria: { freeAllowance: 2.5, quantityCap: 40 } });
    const novo = await abrir(rolling, T0);
    const antigo = await abrir(rolling, T0);
    await retratoPreMigracao(antigo);
    const retratoAntigo = await retrato(antigo);
    assert.deepEqual(
      [retratoAntigo.regime_daily_date_midnight_rule, retratoAntigo.regime_daily_date_overnight_rule, retratoAntigo.regime_daily_free_allowance, retratoAntigo.regime_daily_quantity_cap],
      [false, false, null, null],
      "a linha pré-migração tem as regras em false e os termos em NULL",
    );

    const cobranca = cobrancaDe();
    assert.equal((await cobranca.accrueProcess(rolling.tenantId, antigo, T10)).accrued, 10, "nada retroage: 10 diárias como antes");
    assert.equal((await cobranca.accrueProcess(rolling.tenantId, novo, T10)).accrued, 8, "o processo novo desconta a franquia F=2");

    // DATE_BASED com a regra de meia-noite: D=10 ⇒ nDue=11 ⇒ 11 − 2 = 9 diárias.
    const porData = await semear("data", {
      perfil: { daily_model: "DATE_BASED", daily_date_midnight_rule: true },
      diaria: { freeAllowance: 2.5, quantityCap: 40 },
    });
    const processoData = await abrir(porData, T0);
    assert.equal((await cobrancaDe().accrueProcess(porData.tenantId, processoData, T10)).accrued, 9, "R-6: D+1 menos a franquia");
  });

  test("T-06/A-07 (papel de runtime): sob NOSUPERUSER NOBYPASSRLS o carimbo grava as quatro colunas; escrita cruzada cai", async () => {
    const a = await semear("rta", { perfil: { daily_model: "DATE_BASED", daily_date_overnight_rule: true }, diaria: { freeAllowance: 3, quantityCap: 12 } });
    const b = await semear("rtb", { diaria: null });
    const role = await createEphemeralRole(admin, connectionString);
    try {
      const atributos = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
        role.roleName,
      );
      assert.deepEqual(atributos[0], { rolsuper: false, rolbypassrls: false });

      const inserir = (tenantId: string, guc: string | null) =>
        role.client.$transaction(async (tx) => {
          if (guc) await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${guc}, true)`;
          return (
            await tx.$queryRawUnsafe<Retrato[]>(
              `INSERT INTO impound_processes (tenant_id, profile_id, vehicle_unidentified, unidentified_reason, status, origin_authority)
               VALUES ($1::uuid, $2::uuid, true, 'B-LEG-M03-03a runtime', 'IN_REMOVAL', 'Órgão')
               RETURNING regime_daily_model, regime_daily_date_midnight_rule, regime_daily_date_overnight_rule,
                         regime_daily_free_allowance::text AS regime_daily_free_allowance,
                         regime_daily_quantity_cap::text AS regime_daily_quantity_cap`,
              tenantId,
              a.profileId,
            )
          )[0]!;
        });

      assert.deepEqual(await inserir(a.tenantId, a.tenantId), {
        regime_daily_model: "DATE_BASED",
        regime_daily_date_midnight_rule: false,
        regime_daily_date_overnight_rule: true,
        regime_daily_free_allowance: "3.000000",
        regime_daily_quantity_cap: "12.000000",
      });

      await assert.rejects(
        inserir(b.tenantId, a.tenantId),
        (error: unknown) => codigoDe(error) === "23503" || /23503|perfil normativo inexistente/.test(String(error)),
        "tenant_id de outra organização com o GUC de A é recusado",
      );
      await assert.rejects(
        inserir(a.tenantId, null),
        (error: unknown) => codigoDe(error) === "23503" || /23503|perfil normativo inexistente/.test(String(error)),
        "sem GUC de organização a RLS recusa",
      );
    } finally {
      await role.drop();
    }
  });
}