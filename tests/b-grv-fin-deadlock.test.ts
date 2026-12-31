import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { Prisma, PrismaClient } from "@prisma/client";

import { FinancialEntryError } from "../src/modules/financial-entries/financial-entry.types.js";

// -----------------------------------------------------------------------------------------------
// B-GRV-FIN-DEADLOCK-BAIXA-ESTORNO · F1 (sem banco) — o censo das portas que gravam em `financial_entries` (T-07) e a
// regra de o que se repete (T-11). As corridas estão em `b-grv-fin-deadlock-db.test.ts`.
// -----------------------------------------------------------------------------------------------

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

/**
 * INVENTÁRIO — toda chamada que grava lançamento, por arquivo e forma. Porta nova fica vermelha até entrar aqui COM a
 * ordem das travas dela e até passar por `runLedgerWrite`. Ordem única: período → (processo → pátio → usuário) →
 * títulos por id → cheque → lançamento original → conta → INSERT.
 */
const INVENTARIO: Readonly<Record<string, number>> = {
  // O único INSERT; reserva a conta (FOR SHARE) imediatamente antes, quando a porta pede.
  "modules/financial-entries/financial-entry-prisma.repository.ts · orm": 1,
  // Avulso: período → conta → INSERT.
  "modules/financial-entries/financial-entry.service.ts · avulso": 1,
  // Estorno (título → lançamento original → INSERT).
  "modules/financial-entries/financial-entry.service.ts · unidade": 1,
  // Miolo da baixa (título → conta → INSERT), que saiu do serviço para a carga do legado usar o mesmo caminho.
  "modules/financial-entries/title-settlement-in-unit.ts · unidade": 1,
  // Baixa pela rota do título.
  "modules/financial-entries/financial-entry.service.ts · baixa": 1,
  // Baixa agrupada (B-J4): período → títulos por id → caixas por id → contas por id → INSERT.
  "modules/financial-entries/financial-settlement-batch.service.ts · baixa": 1,
  // Quitação do pátio: processo → pátio → usuário → título → conta → INSERT.
  "modules/charging/charge.settlement-core.ts · baixa": 1,
  // Prestação de contas do leiloeiro: período → processo → pátio → título novo → conta → INSERT. O `runner` é o mesmo da
  // quitação do pátio (PrismaSettlementUnitRunner), que repete a transação inteira via runLedgerWrite.
  "modules/auction/auction-accounting.service.ts · baixa": 1,
  // Baixa do abastecimento pago na hora (combustível ativo + Financeiro ligado): a unidade já travou o item de estoque e a
  // conta foi validada; a baixa delega ao miolo compartilhado `applyTitlePaymentInUnit` (título → conta → INSERT). O
  // `unit.run` é o PrismaSettlementUnitRunner, que repete a transação inteira via runLedgerWrite.
  "modules/fuel-logs/fuel-log-payment.ts · baixa": 1,
  // Ingresso on-line: período, processo, pátio e intenção já travados pelo chamador. Na porta: recibo FOR UPDATE →
  // registra ou atualiza o evento do provedor → conta FOR SHARE → reconfere o período → fixa a conta do recibo → INSERT.
  // PrismaSettlementUnitRunner repete a transação inteira via runLedgerWrite.
  "modules/impound-payments/impound-payment.online-money.ts · unidade": 1,
  // Devolução e contestação on-line: período → processo → pátio → intenção, vínculo e recibo FOR UPDATE; ao desfazer a
  // quitação, título → lançamentos originais. A saída trava a conta (FOR SHARE) e confere o saldo antes do INSERT; o
  // crédito da contestação vencida entra na conta de origem já fixada no recibo. As capturas do mesmo aviso podem travar a
  // conta (FOR SHARE) antes do título. PrismaSettlementUnitRunner repete a transação inteira via runLedgerWrite.
  "modules/impound-payments/impound-payment.online-apply.ts · unidade": 2,
  // Compensar e devolver cheque: título → cheque → conta → INSERT.
  "modules/cheques/cheque.service.ts · unidade": 1,
  // Saída de caixa (B-CAIXA-SAIDAS): limite → usuário → período → caixa → pátio → pedido → conta → INSERT. O caixa vem antes do
  // pátio (na quitação é o contrário), então o conflito é possível e a unidade inteira passa por `runLedgerWrite`.
  "modules/financial-cash-sessions/financial-cash-session-prisma.repository.ts · unidade": 1,
  // Carga do legado M04 (duas saídas da mesma função: título que já existia e título novo): lote → origens por ordem →
  // período → título → conta → INSERT. `projectM04Batch` repete a transação da unidade inteira via runLedgerWrite.
  "modules/legacy-import/importers/m04.import.ts · baixa": 2,
};

