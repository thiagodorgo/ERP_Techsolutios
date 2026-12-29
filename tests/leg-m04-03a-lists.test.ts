import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";

// B-LEG-M04-03a (T1 e T2) — as QUATRO listas do Financeiro (A receber/A pagar em aberto, Recebidos e
// Pagos), os totais do recorte inteiro (R8) e os filtros. Cada cenário roda nas DUAS implementações do
// produto (memória e Prisma), pelo MESMO serviço: o que muda é só o repositório injetado. Assim uma
// mutação no repositório Prisma (M1, M3, M4, M5, M6, M7) mata estes testes, e não só o -db.
// Sem DATABASE_URL o ambiente Prisma não entra na lista (não é skip: o ambiente memória segue medido).
//
// Cenários de paridade (A1): financeiro-001 (a receber em aberto com filtros e total), financeiro-008
// (recebidos pela data do pagamento), financeiro-010 (a pagar em aberto) e financeiro-012 (pagos), do
// levantamento PAR do sistema antigo — regra: "período filtra pelo VENCIMENTO" nas listas de aberto,
// "período filtra pela DATA DE PAGAMENTO" nas listas de liquidado, e o total é a soma das linhas do filtro.

type Chave = string;

type TituloSemente = {
  readonly chave: Chave;
  readonly direction: "receivable" | "payable";
  readonly partyName: string;
  readonly partyKey?: Chave;
  readonly amount: number;
  readonly paid: number;
  readonly status: string;
  readonly dueCivil: string;
  readonly costCenterKey?: Chave;
  readonly financialCategoryKey?: Chave;
  readonly originCategoryKey?: Chave;
  readonly documentTypeKey?: Chave;
  readonly accountKey?: Chave;
  readonly document?: string;
  readonly deleted?: boolean;
};

type LancamentoSemente = {
  readonly chave: Chave;
  readonly titleKey?: Chave;
  readonly reversalOfKey?: Chave;
  readonly amount: number;
  readonly direction: "in" | "out";
  readonly paymentMethod: string;
  readonly occurredAt: Date;
  readonly accountKey: Chave;
  readonly deleted?: boolean;
};

// A receber: RA e RG (mesmo centro, caixa e forma — o filtro combinado do financeiro-001), RB parcialmente
// paga (aparece em aberto E em recebidos), RC quitada (fora de aberto, dentro de recebidos), RD com baixa
// ESTORNADA (volta para aberto; o lançamento e o contra-lançamento ficam FORA de recebidos), RE cancelada
// e RF excluída (fora de aberto).
const TITULOS: readonly TituloSemente[] = [
  { chave: "RA", direction: "receivable", partyName: "Cliente A", partyKey: "PARTE_A", amount: 100, paid: 0, status: "open", dueCivil: "2027-03-10", costCenterKey: "CC1", financialCategoryKey: "FC1", originCategoryKey: "OC1", documentTypeKey: "DT1", accountKey: "CX1", document: "1001" },
  { chave: "RB", direction: "receivable", partyName: "Cliente B", partyKey: "PARTE_B", amount: 200, paid: 50, status: "partially_paid", dueCivil: "2027-04-10", costCenterKey: "CC2", financialCategoryKey: "FC2", originCategoryKey: "OC2", documentTypeKey: "DT2", accountKey: "CX2", document: "1002" },
  { chave: "RG", direction: "receivable", partyName: "Ação Comércio", partyKey: "PARTE_A", amount: 70, paid: 0, status: "open", dueCivil: "2027-03-15", costCenterKey: "CC1", financialCategoryKey: "FC1", originCategoryKey: "OC1", documentTypeKey: "DT1", accountKey: "CX1", document: "1003" },
  { chave: "RC", direction: "receivable", partyName: "Cliente A", partyKey: "PARTE_A", amount: 300, paid: 300, status: "paid", dueCivil: "2027-05-10", costCenterKey: "CC3", financialCategoryKey: "FC1", originCategoryKey: "OC1", documentTypeKey: "DT1", accountKey: "CX1", document: "1004" },
  { chave: "RD", direction: "receivable", partyName: "Cliente C", partyKey: "PARTE_C", amount: 120, paid: 0, status: "open", dueCivil: "2027-06-10", costCenterKey: "CC1", financialCategoryKey: "FC1", originCategoryKey: "OC1", documentTypeKey: "DT1", accountKey: "CX1", document: "1005" },
  { chave: "RE", direction: "receivable", partyName: "Cliente D", partyKey: "PARTE_D", amount: 90, paid: 0, status: "cancelled", dueCivil: "2027-07-10", costCenterKey: "CC1", financialCategoryKey: "FC1", originCategoryKey: "OC1", documentTypeKey: "DT1", accountKey: "CX1", document: "1006" },
  { chave: "RF", direction: "receivable", partyName: "Cliente E", partyKey: "PARTE_E", amount: 60, paid: 0, status: "open", dueCivil: "2027-08-10", costCenterKey: "CC1", financialCategoryKey: "FC1", originCategoryKey: "OC1", documentTypeKey: "DT1", accountKey: "CX1", document: "1007", deleted: true },
  { chave: "QA", direction: "payable", partyName: "Fornecedor A", partyKey: "PARTE_F", amount: 150, paid: 0, status: "open", dueCivil: "2027-03-20", costCenterKey: "CC1", financialCategoryKey: "FC1", originCategoryKey: "OC1", documentTypeKey: "DT1", accountKey: "CX1", document: "2001" },
  { chave: "QB", direction: "payable", partyName: "Fornecedor B", partyKey: "PARTE_G", amount: 250, paid: 80, status: "partially_paid", dueCivil: "2027-04-20", costCenterKey: "CC2", financialCategoryKey: "FC2", originCategoryKey: "OC2", documentTypeKey: "DT2", accountKey: "CX2", document: "2002" },
  { chave: "QC", direction: "payable", partyName: "Fornecedor A", partyKey: "PARTE_F", amount: 400, paid: 400, status: "paid", dueCivil: "2027-05-20", costCenterKey: "CC1", financialCategoryKey: "FC1", originCategoryKey: "OC1", documentTypeKey: "DT1", accountKey: "CX1", document: "2003" },
];

