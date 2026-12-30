import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createApp } from "../src/app.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { buildReportExport, registerQueriedFinancialSpec } from "../src/modules/reports/report.export.js";
import { ExportJobStore, type ExportExecutor } from "../src/modules/reports/report.export-jobs.js";
import { InMemoryReportRepository, PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { buildFinancialReportSpec, ReportService, SYNC_EXPORT_LIMIT, resetReportRuntimeForTests, getMemoryReportRepositoryForTests } from "../src/modules/reports/report.service.js";
import { FINANCIAL_VIEW_PROFILES, type FinancialReportFilters, type FinancialReportRow, type ReportActor } from "../src/modules/reports/report.types.js";
import { ReportError } from "../src/modules/reports/report.types.js";
import { parseFinancialReportFilters } from "../src/modules/reports/report.validators.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "33333333-3333-4333-8333-333333333333";
const BRANCH_A = "44444444-4444-4444-8444-444444444444";
const BRANCH_B = "55555555-5555-4555-8555-555555555555";
const YARD_A = "99999999-9999-4999-8999-999999999999";
const YARD_B = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AUTHORITY_A = "77777777-7777-4777-8777-777777777777";
const TEAM_A = "88888888-8888-4888-8888-888888888888";

const filters: FinancialReportFilters = { view: "receivable_open", dateType: "due" };
const actor: ReportActor = {
  tenantId: TENANT_A,
  userId: USER_A,
  roles: ["manager"],
  permissions: ["reports:read", "reports:money:read", "reports:export"],
  explicitPermissions: true,
};

function row(id: string, amount: string): FinancialReportRow {
  return {
    id,
    direction: "receivable",
    status: "open",
    partyName: `Cliente ${id}`,
    document: `DOC-${id}`,
    category: "Serviços",
    description: "Atendimento",
    installment: "1/2",
    documentType: "Boleto",
    history: "Serviços de remoção",
    costCenter: "Operação",
    origin: "Ordem de serviço",
    account: "Caixa principal",
    amount,
    paidAmount: "0.00",
    currency: "BRL",
    issueDate: new Date("2026-11-01T00:00:00.000Z"),
    dueDate: new Date("2026-11-30T00:00:00.000Z"),
    paymentDate: null,
  };
}

const organizationWideScope = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
function specFor(value: FinancialReportFilters = filters) { const spec = buildFinancialReportSpec(actor, value, organizationWideScope); registerQueriedFinancialSpec(spec); return spec; }

class ManualExecutor implements ExportExecutor {
  private readonly tasks: (() => Promise<void>)[] = [];
  schedule(task: () => Promise<void>): void { this.tasks.push(task); }
  async runAll(): Promise<void> { for (const task of this.tasks.splice(0)) await task(); }
}

test("catálogo separa leitura financeira e exportação por papel", () => {
  assert.ok(ROLE_PERMISSIONS.manager.includes("reports:money:read"));
  assert.ok(ROLE_PERMISSIONS.manager.includes("reports:export"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("reports:money:read"));
  assert.ok(ROLE_PERMISSIONS.finance.includes("reports:export"));
  assert.ok(ROLE_PERMISSIONS.auditor.includes("reports:money:read"));
  assert.ok(!ROLE_PERMISSIONS.auditor.includes("reports:export"));
  assert.ok(!ROLE_PERMISSIONS.technician.includes("reports:money:read"));
  assert.ok(!ROLE_PERMISSIONS.field_dispatcher.includes("reports:money:read"));
});

test("T-01 filtros financeiros completos normalizam UUIDs, busca e rejeitam tenant do cliente", () => {
  const parsed = parseFinancialReportFilters({
    view: "payable_paid", from: "2026-11-01", to: "2026-11-30", party_id: USER_A,
    document_type_id: BRANCH_A, financial_category_id: BRANCH_B, cost_center_id: TENANT_A,
    origin_category_id: TENANT_B, account_id: AUTHORITY_A, uop_id: TEAM_A,
    profile_id: AUTHORITY_A, search: "  fornecedor  ",
  });
  assert.equal(parsed.dateType, "payment"); assert.equal(parsed.search, "fornecedor");
  assert.equal(parsed.toExclusive?.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.throws(() => parseFinancialReportFilters({ view: "receivable_open", tenant_id: TENANT_B }), /filtros/i);
  assert.throws(() => parseFinancialReportFilters({ view: "receivable_paid", date_type: "due" }), /filtros/i);
});

test("T-02/T-16 quatro perfis reproduzem literalmente o fixture independente", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/leg-m13-01-financial-legacy-contract.json", import.meta.url), "utf8")) as Record<string, { title: string; columns: string[]; totalField: string; dateField: string }>;
  for (const [view, expected] of Object.entries(fixture)) {
    const profile = FINANCIAL_VIEW_PROFILES[view as keyof typeof FINANCIAL_VIEW_PROFILES];
    assert.equal(profile.title, expected.title); assert.deepEqual(profile.columns.map((column) => column.label), expected.columns); assert.equal(profile.totalField, expected.totalField); assert.equal(profile.dateField, expected.dateField);
  }
});

test("repositório em memória isola organizações e calcula totais no servidor", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [row("a", "10.25"), row("b", "20.75")]);
  repository.setRows(TENANT_B, [row("foreign", "999.00")]);
  const result = await new ReportService(repository).listFinancialTitles(actor, filters, { limit: 50, offset: 0 });
  assert.deepEqual(result.items.map((item) => item.id), ["b", "a"]);
  assert.equal(result.total, 2);
  assert.equal(result.totalAmount, "31.00");
});