const FORMAS: ReadonlyArray<readonly [string, RegExp, ((arquivo: string) => boolean)?]> = [
  ["orm", /\bfinancialEntry\s*\.\s*(?:create|createMany|createManyAndReturn|upsert)\s*\(/g],
  ["sql", /\bINSERT\s+INTO\s+(?:"?public"?\s*\.\s*)?"?financial_entries\b/gi],
  ["unidade", /\bentries\s*\.\s*create\s*\(/g],
  ["baixa", /(?<![.\w]|function |async )applyTitlePaymentInUnit\(/g],
  ["avulso", /\bthis\s*\.\s*repository\s*\.\s*create\s*\(/g, (arquivo) => arquivo.endsWith("financial-entries/financial-entry.service.ts")],
];

function censo(fontes: ReadonlyArray<readonly [string, string]>): Record<string, number> {
  const portas: Record<string, number> = {};
  for (const [arquivo, texto] of fontes) {
    for (const [forma, padrao, vale] of FORMAS) {
      if (vale && !vale(arquivo)) continue;
      const n = [...texto.matchAll(padrao)].length;
      if (n > 0) portas[`${arquivo} · ${forma}`] = n;
    }
  }
  return portas;
}

function fontesDe(dir: string): Array<readonly [string, string]> {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((nome) => nome.endsWith(".ts"))
    .map((nome) => [nome.replace(/\\/g, "/"), readFileSync(path.join(dir, nome), "utf8")] as const);
}

test("T-07 censo das portas que gravam em financial_entries", () => {
  const fontes = fontesDe(SRC);
  assert.deepEqual(censo(fontes), INVENTARIO, "porta de lançamento fora do inventário: ponha aqui a ordem das travas dela e passe por runLedgerWrite");

  // Controle do próprio censo: cada forma de porta nova, sintética, aparece.
  const chave = "modules/nova/porta.ts";
  for (const [forma, texto] of [
    ["orm", "await tx.financialEntry.createMany({ data });"],
    ["sql", "await tx.$executeRaw`insert into \"financial_entries\" (id) values (1)`;"],
    ["unidade", "await unit.fin.entries.create({});"],
    ["baixa", "await applyTitlePaymentInUnit(unit.fin, input);"],
  ] as const) {
    assert.deepEqual(censo([[chave, texto]]), { [`${chave} · ${forma}`]: 1 });
  }
});

test("T-11 · unidade de quitação abre nova transação quando o Prisma desfaz a anterior", async () => {
  const { PrismaSettlementUnitRunner } = await import("../src/modules/charging/charge-prisma.repository.js");
  const conflito = Object.assign(new Error("Transaction rolled back"), { code: "P2034" });
  let transacoes = 0;
  let execucoes = 0;
  const prisma = {
    async $transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
      transacoes += 1;
      const resultado = await work({ $executeRaw: async () => 1 } as unknown as Prisma.TransactionClient);
      if (transacoes === 1) throw conflito;
      return resultado;
    },
  } as unknown as PrismaClient;

  const resultado = await new PrismaSettlementUnitRunner(prisma).run("tenant", async () => {
    execucoes += 1;
    return "gravado";
  });
  assert.deepEqual({ resultado, transacoes, execucoes }, { resultado: "gravado", transacoes: 2, execucoes: 2 });
});

test("T-11 só o que o banco desfez se repete", async (t) => {
  const { LEDGER_MAX_ATTEMPTS, runLedgerWrite } = await import("../src/modules/financial-entries/ledger-conflict-retry.js");
  assert.equal(LEDGER_MAX_ATTEMPTS, 3);

  /** As 3 formas em que o Prisma 7 com o adapter entrega o código do banco. */
  const formas = (code: string): ReadonlyArray<readonly [string, unknown]> => [
    ["código direto", Object.assign(new Error(code), { code })],
    ["causa do adapter", Object.assign(new Error(code), { cause: { originalCode: code } })],
    ["consulta crua (P2010)", Object.assign(new Error(code), { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: code } } } })],
  ];

  for (const code of ["40P01", "40001", "P2034"]) {
    for (const [forma, erro] of formas(code)) {
      await t.test(`${code} · ${forma}: repete e conclui; sem fim vira 409`, async () => {
        let chamadas = 0;
        const valor = await runLedgerWrite(async () => {
          chamadas += 1;
          if (chamadas < 3) throw erro;
          return "gravado";
        });
        assert.deepEqual({ valor, chamadas }, { valor: "gravado", chamadas: 3 });

        chamadas = 0;
        await assert.rejects(
          runLedgerWrite(async () => {
            chamadas += 1;
            throw erro;
          }),
          (e: unknown) => e instanceof FinancialEntryError && e.statusCode === 409 && e.reason === "ledger_conflict_retry" && e.message.startsWith("Outra pessoa movimentou"),
        );
        assert.equal(chamadas, 3);
      });
    }
  }

  const naoRepete: ReadonlyArray<readonly [string, unknown]> = [
    ...formas("P2028"),
    ...formas("P2002"),
    ...formas("23505"),
    ["conexão recusada", Object.assign(new Error("P1001"), { code: "P1001" })],
    ["conexão caída", Object.assign(new Error("ECONNRESET"), { code: "ECONNRESET" })],
    ["erro de negócio", new FinancialEntryError(422, "FINANCIAL_ENTRY_UNPROCESSABLE", "account_inactive", "x")],
  ];
  for (const [forma, erro] of naoRepete) {
    await t.test(`${String((erro as Error).message)} · ${forma}: roda 1 vez e sobe intacto`, async () => {
      let chamadas = 0;
      await assert.rejects(
        runLedgerWrite(async () => {
          chamadas += 1;
          throw erro;
        }),
        (e: unknown) => e === erro,
      );
      assert.equal(chamadas, 1);
    });
  }
});
