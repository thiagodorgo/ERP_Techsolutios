import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import type { LegacyM09Row } from "../src/modules/legacy-import/importers/m09.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (correção) — o ESCRITOR Prisma real de `ensureTowDriver`: repetir a carga não
// apaga o nome nem o pátio já preenchidos pela equipe, e o nome que falta é recuperado da pessoa já
// projetada pelo M08 (motoristas.mt_descricao → Party), sem mexer no inventário do M09. O alvo em
// memória (MemoryTarget) devolve o id existente sem tocar nos campos e esconde o defeito; aqui a
// prova é contra a escrita do Prisma de verdade, sob papel sem BYPASSRLS. Cobre também: sem nome a linha
// espera; correção confirmada no meio da carga fica (barreira pela trava de linha, sem relógio); repetir não
// reativa nem troca prestador, filial ou viatura; o pátio vem do alcance efetivo ou do de-para conferido.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1)
  .map((line) => {
    const columns = line.split(";");
    return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
  });

const motorista = (extra: Record<string, unknown> = {}): LegacyM09Row =>
  ({ mt_id: 1, mt_empresa: "", mt_auto_socorro: 26, mt_apagado: "N", mt_placa: "", ...extra }) as LegacyM09Row;

type Cenario = Awaited<ReturnType<typeof montarCenario>>;

async function montarCenario(admin: PrismaClient, client: PrismaClient, tag: string) {
  const repository = new PrismaLegacyImportRepository(client);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  const { id: tenantId } = await admin.tenant.create({ data: { name: `Carga ${tag} ${suffix}`, slug: `cad-${tag}-${suffix}` } });
  const supplier = await admin.supplier.create({ data: { tenant_id: tenantId, name: `Prestador ${suffix}` } });
  const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: `Filial ${suffix}`, code: `F-${suffix}` } });
  const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: `Pátio ${suffix}`, address: "Endereço sintético" } });
  const branch2 = await insertFilialSql(admin, tenantId);
  const yard2 = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch2, name: `Pátio 2 ${suffix}`, address: "Endereço sintético" } });

  const novoLote = () => repository.createBatch(tenantId, {
    sourceSnapshot: `s-${randomUUID()}`, extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
  });
  const primeiro = await novoLote();
  const mapear = (sourceTable: string, sourceKey: string, targetModel: string, targetId: string) =>
    repository.putRecordMap(tenantId, {
      sourceSystem: "patio_legacy", sourceTable, sourceKey, targetModel, targetId, relationType: "1:N", importBatchId: primeiro.id,
    });
  await mapear("auto_socorro", "26", "Supplier", supplier.id);

  // O M08 já projetou o motorista: Party provisória + correspondência de origem.
  const ligarPessoa = async (mtId: number, nome: string) => {
    const party = await admin.party.create({
      data: { tenant_id: tenantId, kind: "PERSON", display_name: nome, document_type: "NONE", document_key: null, identity_confidence: "PROVISIONAL" },
    });
    await mapear("motoristas", String(mtId), "Party", party.id);
  };

  const carregar = async (opcoes: {
    motoristas?: LegacyM09Row[]; yardMap?: Record<string, string>; userRows?: Record<string, unknown>[]; branchMap?: Record<string, string>;
  } = {}) => {
    const lote = await novoLote();
    return repository.projectM09Foundation!(tenantId, {
      sourceSystem: "patio_legacy", importBatchId: lote.id, inventory,
      reboqueRows: [], veiculoAutorizadoRows: [], motoristaRows: opcoes.motoristas ?? [motorista()],
      autoridadeRows: [], atendimentoRows: [], veiculoRows: [], atendimentoSeguradoraRows: [],
      departamentoRows: [], userRows: (opcoes.userRows ?? []) as never, sourceOrganizationMap: opcoes.branchMap ?? {},
      towDriverYardMap: opcoes.yardMap ?? { "1": yard.id },
    });
  };

  const guincheiros = () => admin.towDriver.findMany({ where: { tenant_id: tenantId } });
  const esperas = () => admin.legacyImportIssue.findMany({ where: { tenant_id: tenantId, source_table: "motoristas" } });

  return { tenantId, supplier, branch, yard, yard2, mapear, ligarPessoa, carregar, guincheiros, esperas };
}