test("T-04 centavos adversariais fecham sem ponto flutuante", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [row("a", "0.10"), row("b", "0.20"), row("c", "90071992547409.91")]);
  const result = await new ReportService(repository).listFinancialTitles(actor, filters, { limit: 10, offset: 0 });
  assert.equal(result.totalAmount, "90071992547410.21");
  assert.match(buildReportExport("csv", specFor(), result.items).body.toString("utf8"), /90071992547410\.21/);
});

test("T-03/T-10 exportação usa uma única spec, ordem estável e total global independente da página", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [row("b", "20.00"), row("a", "10.00"), row("c", "30.00")]);
  const page = await new ReportService(repository).listFinancialTitles(actor, filters, { limit: 1, offset: 1 });
  assert.equal(page.items.length, 1); assert.equal(page.total, 3); assert.equal(page.totalAmount, "60.00");
  repository.financialQueries.length = 0;
  const exported = await new ReportService(repository).requestExport(actor, filters, "csv");
  assert.equal(exported.status, 200);
  assert.equal(page.items[0]!.partyName, "C. B.");
  assert.doesNotMatch(exported.file.body.toString("utf8"), /Cliente [abc]/);
  assert.ok(repository.financialQueries.length >= 2);
  assert.ok(repository.financialQueries.every((query) => query.spec === repository.financialQueries[0]!.spec));
});

test("escopo persistido limita a consulta e filtro fora do escopo falha fechado", async () => {
  const repository = new InMemoryReportRepository();
  const service = new ReportService(repository, {
    async listByUserForTenant() { return [{ scope_type: "BRANCH", branch_id: BRANCH_A }]; },
  });
  await service.listFinancialTitles(actor, filters, { limit: 10, offset: 0 });
  assert.deepEqual(repository.lastQuery?.allowedBranchIds, [BRANCH_A]);
  await assert.rejects(
    service.listFinancialTitles(actor, { ...filters, branchId: BRANCH_B }, { limit: 10, offset: 0 }),
    (error: unknown) => error instanceof ReportError && error.statusCode === 403 && error.reason === "scope_forbidden",
  );
});

test("filtros recusam período incompleto e UUID inválido", () => {
  assert.throws(() => parseFinancialReportFilters({ view: "receivable_open", from: "2026-11-01" }), /filtros/i);
  assert.throws(() => parseFinancialReportFilters({ view: "receivable_open", branch_id: "invalido" }), /filtros/i);
});

test("filtro por pagamento usa a data da baixa", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [{ ...row("paid", "15.00"), status: "paid", paidAmount: "15.00", paymentDate: new Date("2026-11-15T12:00:00.000Z") }]);
  const service = new ReportService(repository);
  const result = await service.listFinancialTitles(actor, {
    view: "receivable_paid",
    dateType: "payment",
    from: new Date("2026-11-01T00:00:00.000Z"),
    toExclusive: new Date("2026-12-01T00:00:00.000Z"),
  }, { limit: 50, offset: 0 });
  assert.deepEqual(result.items.map((item) => item.id), ["paid"]);
});