// E3 foi estornada por E4: as duas ficam FORA de Recebidos (A3). E5 é avulso (sem título) e E6 foi
// excluído: também ficam fora. A conta de E1 (CX_E1) é DIFERENTE da conta prevista do título (CX2) — o
// filtro account_id da lista de liquidações é o da conta onde o dinheiro andou.
const LANCAMENTOS: readonly LancamentoSemente[] = [
  { chave: "E1", titleKey: "RB", amount: 50, direction: "in", paymentMethod: "pix", occurredAt: new Date("2027-04-01T15:00:00.000Z"), accountKey: "CX_E1" },
  { chave: "E2", titleKey: "RC", amount: 300, direction: "in", paymentMethod: "boleto", occurredAt: new Date("2027-05-01T15:00:00.000Z"), accountKey: "CX1" },
  { chave: "E3", titleKey: "RD", amount: 120, direction: "in", paymentMethod: "cash", occurredAt: new Date("2027-06-01T15:00:00.000Z"), accountKey: "CX1" },
  { chave: "E4", titleKey: "RD", reversalOfKey: "E3", amount: 120, direction: "out", paymentMethod: "cash", occurredAt: new Date("2027-06-02T15:00:00.000Z"), accountKey: "CX1" },
  { chave: "E5", amount: 25, direction: "in", paymentMethod: "cash", occurredAt: new Date("2027-04-05T15:00:00.000Z"), accountKey: "CX1" },
  { chave: "E6", titleKey: "RA", amount: 10, direction: "in", paymentMethod: "pix", occurredAt: new Date("2027-03-11T15:00:00.000Z"), accountKey: "CX1", deleted: true },
  { chave: "F1", titleKey: "QB", amount: 80, direction: "out", paymentMethod: "transfer", occurredAt: new Date("2027-04-02T15:00:00.000Z"), accountKey: "CX_E2" },
  { chave: "F2", titleKey: "QC", amount: 400, direction: "out", paymentMethod: "pix", occurredAt: new Date("2027-05-02T15:00:00.000Z"), accountKey: "CX1" },
];
type Ator = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly Permission[];
  readonly deniedPermissions?: readonly Permission[];
};

