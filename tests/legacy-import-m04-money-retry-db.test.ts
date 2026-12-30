import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { LEGACY_M04_PAIR_CLAIM_ACTOR_ID, m04CheckpointOf, type M04ProveSource, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { legacyM04OriginActionId, legacyM04RowOrigin } from "../src/modules/legacy-import/importers/m04.js";
import { LegacyImportLeaseLostError } from "../src/modules/legacy-import/legacy-import-lease.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { dropHarnessObjects, runHarnessDdl } from "./helpers/pg-barrier.js";

// A carga financeira M04 repete a unidade quando o banco desfaz a transação (40P01, 40001). Aqui se prova, no Postgres e
// com papel sem BYPASSRLS, que a repetição não deixa sobra nem grava duas vezes, e que cada tentativa relê a posse do
// lote, o período e a chave da origem. O gatilho conta tentativas numa sequência, que não volta no rollback.
const ORIGEM = "m04-retry-synthetic";

test("M04 com dinheiro: a unidade repetida grava uma vez só", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "backend-postgres deve fornecer DATABASE_URL");
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  t.after(async () => {
    try { await role.drop(); } finally { await admin.$disconnect(); }
  });

  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , origin, description, , usage] = line.split(";");
      return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
    });
  const tables = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];
  const prove: M04ProveSource = () => ({
    accountState: { state: "open", isTest: false },
    accountProducer: { table: "bancos", sourceKey: "001" },
    settlementProof: { author: { table: "usuarios", sourceKey: "autor-7" }, paymentMethod: "pix" },
  });
  const repositorio = (client: PrismaClient) =>
    new PrismaLegacyImportRepository(client, undefined, undefined, undefined, undefined, undefined, prove);
  const conta = (sourceKey: string, direction: "R" | "P"): M04SourceRow => ({
    sourceKey,
    row: {
      ct_id: sourceKey, ct_banco: "001", ct_cliente_forn: direction === "R" ? "cliente" : "fornecedor",
      ct_receber_pagar: direction, ct_valor: "125,12", ct_emissao: "2020-01-01", ct_vencto: "2020-02-01",
      ct_pagto: "2020-02-01", ct_valorpago: "125,12", ct_baixado_por: "autor-7",
    },
  });

  /** Uma organização por caso: a posse da carga é uma por organização. */
  async function semear(contas: M04SourceRow[]) {
    const id = randomUUID();
    const tenant = await admin.tenant.create({ data: { id, name: "Repetição M04 sintética", slug: "m04-r-" + id } });
    const where = { tenant_id: tenant.id };
    const usuario = (name: string) => admin.user.create({ data: { ...where, name, email: randomUUID() + "@example.invalid" } });
    const [operador, autor, caixa, cliente, fornecedor] = await Promise.all([
      usuario("Importação"), usuario("Autoria histórica"),
      admin.financialAccount.create({ data: { ...where, name: "Conta M04 sintética", kind: "bank", opening_balance: 500 } }),
      admin.customer.create({ data: { ...where, name: "Cliente sintético" } }),
      admin.supplier.create({ data: { ...where, name: "Fornecedor sintético" } }),
    ]);
    const base = {
      tenantId: tenant.id, sourceSystem: ORIGEM, sourceSnapshot: "mapas",
      extractorVersion: "fixture", transformerVersion: "fixture", dictionaryVersion: "fixture",
      scope: "finance", columns: [], tables: [], manifest: {},
    } satisfies RunLegacyImportInput;
    const mapas = await repositorio(role.client).createBatch(tenant.id, base);
    for (const [table, key, model, target] of [
      ["bancos", "001", "FinancialAccount", caixa.id],
      ["pessoas", "cliente", "Customer", cliente.id],
      ["pessoas", "fornecedor", "Supplier", fornecedor.id],
      ["usuarios", "autor-7", "User", autor.id],
    ] as const) {
      await admin.legacyRecordMap.create({ data: {
        ...where, source_system: ORIGEM, source_table: table, source_key: key, source_key_normalized: key,
        target_model: model, target_id: target, relation_type: "1:1", import_batch_id: mapas.id,
      } });
    }
    const rows: Record<string, M04SourceRow[]> = Object.fromEntries(tables.map((table) => [table, []]));
    rows.contas = contas;
    const input = {
      ...base, sourceSnapshot: "carga",
      m04Projection: { financialMoney: true, inventory, rows, manifest: Object.fromEntries(tables.map((table) => [table, rows[table]!.length])) },
    } satisfies RunLegacyImportInput;
    const actor: AuthenticatedActor = {
      tenantId: tenant.id, userId: operador.id, roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], explicitPermissions: true,
    };
    const carregar = (client: PrismaClient, extra: Partial<RunLegacyImportInput> = {}) =>
      new LegacyImportService(new LegacyImportBatchRunner(repositorio(client))).run(actor, { ...input, ...extra });
    const lote = () => admin.legacyImportBatch.findFirstOrThrow({ where: { ...where, source_snapshot: "carga" } });
    /** Tudo o que uma unidade grava. */
    const gravado = async () => {
      const [lancamentos, titulos, historico, baixas, provas, vinculos, esperas] = await Promise.all([
        admin.financialTitleLaunch.count({ where }),
        admin.financialTitle.findMany({ where, select: { status: true, amount: true, paid_amount: true } }),
        admin.financialTitleChange.count({ where }),
        admin.financialEntry.findMany({ where, select: { amount: true, direction: true }, orderBy: { direction: "asc" } }),
        admin.historicalRecord.count({ where }),
        admin.legacyRecordMap.count({ where: { ...where, target_model: { in: ["FinancialTitle", "FinancialEntry"] } } }),
        admin.legacyImportIssue.findMany({ where, select: { reason: true } }),
      ]);
      return {
        lancamentos, historico, provas, vinculos,
        titulos: titulos.map((titulo) => [titulo.status, titulo.amount.toFixed(2), titulo.paid_amount.toFixed(2)]),
        baixas: baixas.map((baixa) => [baixa.direction, baixa.amount.toFixed(2)]),
        esperas: esperas.map(({ reason }) => reason),
      };
    };
    return { tenantId: tenant.id, operador, where, carregar, lote, gravado };
  }

  const NADA = { lancamentos: 0, historico: 0, provas: 0, vinculos: 0, titulos: [], baixas: [], esperas: [] };
  const DUAS_CONTAS = {
    lancamentos: 2, historico: 2, provas: 2, vinculos: 4,
    titulos: [["paid", "125.12", "125.12"], ["paid", "125.12", "125.12"]],
    baixas: [["in", "125.12"], ["out", "125.12"]],
    esperas: [],
  };

  // Onde o conflito aparece: no meio da unidade (depois do lançamento) e na última escrita dela (o cursor do lote).
  const PONTOS = {
    lançamento: { evento: "INSERT", tabela: "financial_entries", quando: "" },
    cursor: { evento: "UPDATE", tabela: "legacy_import_batches", quando: " AND NEW.rows_read > OLD.rows_read" },
  } as const;

  /** As `vezes` primeiras passagens pelo ponto falham com `codigo`. Devolve quantas passagens houve. */
  async function comConflito(
    tenantId: string, ponto: keyof typeof PONTOS, codigo: string, vezes: number, corpo: () => Promise<void>,
  ): Promise<number> {
    const { evento, tabela, quando } = PONTOS[ponto];
    const nome = `zz_m04_conflito_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    let erro: unknown;
    let passagens = 0;
    try {
      await runHarnessDdl(admin, `CREATE SEQUENCE ${nome}_s`);
      await runHarnessDdl(admin, `CREATE FUNCTION ${nome}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$ BEGIN IF nextval('${nome}_s') <= ${vezes} THEN RAISE EXCEPTION 'conflito injetado' USING ERRCODE = '${codigo}'; END IF; RETURN NEW; END $f$`);
      await runHarnessDdl(admin, `CREATE TRIGGER ${nome} AFTER ${evento} ON ${tabela} FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}'::uuid${quando}) EXECUTE FUNCTION ${nome}()`);
      await corpo();
      const [linha] = await admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS n FROM ${nome}_s`);
      passagens = linha!.n;
    } catch (error) {
      erro = error;
    } finally {
      await dropHarnessObjects(admin, erro, [`DROP TRIGGER IF EXISTS ${nome} ON ${tabela}`, `DROP FUNCTION IF EXISTS ${nome}()`, `DROP SEQUENCE IF EXISTS ${nome}_s`]);
    }
    if (erro !== undefined) throw erro;
    return passagens;
  }

  for (const ponto of ["lançamento", "cursor"] as const) {
    for (const codigo of ["40P01", "40001"]) {
      await t.test(`${codigo} no ponto "${ponto}": duas falhas e uma gravação`, async () => {
        const o = await semear([conta("pagar", "P"), conta("receber", "R")]);
        const passagens = await comConflito(o.tenantId, ponto, codigo, 2, async () => { await o.carregar(role.client); });
        // Três passagens na primeira conta e uma na segunda: a unidade já confirmada não volta.
        assert.equal(passagens, 4);
        assert.deepEqual(await o.gravado(), DUAS_CONTAS);
        const lote = await o.lote();
        const cursor = m04CheckpointOf(lote.checkpoint);
        assert.deepEqual(
          { estado: lote.state, lidas: lote.rows_read, gravadas: lote.rows_written, retidas: lote.rows_held, unidade: cursor?.nextUnitIndex, aplicadas: cursor?.applied },
          { estado: "done", lidas: 2n, gravadas: 2n, retidas: 0n, unidade: 2, aplicadas: 2 },
        );
      });
    }

    await t.test(`conflito sem fim no ponto "${ponto}": 409, nada gravado, e a retomada grava uma vez`, async () => {
      const o = await semear([conta("pagar", "P"), conta("receber", "R")]);
      const passagens = await comConflito(o.tenantId, ponto, "40P01", 1_000_000, async () => {
        await assert.rejects(o.carregar(role.client), (error: { statusCode?: unknown; reason?: unknown }) =>
          error.statusCode === 409 && error.reason === "ledger_conflict_retry");
      });
      assert.equal(passagens, 3);
      assert.deepEqual(await o.gravado(), NADA);
      const parado = await o.lote();
      assert.deepEqual([parado.rows_read, m04CheckpointOf(parado.checkpoint)?.nextUnitIndex], [0n, 0]);
      await o.carregar(role.client, { existingBatchId: parado.id });
      assert.deepEqual(await o.gravado(), DUAS_CONTAS);
    });
  }

  /** A primeira tentativa é desfeita depois do lançamento; `entre` roda antes de a segunda abrir a transação. */
  function clienteComIntervalo(entre: () => Promise<unknown>) {
    let estado: "antes" | "desfeita" | "depois" = "antes";
    let tentativas = 0;
    const estendido = role.client.$extends({ query: { financialEntry: { async create({ args, query }) {
      const gravada = await query(args);
      if (estado !== "antes") return gravada;
      estado = "desfeita";
      throw Object.assign(new Error("conflito injetado"), { code: "40P01" });
    } } } }) as unknown as PrismaClient;
    const cliente = new Proxy(estendido, {
      get(alvo, nome) {
        if (nome !== "$transaction") return Reflect.get(alvo, nome);
        return async (...args: unknown[]) => {
          if (estado === "desfeita") {
            estado = "depois";
            tentativas += 1;
            await entre();
          }
          return (alvo.$transaction as unknown as (...a: unknown[]) => Promise<unknown>).apply(alvo, args);
        };
      },
    });
    return { cliente, repetiu: () => tentativas };
  }

  await t.test("posse tomada entre as tentativas: a segunda recusa e nada fica", async () => {
    const o = await semear([conta("receber", "R")]);
    const { cliente, repetiu } = clienteComIntervalo(() => admin.legacyImportTenantLease.update({
      where: { tenant_id: o.tenantId }, data: { owner_token: randomUUID(), generation: { increment: 1 } },
    }));
    await assert.rejects(o.carregar(cliente), LegacyImportLeaseLostError);
    assert.equal(repetiu(), 1);
    assert.deepEqual(await o.gravado(), NADA);
  });

  await t.test("período fechado entre as tentativas: a segunda retém a conta e não grava dinheiro", async () => {
    const o = await semear([conta("receber", "R")]);
    const { cliente, repetiu } = clienteComIntervalo(() => admin.financialPeriodClose.create({
      data: { ...o.where, period: "2020-02", status: "closed", closed_by: o.operador.id, closed_at: new Date() },
    }));
    // Espera bloqueante aberta encerra o lote como "failed"; a prova e a espera ficam gravadas.
    await assert.rejects(o.carregar(cliente), { message: "legacy_import_blocking_issues_open" });
    assert.equal(repetiu(), 1);
    assert.equal((await o.lote()).state, "failed");
    assert.deepEqual(await o.gravado(), { ...NADA, provas: 1, esperas: ["m04_periodo_fechado"] });
  });

  await t.test("chave da origem ocupada entre as tentativas: a segunda a relê e não duplica", async () => {
    const o = await semear([conta("receber", "R")]);
    const { cliente, repetiu } = clienteComIntervalo(() => admin.financialTitleLaunch.create({ data: {
      ...o.where, direction: "receivable", installments_count: 1, total_amount: "125.12", currency: "BRL",
      client_action_id: legacyM04OriginActionId(legacyM04RowOrigin("contas", "receber", ORIGEM), "obligation"),
      request_fingerprint: "0".repeat(64), created_by: LEGACY_M04_PAIR_CLAIM_ACTOR_ID,
    } }));
    // Espera bloqueante aberta encerra o lote como "failed"; a prova e a espera ficam gravadas.
    await assert.rejects(o.carregar(cliente), { message: "legacy_import_blocking_issues_open" });
    assert.equal(repetiu(), 1);
    assert.equal((await o.lote()).state, "failed");
    assert.deepEqual(await o.gravado(), { ...NADA, lancamentos: 1, provas: 1, esperas: ["m04_destino_previo_sem_claim"] });
  });
});