test("consulta paginada mantém limite e totais sobre massa sintética de 100 mil itens", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, Array.from({ length: 100_000 }, (_, index) => row(String(index), "1.00")));
  const startedAt = performance.now();
  const result = await new ReportService(repository).listFinancialTitles(actor, filters, { limit: 200, offset: 50_000 });
  const elapsedMs = performance.now() - startedAt;
  assert.equal(result.items.length, 200);
  assert.equal(result.total, 100_000);
  assert.equal(result.totalAmount, "100000.00");
  assert.ok(elapsedMs < 10_000, `consulta sintética levou ${elapsedMs.toFixed(0)} ms`);
});

test("T-08/T-09 exportação acima de N vira job determinístico, preserva dono e só publica após auditoria", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, Array.from({ length: 10_001 }, (_, index) => row(String(index), "1.00")));
  const executor = new ManualExecutor(); const store = new ExportJobStore(() => 1_000);
  const service = new ReportService(repository, undefined, store, executor, () => 1_000);
  const requested = await service.requestExport(actor, filters, "csv");
  assert.equal(requested.status, 202);
  if (requested.status !== 202) return;
  await assert.rejects(service.getExport({ ...actor, userId: "66666666-6666-4666-8666-666666666666" }, requested.jobId), /não foi encontrada/i);
  assert.equal((await service.getExport(actor, requested.jobId)).status, 202); assert.equal(repository.audits.length, 0);
  await executor.runAll();
  const completed = await service.getExport(actor, requested.jobId);
  assert.equal(completed.status, 200);
  if (completed.status === 200) assert.equal(completed.file.rowCount, 10_001);
  assert.equal(repository.audits.length, 1);
});

test("download financeiro do autor mantém o alcance reordenado e responde 404 quando o alcance muda", async () => {
  const grants: PersistedUserAccessScope[] = [
    { scope_type: "BRANCH", branch_id: BRANCH_A },
    { scope_type: "BRANCH", branch_id: BRANCH_B },
    { scope_type: "YARD", yard_id: YARD_A },
    { scope_type: "YARD", yard_id: YARD_B },
    { scope_type: "TEAM", team_id: TEAM_A },
    { scope_type: "AUTHORITY", jurisdiction_profile_id: AUTHORITY_A },
  ];
  let currentScope = grants;
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, Array.from({ length: 10_001 }, (_, index) => ({
    ...row(String(index), "1.00"),
    yardId: index === 0 ? YARD_B : YARD_A,
  })));
  const executor = new ManualExecutor();
  const service = new ReportService(repository, { async listByUserForTenant() { return currentScope; } }, undefined, executor);
  const requested = await service.requestExport(actor, filters, "csv");
  assert.equal(requested.status, 202);
  if (requested.status !== 202) return;

  currentScope = [...grants].reverse();
  assert.deepEqual(await service.getExport(actor, requested.jobId), requested);
  await executor.runAll();
  const completed = await service.getExport(actor, requested.jobId);
  assert.equal(completed.status, 200);
  if (completed.status === 200) assert.equal(completed.file.rowCount, 10_001);

  const notFound = {
    statusCode: 404,
    code: "REPORT_EXPORT_NOT_FOUND",
    reason: "export_not_found",
    message: "A exportação não foi encontrada.",
  };
  for (const scopeType of ["YARD", "BRANCH", "TEAM", "AUTHORITY"]) {
    const revoked = grants.find((grant) => grant.scope_type === scopeType);
    currentScope = grants.filter((grant) => grant !== revoked);
    await assert.rejects(async () => service.getExport(actor, requested.jobId), notFound, scopeType);
  }

  currentScope = [{ scope_type: "ORGANIZATION" }, ...grants];
  await assert.rejects(async () => service.getExport(actor, requested.jobId), notFound);
  currentScope = grants.filter((grant) => grant.yard_id !== YARD_B);
  const regenerated = await service.requestExport(actor, filters, "csv");
  assert.equal(regenerated.status, 200);
  if (regenerated.status === 200) assert.equal(regenerated.file.rowCount, 10_000);
});