type LinhaTitulo = { readonly id: string; readonly direction: string; readonly partyName: string; readonly amount: number; readonly paidAmount: number; readonly status: string };
type ResultadoTitulos = {
  readonly items: readonly LinhaTitulo[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly aggregate?: { readonly count: number; readonly amountCents: number; readonly paidCents: number; readonly balanceCents: number };
};
type LinhaLiquidacao = { readonly entryId: string; readonly titleId: string; readonly amountCents: number; readonly paymentMethod: string; readonly accountId: string; readonly partyName: string };
type ResultadoLiquidacoes = {
  readonly items: readonly LinhaLiquidacao[];
  readonly aggregate: { readonly count: number; readonly amountCents: number };
  readonly limit: number;
  readonly offset: number;
};

type Ambiente = {
  readonly nome: string;
  readonly tenantId: string;
  readonly ids: Readonly<Record<Chave, string>>;
  readonly listarTitulos: (query: Record<string, unknown>, personal?: boolean) => Promise<ResultadoTitulos>;
  readonly listarLiquidacoes: (query: Record<string, unknown>, personal?: boolean) => Promise<ResultadoLiquidacoes>;
  readonly fechar: () => Promise<void>;
};

const CHAVES_FIXAS = ["CC1", "CC2", "CC3", "FC1", "FC2", "OC1", "OC2", "DT1", "DT2", "CX1", "CX2", "CX_E1", "CX_E2", "PARTE_A", "PARTE_B", "PARTE_C", "PARTE_D", "PARTE_E", "PARTE_F", "PARTE_G"] as const;

function atorDe(tenantId: string, permissions: readonly Permission[] = ["financial_titles:read", "financial_entries:read", "parties:read_personal"]): Ator {
  return { tenantId, userId: randomUUID(), roles: ["finance"], permissions };
}

function withPersonal(actor: Ator, personal: boolean): Ator {
  return personal ? actor : { ...actor, permissions: actor.permissions.filter((permission) => permission !== "parties:read_personal") };
}

// Meia-noite BR-local da data civil: é assim que o produto ancora um vencimento só-data.
function ancoraCivil(civil: string): Date {
  return new Date(`${civil}T00:00:00-03:00`);
}

function assertTitulo(ambiente: Ambiente, resultado: ResultadoTitulos, chaves: readonly Chave[], mensagem: string): void {
  const esperados = chaves.map((chave) => ambiente.ids[chave]!).sort();
  assert.deepEqual(resultado.items.map((item) => item.id).sort(), esperados, `${mensagem} — linhas`);
}

function assertAggregate(
  aggregate: ResultadoTitulos["aggregate"],
  esperado: { readonly count: number; readonly amountCents: number; readonly paidCents: number; readonly balanceCents: number },
  mensagem: string,
): void {
  assert.notEqual(aggregate, undefined, `${mensagem} — a resposta com view traz aggregate`);
  assert.deepEqual(aggregate, esperado, `${mensagem} — aggregate`);
}

function assertLiquidAggregate(
  aggregate: { readonly count: number; readonly amountCents: number },
  esperado: { readonly count: number; readonly amountCents: number },
  mensagem: string,
): void {
  assert.deepEqual(aggregate, esperado, `${mensagem} — aggregate`);
}

async function ambientes(): Promise<Ambiente[]> {
  const lista = [await ambienteMemoria()];
  const connectionString = process.env.DATABASE_URL;
  if (typeof connectionString === "string" && connectionString.trim() !== "") {
    lista.push(await ambientePrisma(connectionString));
  }
  return lista;
}

async function comAmbientes(work: (ambiente: Ambiente) => Promise<void>): Promise<void> {
  const lista = await ambientes();
  assert.ok(lista.length >= 1, "nenhum ambiente disponível");
  for (const ambiente of lista) {
    try {
      await work(ambiente);
    } finally {
      await ambiente.fechar();
    }
  }
}

async function ambienteMemoria(): Promise<Ambiente> {
  process.env.LOG_LEVEL = "silent";
  const [titulos, lancamentos, liquidacoes] = await Promise.all([
    import("../src/modules/financial-titles/financial-title.service.js"),
    import("../src/modules/financial-entries/financial-entry.service.js"),
    import("../src/modules/financial-entries/financial-settlement.service.js"),
  ]);

  titulos.resetFinancialTitleRuntimeForTests();
  lancamentos.resetFinancialEntryRuntimeForTests();
  liquidacoes.resetFinancialSettlementRuntimeForTests();

  const tenantId = randomUUID();
  const ids: Record<Chave, string> = {};
  for (const chave of CHAVES_FIXAS) ids[chave] = randomUUID();

  const repoTitulos = titulos.getMemoryFinancialTitleRepositoryForTests();
  const repoLancamentos = lancamentos.getMemoryFinancialEntryRepositoryForTests();
  const criados: Record<Chave, string> = {};
  for (const semente of TITULOS) {
    const criado = await repoTitulos.create({
      tenantId,
      direction: semente.direction,
      partyType: semente.direction === "receivable" ? "customer" : "supplier",
      partyId: semente.partyKey ? ids[semente.partyKey] : undefined,
      partyName: semente.partyName,
      document: semente.document,
      amount: semente.amount,
      currency: "BRL",
      issueDate: ancoraCivil(semente.dueCivil),
      dueDate: ancoraCivil(semente.dueCivil),
      status: semente.status,
      competencia: semente.dueCivil.slice(0, 7),
      costCenterId: semente.costCenterKey ? ids[semente.costCenterKey] : undefined,
      financialCategoryId: semente.financialCategoryKey ? ids[semente.financialCategoryKey] : undefined,
      originCategoryId: semente.originCategoryKey ? ids[semente.originCategoryKey] : undefined,
      documentTypeId: semente.documentTypeKey ? ids[semente.documentTypeKey] : undefined,
      accountId: semente.accountKey ? ids[semente.accountKey] : undefined,
    });
    criados[semente.chave] = criado.id;
    if (semente.paid > 0) {
      await repoTitulos.applyPaymentGuarded({ tenantId, financialTitleId: criado.id, amount: semente.paid });
    }
    if (semente.deleted) {
      await repoTitulos.softDelete(tenantId, criado.id);
    }
  }
  for (const semente of LANCAMENTOS) {
    const criado = await repoLancamentos.create({
      tenantId,
      accountId: ids[semente.accountKey]!,
      titleId: semente.titleKey ? criados[semente.titleKey] : undefined,
      direction: semente.direction,
      amount: semente.amount,
      currency: "BRL",
      paymentMethod: semente.paymentMethod,
      occurredAt: semente.occurredAt,
      competencia: "2027-04",
      reversalOf: semente.reversalOfKey ? criados[semente.reversalOfKey] : undefined,
    });
    criados[semente.chave] = criado.id;
    if (semente.deleted) {
      await repoLancamentos.softDelete(tenantId, criado.id);
    }
  }

  const servicoTitulos = titulos.createMemoryFinancialTitleService();
  const servicoLiquidacoes = liquidacoes.createMemoryFinancialSettlementService();
  const ator = atorDe(tenantId);
  const idsPublicos: Record<Chave, string> = { ...ids, ...criados };

  return {
    nome: "memoria",
    tenantId,
    ids: idsPublicos,
    listarTitulos: async (query, personal = true) => (await servicoTitulos.list(withPersonal(ator, personal), query)) as unknown as ResultadoTitulos,
    listarLiquidacoes: async (query, personal = true) => (await servicoLiquidacoes.list(withPersonal(ator, personal), query)) as unknown as ResultadoLiquidacoes,
    fechar: async () => {
      titulos.resetFinancialTitleRuntimeForTests();
      lancamentos.resetFinancialEntryRuntimeForTests();
      liquidacoes.resetFinancialSettlementRuntimeForTests();
    },
  };
}
async function ambientePrisma(connectionString: string): Promise<Ambiente> {
  process.env.LOG_LEVEL = "silent";
  const [conexao, rls, tituloModulo, tituloPrisma, liquidacaoModulo, liquidacaoPrisma, tempo] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-titles/financial-title.service.js"),
    import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
    import("../src/modules/financial-entries/financial-settlement.service.js"),
    import("../src/modules/financial-entries/financial-settlement-prisma.repository.js"),
    import("../src/config/business-time.js"),
  ]);

  const client = conexao.createPrismaClient(connectionString);
  const marca = `m0403a-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await client.tenant.create({ data: { name: `Organização M04 03a ${marca}`, slug: `m0403a-${marca}`, modules: ["dashboard", "finance"] } });
  const tenantId = tenant.id;
  const ids: Record<Chave, string> = {};

  try {
    for (const chave of CHAVES_FIXAS) ids[chave] = randomUUID();
    await rls.withTenantRls(client, tenantId, async (tx) => {
      for (const chave of ["CX1", "CX2", "CX_E1", "CX_E2"]) {
        await tx.financialAccount.create({ data: { id: ids[chave]!, tenant_id: tenantId, name: `Caixa ${chave} ${marca}` } });
      }
      for (const chave of ["CC1", "CC2", "CC3"]) {
        await tx.costCenter.create({ data: { id: ids[chave]!, tenant_id: tenantId, name: `Centro ${chave} ${marca}` } });
      }
      await tx.financialCategory.create({ data: { id: ids.FC1, tenant_id: tenantId, kind: "HISTORICO", name: `Historico FC1 ${marca}` } });
      await tx.financialCategory.create({ data: { id: ids.FC2, tenant_id: tenantId, kind: "HISTORICO", name: `Historico FC2 ${marca}` } });
      await tx.financialCategory.create({ data: { id: ids.OC1, tenant_id: tenantId, kind: "ORIGEM", name: `Origem OC1 ${marca}` } });
      await tx.financialCategory.create({ data: { id: ids.OC2, tenant_id: tenantId, kind: "ORIGEM", name: `Origem OC2 ${marca}` } });
      await tx.documentType.create({ data: { id: ids.DT1, tenant_id: tenantId, name: `Forma DT1 ${marca}`, short_name: `DT1${marca.slice(-5)}`, payment_method: "pix" } });
      await tx.documentType.create({ data: { id: ids.DT2, tenant_id: tenantId, name: `Forma DT2 ${marca}`, short_name: `DT2${marca.slice(-5)}`, payment_method: "boleto" } });
    });

    const criados: Record<Chave, string> = {};
    for (const semente of TITULOS) {
      const devido = ancoraCivil(semente.dueCivil);
      const titulo = await rls.withTenantRls(client, tenantId, (tx) =>
        tx.financialTitle.create({
          data: {
            tenant_id: tenantId,
            direction: semente.direction,
            party_type: semente.direction === "receivable" ? "customer" : "supplier",
            party_id: semente.partyKey ? ids[semente.partyKey]! : null,
            party_name: semente.partyName,
            document: semente.document ?? null,
            amount: semente.amount,
            currency: "BRL",
            issue_date: devido,
            due_date: devido,
            paid_amount: semente.paid,
            status: semente.status,
            competencia: tempo.deriveCompetencia(devido),
            cost_center_id: semente.costCenterKey ? ids[semente.costCenterKey]! : null,
            financial_category_id: semente.financialCategoryKey ? ids[semente.financialCategoryKey]! : null,
            origin_category_id: semente.originCategoryKey ? ids[semente.originCategoryKey]! : null,
            document_type_id: semente.documentTypeKey ? ids[semente.documentTypeKey]! : null,
            account_id: semente.accountKey ? ids[semente.accountKey]! : null,
            deleted_at: semente.deleted ? new Date() : null,
          },
        }),
      );
      criados[semente.chave] = titulo.id;
    }
    for (const semente of LANCAMENTOS) {
      const lancamento = await rls.withTenantRls(client, tenantId, (tx) =>
        tx.financialEntry.create({
          data: {
            tenant_id: tenantId,
            account_id: ids[semente.accountKey]!,
            title_id: semente.titleKey ? criados[semente.titleKey]! : null,
            direction: semente.direction,
            amount: semente.amount,
            currency: "BRL",
            payment_method: semente.paymentMethod,
            occurred_at: semente.occurredAt,
            competencia: tempo.deriveCompetencia(semente.occurredAt),
            reversal_of: semente.reversalOfKey ? criados[semente.reversalOfKey]! : null,
            deleted_at: semente.deleted ? new Date() : null,
          },
        }),
      );
      criados[semente.chave] = lancamento.id;
    }

    // O MESMO serviço do produto, só com o repositório Prisma injetado: o parse da query, o recorte de
    // lado e a agregação são o código de produção (não uma reimplementação do teste).
    const servicoTitulos = new tituloModulo.FinancialTitleService(
      await tituloPrisma.createPrismaFinancialTitleRepository(),
      tituloModulo.getMemoryFinancialPeriodCloseRepositoryForTests(),
      async () => true,
    );
    const servicoLiquidacoes = new liquidacaoModulo.FinancialSettlementService(await liquidacaoPrisma.createPrismaFinancialSettlementRepository());
    const ator = atorDe(tenantId);
    const idsPublicos: Record<Chave, string> = { ...ids, ...criados };

    return {
      nome: "prisma",
      tenantId,
      ids: idsPublicos,
      listarTitulos: async (query, personal = true) => (await servicoTitulos.list(withPersonal(ator, personal), query)) as unknown as ResultadoTitulos,
      listarLiquidacoes: async (query, personal = true) => (await servicoLiquidacoes.list(withPersonal(ator, personal), query)) as unknown as ResultadoLiquidacoes,
      fechar: async () => {
        await client.$executeRawUnsafe("delete from financial_entries where tenant_id=$1::uuid", tenantId);
        await client.$executeRawUnsafe("delete from financial_title_changes where tenant_id=$1::uuid", tenantId);
        await client.$executeRawUnsafe("delete from financial_titles where tenant_id=$1::uuid", tenantId);
        await client.$executeRawUnsafe("delete from financial_accounts where tenant_id=$1::uuid", tenantId);
        await client.$executeRawUnsafe("delete from cost_centers where tenant_id=$1::uuid", tenantId);
        await client.$executeRawUnsafe("delete from financial_categories where tenant_id=$1::uuid", tenantId);
        await client.$executeRawUnsafe("delete from document_types where tenant_id=$1::uuid", tenantId);
        await client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
        await client.$disconnect();
      },
    };
  } catch (error) {
    await client.$disconnect();
    throw error;
  }
}
test("T1: as quatro listas contra os cenários de paridade (financeiro-001, 008, 010 e 012)", async () => {
  await comAmbientes(async (ambiente) => {
    // financeiro-001 — A receber em aberto: RA, RB (parcial), RG e RD (baixa estornada voltou a abrir).
    // RC está quitada, RE cancelada e RF excluída: as três fora.
    const receber = await ambiente.listarTitulos({ view: "receivable_open" });
    assertTitulo(ambiente, receber, ["RA", "RB", "RG", "RD"], `${ambiente.nome}: receivable_open`);
    assertAggregate(receber.aggregate, { count: 4, amountCents: 49000, paidCents: 5000, balanceCents: 44000 }, `${ambiente.nome}: receivable_open`);
    assert.equal(receber.total, 4, `${ambiente.nome}: total da lista a receber`);

    // financeiro-010 — A pagar em aberto: QA e QB (parcial); QC quitada fora.
    const pagar = await ambiente.listarTitulos({ view: "payable_open" });
    assertTitulo(ambiente, pagar, ["QA", "QB"], `${ambiente.nome}: payable_open`);
    assertAggregate(pagar.aggregate, { count: 2, amountCents: 40000, paidCents: 8000, balanceCents: 32000 }, `${ambiente.nome}: payable_open`);

    // financeiro-008 — Recebidos: E1 (parcial de RB) e E2 (quitação de RC). E3 tem estorno ativo e E4 é
    // contra-lançamento: os dois fora. E5 é avulso e E6 foi excluído: fora também.
    const recebidos = await ambiente.listarLiquidacoes({ view: "received" });
    assert.deepEqual(
      recebidos.items.map((item) => item.entryId).sort(),
      [ambiente.ids.E1!, ambiente.ids.E2!].sort(),
      `${ambiente.nome}: received — estornado, contra-lançamento, avulso e excluído ficam fora`,
    );
    assertLiquidAggregate(recebidos.aggregate, { count: 2, amountCents: 35000 }, `${ambiente.nome}: received`);

    // financeiro-012 — Pagos: F1 (parcial de QB) e F2 (quitação de QC).
    const pagos = await ambiente.listarLiquidacoes({ view: "paid" });
    assert.deepEqual(
      pagos.items.map((item) => item.entryId).sort(),
      [ambiente.ids.F1!, ambiente.ids.F2!].sort(),
      `${ambiente.nome}: paid`,
    );
    assertLiquidAggregate(pagos.aggregate, { count: 2, amountCents: 48000 }, `${ambiente.nome}: paid`);

    // A3 — o período das listas de liquidado é a DATA DO PAGAMENTO, não o vencimento: E2 quita o título
    // RC (vencimento 2027-05-10) mas foi recebida em 2027-05-01, então abril traz só E1.
    const recebidosAbril = await ambiente.listarLiquidacoes({ view: "received", from: "2027-04-01", to: "2027-04-30" });
    assert.deepEqual(recebidosAbril.items.map((item) => item.entryId), [ambiente.ids.E1], `${ambiente.nome}: received de abril pela data do pagamento`);
    assertLiquidAggregate(recebidosAbril.aggregate, { count: 1, amountCents: 5000 }, `${ambiente.nome}: received de abril`);

    // A3 — a parcial RB aparece nas DUAS listas (aberto e recebido) enquanto tem saldo.
    const rbAberto = receber.items.find((item) => item.id === ambiente.ids.RB);
    assert.equal(rbAberto?.status, "partially_paid", `${ambiente.nome}: a parcial segue em aberto`);
    assert.ok(recebidos.items.some((item) => item.titleId === ambiente.ids.RB), `${ambiente.nome}: a parcial também está em recebidos`);

    // A3 — o título com baixa estornada (RD) voltou para aberto e não aparece em recebidos.
    assert.ok(receber.items.some((item) => item.id === ambiente.ids.RD), `${ambiente.nome}: RD volta para aberto depois do estorno`);
    assert.ok(!recebidos.items.some((item) => item.titleId === ambiente.ids.RD), `${ambiente.nome}: RD não está em recebidos`);

    // R9 — o período da lista de aberto é o VENCIMENTO: março/2027 tem RA (dia 10) e RG (dia 15).
    const marco = await ambiente.listarTitulos({ view: "receivable_open", from: "2027-03-01", to: "2027-03-31" });
    assertTitulo(ambiente, marco, ["RA", "RG"], `${ambiente.nome}: receivable_open de março pelo vencimento`);
    assertAggregate(marco.aggregate, { count: 2, amountCents: 17000, paidCents: 0, balanceCents: 17000 }, `${ambiente.nome}: receivable_open de março`);

    // Ordem das listas: aberto por vencimento crescente; liquidado por data do pagamento decrescente.
    assert.deepEqual(receber.items.map((item) => item.id), [ambiente.ids.RA, ambiente.ids.RG, ambiente.ids.RB, ambiente.ids.RD], `${ambiente.nome}: aberto em ordem de vencimento`);
    assert.deepEqual(recebidos.items.map((item) => item.entryId), [ambiente.ids.E2, ambiente.ids.E1], `${ambiente.nome}: recebidos do mais novo para o mais velho`);
  });
});

test("T2: cada filtro sozinho e combinado afeta linhas e total do mesmo jeito; vazio devolve zeros", async () => {
  await comAmbientes(async (ambiente) => {
    type Caso = { readonly nome: string; readonly query: Record<string, unknown>; readonly chaves: readonly Chave[]; readonly aggregate: { count: number; amountCents: number; paidCents: number; balanceCents: number } };
    const casos: readonly Caso[] = [
      { nome: "party_id", query: { view: "receivable_open", party_id: ambiente.ids.PARTE_A }, chaves: ["RA", "RG"], aggregate: { count: 2, amountCents: 17000, paidCents: 0, balanceCents: 17000 } },
      { nome: "party_name sem acento", query: { view: "receivable_open", party_name: "acao" }, chaves: ["RG"], aggregate: { count: 1, amountCents: 7000, paidCents: 0, balanceCents: 7000 } },
      { nome: "party_name em maiúsculas", query: { view: "receivable_open", party_name: "CLIENTE B" }, chaves: ["RB"], aggregate: { count: 1, amountCents: 20000, paidCents: 5000, balanceCents: 15000 } },
      { nome: "document_type_id", query: { view: "receivable_open", document_type_id: ambiente.ids.DT2 }, chaves: ["RB"], aggregate: { count: 1, amountCents: 20000, paidCents: 5000, balanceCents: 15000 } },
      { nome: "financial_category_id", query: { view: "receivable_open", financial_category_id: ambiente.ids.FC2 }, chaves: ["RB"], aggregate: { count: 1, amountCents: 20000, paidCents: 5000, balanceCents: 15000 } },
      { nome: "cost_center_id", query: { view: "receivable_open", cost_center_id: ambiente.ids.CC2 }, chaves: ["RB"], aggregate: { count: 1, amountCents: 20000, paidCents: 5000, balanceCents: 15000 } },
      { nome: "origin_category_id", query: { view: "receivable_open", origin_category_id: ambiente.ids.OC2 }, chaves: ["RB"], aggregate: { count: 1, amountCents: 20000, paidCents: 5000, balanceCents: 15000 } },
      { nome: "account_id", query: { view: "receivable_open", account_id: ambiente.ids.CX2 }, chaves: ["RB"], aggregate: { count: 1, amountCents: 20000, paidCents: 5000, balanceCents: 15000 } },
      { nome: "search por documento", query: { view: "receivable_open", search: "1003" }, chaves: ["RG"], aggregate: { count: 1, amountCents: 7000, paidCents: 0, balanceCents: 7000 } },
      { nome: "search por nome", query: { view: "receivable_open", search: "cliente" }, chaves: ["RA", "RB", "RD"], aggregate: { count: 3, amountCents: 42000, paidCents: 5000, balanceCents: 37000 } },
      { nome: "combinado (financeiro-001)", query: { view: "receivable_open", party_id: ambiente.ids.PARTE_A, cost_center_id: ambiente.ids.CC1, account_id: ambiente.ids.CX1, from: "2027-03-01", to: "2027-03-31" }, chaves: ["RA", "RG"], aggregate: { count: 2, amountCents: 17000, paidCents: 0, balanceCents: 17000 } },
      { nome: "a pagar combinado (financeiro-010)", query: { view: "payable_open", party_id: ambiente.ids.PARTE_G, cost_center_id: ambiente.ids.CC2, from: "2027-04-01", to: "2027-04-30" }, chaves: ["QB"], aggregate: { count: 1, amountCents: 25000, paidCents: 8000, balanceCents: 17000 } },
    ];

    for (const caso of casos) {
      const resultado = await ambiente.listarTitulos(caso.query);
      assertTitulo(ambiente, resultado, caso.chaves, `${ambiente.nome}: filtro ${caso.nome}`);
      assertAggregate(resultado.aggregate, caso.aggregate, `${ambiente.nome}: filtro ${caso.nome}`);
      assert.equal(resultado.total, caso.aggregate.count, `${ambiente.nome}: filtro ${caso.nome} — total`);
    }

    const nomeOculto = await ambiente.listarTitulos({ view: "receivable_open", search: "cliente" }, false);
    assertTitulo(ambiente, nomeOculto, [], "busca restrita não casa com o nome");
    assertAggregate(nomeOculto.aggregate, { count: 0, amountCents: 0, paidCents: 0, balanceCents: 0 }, "total restrito");
    const documentoVisivel = await ambiente.listarTitulos({ view: "receivable_open", search: "1001" }, false);
    assertTitulo(ambiente, documentoVisivel, ["RA"], "documento continua pesquisável");

    const liquidoNomeOculto = await ambiente.listarLiquidacoes({ view: "received", search: "cliente" }, false);
    assert.deepEqual(liquidoNomeOculto.items, []);
    assertLiquidAggregate(liquidoNomeOculto.aggregate, { count: 0, amountCents: 0 }, "total das liquidações restritas");
    const liquidoDocumento = await ambiente.listarLiquidacoes({ view: "received", search: "1004" }, false);
    assert.deepEqual(liquidoDocumento.items.map((item) => item.entryId), [ambiente.ids.E2]);

    // R8 — o total é o recorte INTEIRO, calculado antes de limit/offset: limit=1 devolve uma linha e o
    // aggregate das quatro abertas.
    const paginado = await ambiente.listarTitulos({ view: "receivable_open", limit: 1 });
    assert.equal(paginado.items.length, 1, `${ambiente.nome}: limit=1 devolve uma linha`);
    assert.equal(paginado.total, 4, `${ambiente.nome}: limit não muda o total`);
    assertAggregate(paginado.aggregate, { count: 4, amountCents: 49000, paidCents: 5000, balanceCents: 44000 }, `${ambiente.nome}: limit não muda o aggregate`);

    const segundaPagina = await ambiente.listarTitulos({ view: "receivable_open", limit: 1, offset: 1 });
    assert.equal(segundaPagina.items.length, 1, `${ambiente.nome}: offset devolve a linha seguinte`);
    assertAggregate(segundaPagina.aggregate, { count: 4, amountCents: 49000, paidCents: 5000, balanceCents: 44000 }, `${ambiente.nome}: offset não muda o aggregate`);
    assert.notDeepEqual(segundaPagina.items.map((item) => item.id), paginado.items.map((item) => item.id), `${ambiente.nome}: páginas diferentes`);

    // Recorte vazio devolve zeros (R8).
    const vazio = await ambiente.listarTitulos({ view: "receivable_open", party_id: randomUUID() });
    assert.deepEqual(vazio.items, [], `${ambiente.nome}: recorte vazio`);
    assert.equal(vazio.total, 0, `${ambiente.nome}: recorte vazio — total`);
    assertAggregate(vazio.aggregate, { count: 0, amountCents: 0, paidCents: 0, balanceCents: 0 }, `${ambiente.nome}: recorte vazio`);

    // Filtros das liquidações: payment_method (forma REALIZADA, do lançamento) e account_id (a conta onde
    // o dinheiro andou — em E1 é diferente da conta prevista do título).
    const porForma = await ambiente.listarLiquidacoes({ view: "received", payment_method: "boleto" });
    assert.deepEqual(porForma.items.map((item) => item.entryId), [ambiente.ids.E2], `${ambiente.nome}: received por payment_method`);
    assertLiquidAggregate(porForma.aggregate, { count: 1, amountCents: 30000 }, `${ambiente.nome}: received por payment_method`);

    const porConta = await ambiente.listarLiquidacoes({ view: "received", account_id: ambiente.ids.CX_E1 });
    assert.deepEqual(porConta.items.map((item) => item.entryId), [ambiente.ids.E1], `${ambiente.nome}: received pela conta do lançamento`);
    const contaPrevista = await ambiente.listarLiquidacoes({ view: "received", account_id: ambiente.ids.CX2 });
    assert.deepEqual(contaPrevista.items, [], `${ambiente.nome}: a conta prevista do título não é o filtro da liquidação`);

    const porPessoa = await ambiente.listarLiquidacoes({ view: "received", party_id: ambiente.ids.PARTE_B });
    assert.deepEqual(porPessoa.items.map((item) => item.entryId), [ambiente.ids.E1], `${ambiente.nome}: received por party_id do título`);
    const porNome = await ambiente.listarLiquidacoes({ view: "received", party_name: "cliente a" });
    assert.deepEqual(porNome.items.map((item) => item.entryId), [ambiente.ids.E2], `${ambiente.nome}: received por party_name normalizado`);
    const porBusca = await ambiente.listarLiquidacoes({ view: "paid", search: "2003" });
    assert.deepEqual(porBusca.items.map((item) => item.entryId), [ambiente.ids.F2], `${ambiente.nome}: paid por search no documento do título`);

    const pagosPorForma = await ambiente.listarLiquidacoes({ view: "paid", payment_method: "transfer" });
    assert.deepEqual(pagosPorForma.items.map((item) => item.entryId), [ambiente.ids.F1], `${ambiente.nome}: paid por payment_method`);
    assertLiquidAggregate(pagosPorForma.aggregate, { count: 1, amountCents: 8000 }, `${ambiente.nome}: paid por payment_method`);

    const liquidacaoVazia = await ambiente.listarLiquidacoes({ view: "received", payment_method: "check" });
    assert.deepEqual(liquidacaoVazia.items, [], `${ambiente.nome}: liquidações vazias`);
    assertLiquidAggregate(liquidacaoVazia.aggregate, { count: 0, amountCents: 0 }, `${ambiente.nome}: liquidações vazias — aggregate`);
  });
});