async function comBanco(tag: string, corpo: (cenario: Cenario, admin: PrismaClient) => Promise<void>): Promise<void> {
  const admin = createPrismaClient(connectionString!);
  try {
    const role = await createEphemeralRole(admin, connectionString!);
    try {
      await corpo(await montarCenario(admin, role.client as unknown as PrismaClient, tag), admin);
    } finally {
      await role.drop();
    }
  } finally {
    await admin.$disconnect();
  }
}

if (!connectionString) {
  test("T-14/T-15 carga de guincheiro no banco real exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  test("T-15-nome: nome ausente no M09 é recuperado da pessoa já projetada pelo M08 (Party)", () =>
    comBanco("nome", async (c) => {
      await c.ligarPessoa(1, "Motorista Legado");
      await c.carregar();
      const [criado] = await c.guincheiros();
      assert.ok(criado, "carga cria o guincheiro");
      assert.equal(criado.full_name, "Motorista Legado", "o nome é trazido da linha do motorista já projetada pelo M08");
    }));

  test("T-14-sem-nome: sem nome no legado e sem pessoa ligada a linha espera e nenhum guincheiro nasce", () =>
    comBanco("semnome", async (c) => {
      const primeira = await c.carregar();
      assert.equal(primeira.towDrivers, 0);
      assert.equal((await c.guincheiros()).length, 0, "nunca nasce guincheiro sem nome");
      const [espera] = await c.esperas();
      assert.match(espera!.reason, /Nome do motorista não informado/);
    }));

  test("T-14-replay: repetir a carga não apaga o que a equipe corrigiu nem reativa quem ela desativou", () =>
    comBanco("replay", async (c, admin) => {
      await c.ligarPessoa(1, "Motorista Legado");
      const placa = (plate: string, supplier_id = c.supplier.id) => admin.providerVehicle.create({ data: { tenant_id: c.tenantId, plate, kind: "RAMPA", supplier_id } });
      await placa("ABC1234");
      const outroPrestador = await admin.supplier.create({ data: { tenant_id: c.tenantId, name: "Outro prestador" } });
      const outraViatura = await placa("DEF5678", outroPrestador.id);
      const outraFilial = await admin.branch.create({ data: { tenant_id: c.tenantId, name: "Outra filial", code: `OF-${randomUUID().slice(0, 8)}` } });
      const carga = { motoristas: [motorista({ mt_empresa: 8, mt_placa: "ABC1234" })], branchMap: { "8": c.branch.id } };

      await c.carregar(carga);
      const [criado] = await c.guincheiros();
      assert.ok(criado, "primeira carga cria o guincheiro");
      const corrigido = {
        full_name: "Nome corrigido", yard_id: c.yard2.id, supplier_id: outroPrestador.id,
        branch_id: outraFilial.id, usual_vehicle_id: outraViatura.id, is_active: false,
      };
      await admin.towDriver.update({ where: { tenant_id_id: { tenant_id: c.tenantId, id: criado.id } }, data: corrigido });

      await c.carregar(carga);

      const depois = await c.guincheiros();
      assert.equal(depois.length, 1);
      const { full_name, yard_id, supplier_id, branch_id, usual_vehicle_id, is_active } = depois[0]!;
      assert.deepEqual({ full_name, yard_id, supplier_id, branch_id, usual_vehicle_id, is_active }, corrigido);
    }));

  test("T-14-concorrente: correção confirmada enquanto a carga roda fica (barreira pela trava da linha)", () =>
    comBanco("corrida", async (c, admin) => {
      await c.ligarPessoa(1, "Motorista Legado");
      await c.carregar();
      const [criado] = await c.guincheiros();
      const chave = { tenant_id_id: { tenant_id: c.tenantId, id: criado!.id } };
      // Guincheiro incompleto: a carga ainda tem o que preencher.
      await admin.towDriver.update({ where: chave, data: { full_name: null, yard_id: null } });

      let carga: Promise<unknown> | undefined;
      let terminou = false;
      let esperouTrava = false;
      await admin.$transaction(async (tx) => {
        await tx.towDriver.update({ where: chave, data: { full_name: "Nome corrigido", yard_id: c.yard2.id } });
        carga = c.carregar().finally(() => { terminou = true; });
        // Sem relógio: só confirma quando a escrita da carga está parada na trava (ou a carga já acabou).
        while (!terminou && !esperouTrava) {
          const [linha] = await admin.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          esperouTrava = Number(linha!.n) > 0;
        }
      }, { maxWait: 30_000, timeout: 60_000 });
      await carga;

      assert.equal(esperouTrava, true, "a escrita da carga esperou a trava da correção");
      const [depois] = await c.guincheiros();
      assert.equal(depois!.full_name, "Nome corrigido");
      assert.equal(depois!.yard_id, c.yard2.id);
    }));

  test("T-14-alcance: o pátio vem do alcance efetivo; alcance da empresa inteira espera, filial de um pátio resolve", () =>
    comBanco("alcance", async (c, admin) => {
      await c.ligarPessoa(1, "Motorista Um");
      await c.ligarPessoa(2, "Motorista Dois");
      const pessoa = async (mtId: number, escopos: Array<Record<string, string>>) => {
        const user = await admin.user.create({ data: { tenant_id: c.tenantId, name: `Motorista ${mtId}`, email: `m${mtId}-${randomUUID()}@example.invalid`, status: "active" } });
        for (const escopo of escopos) {
          await admin.userAccessScope.create({ data: { tenant_id: c.tenantId, user_id: user.id, created_by: user.id, updated_by: user.id, ...escopo } as never });
        }
        await c.mapear("usuarios", String(100 + mtId), "User", user.id);
      };
      await pessoa(1, [{ scope_type: "ORGANIZATION" }, { scope_type: "YARD", yard_id: c.yard2.id }]);
      await pessoa(2, [{ scope_type: "BRANCH", branch_id: c.branch.id }]);

      await c.carregar({
        motoristas: [motorista(), motorista({ mt_id: 2 })],
        userRows: [{ us_id: 101, us_motorista: 1 }, { us_id: 102, us_motorista: 2 }],
        yardMap: {},
      });

      const criados = await c.guincheiros();
      assert.deepEqual(criados.map((d) => [d.full_name, d.yard_id]), [["Motorista Dois", c.yard.id]]);
      assert.match((await c.esperas())[0]!.reason, /Pátio do motorista não resolvido/);
    }));

  test("T-14-de-para: pátio de outra organização, inexistente ou mal formado vira espera da linha sem derrubar a carga", () =>
    comBanco("depara", async (c, admin) => {
      const outra = await admin.tenant.create({ data: { name: `Outra ${randomUUID()}`, slug: `cad-outra-${randomUUID()}` } });
      const branchAlheia = await insertFilialSql(admin, outra.id);
      const patioAlheio = await admin.yard.create({ data: { tenant_id: outra.id, branch_id: branchAlheia, name: "Pátio alheio", address: "Endereço sintético" } });
      for (const mtId of [1, 2, 3, 4]) await c.ligarPessoa(mtId, `Motorista ${mtId}`);

      await c.carregar({
        motoristas: [1, 2, 3, 4].map((mt_id) => motorista({ mt_id })),
        yardMap: { "1": patioAlheio.id, "2": randomUUID(), "3": "nao-e-id", "4": c.yard.id },
      });

      assert.deepEqual((await c.guincheiros()).map((d) => d.full_name), ["Motorista 4"]);
      const esperas = await c.esperas();
      assert.equal(esperas.length, 3);
      for (const espera of esperas) assert.match(espera.reason, /não existe nesta organização/);
    }));
}