test("T-18 falha de auditoria deixa job failed sem arquivo publicável nem conclusão falsa", async () => {
  class FailingAuditRepository extends InMemoryReportRepository {
    override async recordExport(): Promise<void> { throw new Error("audit unavailable"); }
  }
  const repository = new FailingAuditRepository(); repository.setRows(TENANT_A, Array.from({ length: 10_001 }, (_, index) => row(String(index), "1.00")));
  const executor = new ManualExecutor(); const service = new ReportService(repository, undefined, new ExportJobStore(), executor);
  const requested = await service.requestExport(actor, filters, "csv"); assert.equal(requested.status, 202);
  if (requested.status !== 202) return;
  await executor.runAll(); // NO_TIMER
  await assert.rejects(service.getExport(actor, requested.jobId), (error: unknown) => error instanceof ReportError && error.statusCode === 503);
  assert.equal(repository.audits.length, 0);
});

test("T-07 auditoria usa allowlist e nunca leva tenant externo", async () => {
  const repository = new InMemoryReportRepository(); repository.setRows(TENANT_A, [row("audit", "1.00")]);
  const result = await new ReportService(repository).requestExport(actor, filters, "csv"); assert.equal(result.status, 200);
  const metadata = repository.audits[0]?.metadata ?? {};
  assert.equal(Object.hasOwn(metadata, "tenant_id"), false);
  assert.deepEqual(Object.keys(metadata).sort(), ["authority_id", "branch_id", "date_type", "format", "from", "record_count", "report", "to_exclusive", "uop_id", "view", "yard_id"].sort());
});

test("T-08 guarda de determinismo não admite timer, retry ou skip no teste financeiro", () => {
  const source = readFileSync(new URL("./b-leg-m13-01-reports.test.ts", import.meta.url), "utf8");
  assert.ok(!source.includes("set" + "Timeout(")); assert.ok(!source.includes("." + "skip(")); assert.ok(!source.includes("re" + "try("));
});

test("CSV e XLSX contêm exatamente as linhas filtradas; exportação é auditada por ator", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [row("a", "10.25"), row("b", "20.75")]);
  const service = new ReportService(repository);
  const personal: ReportActor = { ...actor, permissions: [...actor.permissions, "parties:read_personal"] };
  const result = await service.requestExport(personal, filters, "csv");
  assert.equal(result.status, 200);
  if (result.status !== 200) return;
  const csv = result.file.body.toString("utf8");
  assert.match(csv, /Cliente a/);
  assert.match(csv, /Cliente b/);
  assert.equal(result.file.rowCount, 2);
  assert.match(csv, /TOTAL;;;;31\.00;;/);
  assert.equal(repository.audits.length, 1);
  assert.equal(repository.audits[0]?.tenantId, TENANT_A);
  assert.equal(repository.audits[0]?.actorUserId, USER_A);
  assert.equal(repository.audits[0]?.metadata.record_count, 2);
  assert.ok(!Object.hasOwn(repository.audits[0]?.metadata ?? {}, "tenant_id"));
  assert.deepEqual(Object.keys(repository.audits[0]?.metadata ?? {}).sort(), ["authority_id", "branch_id", "date_type", "format", "from", "record_count", "report", "to_exclusive", "uop_id", "view", "yard_id"].sort());

  const xlsx = buildReportExport("xlsx", specFor(), [row("a", "10.25")]);
  assert.equal(xlsx.body.subarray(0, 2).toString("ascii"), "PK");
  assert.equal(xlsx.rowCount, 1);
  const safeCsv = buildReportExport("csv", specFor(), [{ ...row("formula", "1.00"), partyName: "=HYPERLINK(1)" }]);
  assert.match(safeCsv.body.toString("utf8"), /'=HYPERLINK\(1\)/);
});

test("rotas reais exigem permissão monetária e ignoram tenant_id fornecido pelo cliente", async (t) => {
  resetReportRuntimeForTests();
  getMemoryReportRepositoryForTests().setRows(TENANT_A, [row("a", "10.25")]);
  getMemoryReportRepositoryForTests().setRows(TENANT_B, [row("foreign", "999.00")]);
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0);
  t.after(() => close(server));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const baseHeaders = { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager" };

  const denied = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open`, {
    headers: { ...baseHeaders, "x-permissions": "reports:read" },
  });
  assert.equal(denied.status, 403);

  const invalid = await fetch(`${base}/api/v1/reports/financial-titles?view=unknown`, {
    headers: { ...baseHeaders, "x-permissions": "reports:read,reports:money:read" },
  });
  assert.equal(invalid.status, 400);

  const exportDenied = await fetch(`${base}/api/v1/reports/financial-titles/export?view=receivable_open`, {
    headers: { ...baseHeaders, "x-permissions": "reports:read,reports:money:read" },
  });
  assert.equal(exportDenied.status, 403);

  const rejectedTenant = await fetch(`${base}/api/v1/reports/financial-titles?view=receivable_open&tenant_id=${TENANT_B}`, {
    headers: { ...baseHeaders, "x-permissions": "reports:read,reports:money:read" },
  });
  assert.equal(rejectedTenant.status, 400);
});

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
test("T-21 export paginado mantém a confirmação e a contagem da primeira página", async () => {
  const importedId = "importado";
  const amounts = (value: string) => ({ toFixed: () => value });
  const ledger = [importedId, ...Array.from({ length: 2_001 }, (_, index) => `nativo-${index}`)]
    .map((id) => ({ id, party_name: id, direction: "receivable", status: "open",
      amount: amounts(id === importedId ? "7.00" : "1.00"), paid_amount: amounts("0.00"),
      due_date: new Date("2026-11-30"), financial_entries: [] }));
  let confirmed = false;
  const client = {
    async $transaction<T>(work: (tx: unknown) => Promise<T>, options?: { isolationLevel: string }) {
      // Cada transação enxerga o estado de confirmação da sua versão do razão.
      const confirmedAtStart = confirmed;
      const selected = (where: { AND?: unknown[] }) => {
        const ids = (where.AND?.[1] as { id?: { in?: string[]; notIn?: string[] } } | undefined)?.id;
        return ledger.filter(({ id }) => ids?.in ? ids.in.includes(id) : !ids?.notIn?.includes(id));
      };
      return work({
        $executeRaw: async () => 0,
        $queryRaw: async () => (options?.isolationLevel === "RepeatableRead" ? confirmedAtStart : confirmed)
          ? [] : [{ id: importedId }],
        financialTitle: {
          findMany: async ({ where, skip, take }: { where: { AND?: unknown[] }; skip: number; take: number }) => {
            const page = selected(where).slice(skip, skip + take);
            if (skip === 0 && take === 2_000) confirmed = true;
            return page;
          },
          count: async ({ where }: { where: { AND?: unknown[] } }) => selected(where).length,
          groupBy: async () => [{ currency: "BRL", _sum: { amount: null, paid_amount: null } }],
        },
        auditLog: { create: async () => ({}) },
      });
    },
  };
  const service = new ReportService(new PrismaReportRepository(client as unknown as PrismaClient));
  const personal: ReportActor = { ...actor, permissions: [...actor.permissions, "parties:read_personal"] };
  const result = await service.requestExport(personal, filters, "csv");
  assert.ok(result.status === 200);
  assert.equal(confirmed, true);
  const csv = result.file.body.toString("utf8");
  assert.ok(csv.includes("nativo-2000"), "a última linha nativa precisa constar no arquivo");
  assert.equal(csv.match(/nativo-1999/g)?.length, 1);
  assert.doesNotMatch(csv, /importado/);
  assert.match(csv, /Pendentes de conferência: 1/);
  assert.match(csv, /TOTAL;;;;2001\.00;;/);

  const next = await service.requestExport(personal, filters, "csv");
  assert.ok(next.status === 200);
  const nextCsv = next.file.body.toString("utf8");
  assert.match(nextCsv, /importado/);
  assert.doesNotMatch(nextCsv, /Pendentes de conferência/);
  assert.match(nextCsv, /TOTAL;;;;2008\.00;;/);
});

test("07c: exportação em fila exige a mesma permissão pessoal ao baixar", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, Array.from({ length: SYNC_EXPORT_LIMIT + 1 }, (_, index) => row(String(index), "10.25")));
  const executor = new ManualExecutor();
  const service = new ReportService(repository, undefined, undefined, executor);
  const personal: ReportActor = { ...actor, permissions: [...actor.permissions, "parties:read_personal"] };

  const requested = await service.requestExport(personal, filters, "csv");
  assert.equal(requested.status, 202);
  if (requested.status !== 202) return;

  await executor.runAll();
  const downloadable = await service.getExport(personal, requested.jobId);
  assert.equal(downloadable.status, 200);
  if (downloadable.status === 200) {
    assert.match(downloadable.file.body.toString("utf8"), /Cliente 0/);
  }
  await assert.rejects(
    service.getExport(actor, requested.jobId),
    (error: unknown) => error instanceof ReportError && error.statusCode === 404,
  );
});

test("07c: relatório autorizado mantém o nome e exportação restrita entrega as iniciais", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [row("ana", "10.25")]);
  const service = new ReportService(repository);
  const personal: ReportActor = { ...actor, permissions: [...actor.permissions, "parties:read_personal"] };
  const page = await service.listFinancialTitles(personal, filters, { limit: 1, offset: 0 });
  assert.equal(page.items[0]?.partyName, "Cliente ana");
  const result = await service.requestExport(actor, filters, "csv");
  assert.equal(result.status, 200);
  if (result.status === 200) {
    const csv = result.file.body.toString("utf8");
    assert.match(csv, /C\. A\./);
    assert.doesNotMatch(csv, /Cliente ana/);
  }
});

test("títulos: pesquisa e totais usam somente documento sem acesso ao nome", async () => {
  const repository = new InMemoryReportRepository();
  repository.setRows(TENANT_A, [{ ...row("123", "10.25"), partyName: "Pessoa Sigilosa", description: "Pessoa Sigilosa" }]);
  const service = new ReportService(repository);
  const pagination = { limit: 1, offset: 0 };
  const name = { ...filters, search: "Sigilosa" };
  const document = { ...filters, search: "DOC-123" };
  const personal: ReportActor = { ...actor, permissions: [...actor.permissions, "parties:read_personal"] };

  assert.equal((await service.listFinancialTitles(actor, name, pagination)).total, 0);
  assert.equal((await service.listFinancialTitles(actor, document, pagination)).items[0]?.partyName, "P. S.");
  assert.equal((await service.listFinancialTitles(personal, name, pagination)).total, 1);
  const exported = await service.requestExport(actor, name, "csv");
  assert.equal(exported.status === 200 && exported.file.rowCount, 0);
});

test("A relação discrimina as moedas antes da paginação e da exportação", async () => {
  const repository = new InMemoryReportRepository();
  const values = [
    row("a", "90071992547409.91"),
    { ...row("b", "1.00"), paidAmount: "0.10" },
    { ...row("c", "80.00"), paidAmount: "3.00", currency: "USD" },
  ];
  repository.setRows(TENANT_A, values);
  const service = new ReportService(repository);
  const mixed = await service.listFinancialTitles(actor, filters, { limit: 1, offset: 0 });
  assert.equal(mixed.items.length, 1);
  assert.equal(mixed.total, 3);
  assert.equal(mixed.currency, null);
  assert.equal(mixed.totalAmount, null);
  assert.equal(mixed.totalPaidAmount, null);
  assert.deepEqual(mixed.totalsByCurrency, [
    { currency: "BRL", totalAmount: "90071992547410.91", totalPaidAmount: "0.10" },
    { currency: "USD", totalAmount: "80.00", totalPaidAmount: "3.00" },
  ]);
  const body = buildReportExport("csv", specFor(), values).body.toString("utf8");
  assert.match(body, /TOTAL BRL;.*90071992547410\.91/);
  assert.match(body, /TOTAL USD;.*80\.00/);
  assert.doesNotMatch(body, /90071992547490\.91/);

  repository.setRows(TENANT_A, values.slice(0, 2));
  const single = await service.listFinancialTitles(actor, filters, { limit: 1, offset: 0 });
  assert.equal(single.currency, "BRL");
  assert.equal(single.totalAmount, "90071992547410.91");
});
