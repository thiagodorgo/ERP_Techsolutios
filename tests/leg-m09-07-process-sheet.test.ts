import assert from "node:assert/strict";
import test from "node:test";
import { buildProcessMovementsExport } from "../src/modules/reports/report.process.export.js";
import { randomUUID } from "node:crypto";
import { zipEntries } from "./helpers/leilao-pacote-zip.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { createProcessSheetHistoricalReader } from "../src/modules/reports/m09-process-sheet.repository.js";
import { ProcessSheetReport } from "../src/modules/reports/report.process-sheet.js";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";

function fixture() {
  const actor: ReportActor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"],
    permissions: ["impound:read", "reports:read", "reports:export", "screen:reports.processMovements"] };
  const yardId = randomUUID();
  const supplierId = randomUUID();
  const driverId = randomUUID();
  const repository = getMemoryImpoundRepositoryForTests();
  const seed = (plate: string, changes: Record<string, unknown> = {}) => {
    const id = randomUUID();
    repository.seedProcessForTests({ id, tenantId: actor.tenantId, yardId, supplierId, towDriverId: driverId,
      profileId: randomUUID(), vehiclePlate: plate, vehicleBrand: "Fabricante sintético", vehicleModel: "Modelo sintético",
      vehicleUnidentified: false, originAuthority: "Autoridade sintética", status: "ACTIVE_CUSTODY", ownerName: "Nome reservado",
      custodySeqHead: 0, enteredAt: new Date("2026-12-01T12:00:00.000Z"), createdAt: new Date("2026-12-01T12:00:00.000Z"),
      updatedAt: new Date("2026-12-01T12:00:00.000Z"), ...changes });
    return id;
  };
  const impound = createMemoryImpoundService();
  const queries: Record<string, unknown>[] = [];
  const view = impound.processSheetExportView.bind(impound);
  impound.processSheetExportView = async (who) => {
    const source = await view(who);
    return { ...source, list: async (query) => { queries.push(query); return source.list(query); } };
  };
  const audit = new InMemoryReportRepository();
  return { actor, yardId, supplierId, driverId, seed, impound, queries, audit, reports: async () => new ReportService(audit) };
}

// Oráculo sanitizado: services/gerarPlanilhaVeiculos.php, cabeçalhos ativos nas linhas 31–47.
const headers = ["Placa", "Lacre", "Fabricante", "Modelo", "Docto.Remoção", "Tipo", "Fotos Entrada", "Fotos Saída",
  "Pátio", "Status", "N.Chassi", "Entrada", "Saída", "DF-e"];
const row = {
  id: "p1", plate: "ABC1D23", brand: "Fabricante sintético", model: "Modelo sintético", drv: "DRV-1",
  ownerName: "Nome reservado", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", yardName: "Pátio sintético",
  enteredAt: new Date("2026-12-01T12:00:00.000Z"), releasedAt: null, vehicleTypeId: "tipo1", vehicleTypeName: "Automóvel",
  branchName: null, uopName: null, profileName: null, originAuthority: "Autoridade sintética", entryCount: 1,
  sealNumber: "LACRE-1", chassis: "CHASSI-SINTETICO", entryPhotos: 3, exitPhotos: 2, fiscalNumbers: "NOTA-1",
};

test("T-G1P-cols perfil de Processos entrega as 14 colunas originais sem incluir nome pessoal", () => {
  const file = buildProcessMovementsExport("csv", [row], false, "process_sheet");
  const lines = file.body.toString("utf8").replace(/^\ufeff/, "").split("\r\n");
  assert.deepEqual(lines[0]!.split(";"), headers);
  assert.deepEqual(lines[1]!.split(";"), ["ABC1D23", "LACRE-1", "Fabricante sintético", "Modelo sintético", "DRV-1",
    "Automóvel", "3", "2", "Pátio sintético", "Custódia ativa", "CHASSI-SINTETICO", "2026-12-01", "", "NOTA-1"]);
  assert.equal(file.rowCount, 1);
  assert.ok(lines.includes("Automóvel;;;;;;;;;;;;;1"), "resumo por tipo reconcilia a mesma seleção");
  assert.ok(!file.body.toString("utf8").includes("Nome reservado"));
});

test("T-G1P-selecao todas as páginas usam o filtro da lista; não soma só a página visível", async () => {
  const f = fixture();
  for (let index = 0; index < 101; index++) f.seed(`ABC${String(index).padStart(4, "0")}`);
  f.seed("FORA111", { supplierId: randomUUID() });
  f.seed("FORA222", { towDriverId: randomUUID() });
  f.seed("FORA333", { yardId: randomUUID() });
  f.seed("FORA444", { enteredAt: new Date("2020-01-01T00:00:00.000Z") });
  const filters = { yard_id: f.yardId, supplier_id: f.supplierId, tow_driver_id: f.driverId, period_start: "2026-12-01", period_end: "2026-12-02" };
  const selected = await f.impound.list(f.actor, filters);
  assert.equal(selected.total, 101);
  const result = await new ProcessSheetReport(async () => f.impound, f.reports).request(f.actor,
    { ...filters, limit: "10", offset: "50", profile: "process_sheet", format: "csv" });
  assert.equal(result.status, 200);
  if (result.status !== 200) throw new Error("Esperada planilha síncrona");
  assert.equal(result.file.rowCount, selected.total);
  assert.ok(!result.file.body.toString().includes("FORA"));
  assert.ok(!result.file.body.toString().includes("Nome reservado"));
  assert.ok(result.file.body.toString().includes("ABC0100"));
  assert.ok(result.file.body.toString().includes("Total de Veículos;;;;;;;;;;;;;101"));
  assert.deepEqual(f.queries.map(({ limit, offset, ...filter }) => filter), Array(3).fill(filters));
  assert.deepEqual(f.queries.map(({ offset }) => offset), [0, 0, 100]);
});

test("T-G1P-fonte DF-e histórico usa fonte medida e só com a permissão fiscal", async () => {
  const f = fixture();
  const id = f.seed("ABC1D23");
  const actor = { ...f.actor, permissions: [...f.actor.permissions, "fiscal_documents:read" as const] };
  const query = { profile: "process_sheet", format: "csv" };
  // Fonte histórica indisponível: a planilha não sai com o número faltando.
  const unavailable = async () => { throw new Error("Fonte histórica indisponível"); };
  await assert.rejects(new ProcessSheetReport(async () => f.impound, f.reports, undefined, undefined, undefined, unavailable).request(actor, query), { reason: "export_failed" });
  let reads = 0;
  const report = new ProcessSheetReport(async () => f.impound, f.reports, undefined, undefined, undefined, async (who, ids) => {
    reads++;
    assert.equal(who.tenantId, f.actor.tenantId);
    assert.deepEqual(ids, [id]);
    return new Map([[id, "000123"]]);
  });
  const shown = await report.request(actor, query);
  assert.ok(shown.status === 200 && shown.file.body.toString().includes("000123"));
  assert.equal(reads, 1);
  const hidden = await report.request(f.actor, query);
  assert.ok(hidden.status === 200 && !hidden.file.body.toString().includes("000123"));
  assert.equal(reads, 1, "não consulta dados fiscais quando o papel não lê a coluna");
});

test("T-G1P-fila job guarda o conjunto inteiro e revalida o alcance antes de entregar", async () => {
  const f = fixture();
  f.seed("ABC1D23"); f.seed("ABC1D24");
  const tasks: (() => Promise<void>)[] = [];
  const report = new ProcessSheetReport(async () => f.impound, f.reports, undefined, { schedule(task) { tasks.push(task); } }, 1);
  const queued = await report.request(f.actor, { profile: "process_sheet", format: "xlsx" });
  assert.equal(queued.status, 202);
  if (queued.status !== 202) throw new Error("Esperada fila");
  assert.equal((await report.get(f.actor, queued.jobId)).status, 202);
  await tasks[0]!();
  const ready = await report.get(f.actor, queued.jobId);
  assert.ok(ready.status === 200 && ready.file.rowCount === 2);
  await assert.rejects(report.get({ ...f.actor, userId: randomUUID() }, queued.jobId), { reason: "export_not_found" });
  await assert.rejects(report.get({ ...f.actor, permissions: [...f.actor.permissions, "fiscal_documents:read"] }, queued.jobId), { reason: "export_not_found" });
  await assert.rejects(report.get({ ...f.actor, permissions: [] }, queued.jobId), { reason: "permission_required" });
});

test("T-G1P-concessao leitura da lista sozinha não gera nem baixa planilha", async () => {
  const f = fixture();
  f.seed("ABC1D23");
  const reader = { ...f.actor, permissions: ["impound:read" as const] };
  const report = new ProcessSheetReport(async () => f.impound, f.reports);
  await assert.rejects(report.request(reader, { profile: "process_sheet", format: "csv" }), { statusCode: 403, reason: "permission_required" });
  await assert.rejects(report.get(reader, randomUUID()), { statusCode: 403, reason: "permission_required" });
  const withoutList = { ...f.actor, permissions: f.actor.permissions.filter((key) => key !== "impound:read") };
  await assert.rejects(report.request(withoutList, { profile: "process_sheet", format: "csv" }), { reason: "permission_required" });
  await assert.rejects(report.get(withoutList, randomUUID()), { reason: "permission_required" });
});

test("T-PERM-01 todos os papéis geram e baixam em fila somente com a concessão da planilha", async () => {
  const f = fixture();
  f.seed("ABC1D23");
  const tasks: (() => Promise<void>)[] = [];
  const report = new ProcessSheetReport(async () => f.impound, f.reports, undefined, { schedule(task) { tasks.push(task); } }, 0, async () => new Map());
  const query = { profile: "process_sheet", format: "csv" };
  const allowed = ["super_admin", "tenant_admin", "manager", "platform_admin", "legacy_consultation",
    "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor",
    "legacy_unit_manager", "legacy_unit_authority_manager"].sort();
  const actual: string[] = [];
  const queued = await report.request(f.actor, query);
  assert.equal(queued.status, 202);
  if (queued.status !== 202) throw new Error("Esperada fila");
  await tasks.shift()!();
  for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
    const actor = { ...f.actor, roles: [role as Role], permissions };
    if (!role.startsWith("legacy_") && !permissions.includes("reports:export")) {
      assert.equal(permissions.includes("reports:yard_in_out"), false, `${role}: perna legada não amplia papel moderno`);
    }
    if (allowed.includes(role)) {
      const job = await report.request(actor, query);
      assert.equal(job.status, 202, role);
      if (job.status !== 202) throw new Error("Esperada fila");
      await tasks.shift()!();
      assert.equal((await report.get(actor, job.jobId)).status, 200, role);
      actual.push(role);
    } else {
      await assert.rejects(report.request(actor, query), { statusCode: 403, reason: "permission_required" }, `${role}: geração`);
      await assert.rejects(report.get(actor, queued.jobId), { statusCode: 403, reason: "permission_required" }, `${role}: download de job pronto`);
    }
  }
  assert.deepEqual(actual.sort(), allowed);
});

test("T-PERM-02 cada chave obrigatória é revalidada na geração e no download de job pronto", async () => {
  const f = fixture();
  f.seed("ABC1D23");
  const tasks: (() => Promise<void>)[] = [];
  const report = new ProcessSheetReport(async () => f.impound, f.reports, undefined, { schedule(task) { tasks.push(task); } }, 0);
  const modern = f.actor.permissions;
  const legacy: ReportActor["permissions"] = ["impound:read", "screen:reports.processMovements", "reports:yard_in_out"];
  const query = { profile: "process_sheet", format: "csv" };
  for (const permissions of [modern, legacy]) {
    const actor = { ...f.actor, permissions };
    const queued = await report.request(actor, query);
    assert.equal(queued.status, 202);
    if (queued.status !== 202) throw new Error("Esperada fila");
    await tasks.shift()!();
    assert.equal((await report.get(actor, queued.jobId)).status, 200);
    for (const revoked of permissions) {
      const denied = { ...actor, permissions: permissions.filter((key) => key !== revoked) };
      await assert.rejects(report.request(denied, query), { statusCode: 403, reason: "permission_required" }, revoked);
      await assert.rejects(report.get(denied, queued.jobId), { statusCode: 403, reason: "permission_required" }, revoked);
    }
  }
});

test("T-G1P-consistencia não entrega arquivo com página repetida, seleção alterada ou auditoria falha", async () => {
  const f = fixture();
  f.seed("ABC1D23");
  const view = f.impound.processSheetExportView.bind(f.impound);
  f.impound.processSheetExportView = async (actor) => {
    const source = await view(actor);
    return { ...source, list: async (query) => {
      const page = await source.list(query);
      return Number(query.limit) === 1 ? page : { ...page, total: page.total + 1 };
    } };
  };
  const query = { profile: "process_sheet", format: "csv" };
  await assert.rejects(new ProcessSheetReport(async () => f.impound, f.reports).request(f.actor, query), { reason: "export_failed" });
  f.impound.processSheetExportView = view;
  f.audit.recordExport = async () => { throw new Error("audit_unavailable"); };
  await assert.rejects(new ProcessSheetReport(async () => f.impound, f.reports).request(f.actor, query), { reason: "export_failed" });
});

test("T-DFE-06 leitor de produção usa a transação RLS e chega à coluna 14; sem fonte fica vazia", async () => {
  const f = fixture();
  const id = f.seed("ABC1D23");
  const noDfe = f.seed("ABC1D24");
  const events: string[] = [];
  const client = { $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
    $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      events.push("context");
      assert.ok(sql.join("?").includes("app.current_tenant_id"));
      assert.deepEqual(values, [f.actor.tenantId]);
    },
    $queryRaw: async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      events.push("history");
      assert.deepEqual(events, ["context", "history"]);
      assert.deepEqual(new Set(values.find(Array.isArray) as string[]), new Set([id, noDfe]));
      return [{ processId: id, sourcePresent: true, fiscalNumber: "000123" }];
    },
  }) } as never;
  const actor = { ...f.actor, permissions: ["impound:read", "screen:reports.processMovements", "reports:read", "reports:export", "fiscal_documents:read"] as ReportActor["permissions"] };
  const result = await new ProcessSheetReport(async () => f.impound, f.reports, undefined, undefined, undefined,
    createProcessSheetHistoricalReader(client)).request(actor, { profile: "process_sheet", format: "csv" });
  assert.equal(result.status, 200);
  if (result.status !== 200) throw new Error("Esperado arquivo");
  const lines = result.file.body.toString("utf8").replace(/^\ufeff/, "").split("\r\n");
  assert.equal(lines[0]!.split(";").length, 14);
  assert.equal(lines.find((line) => line.startsWith("ABC1D23;"))!.split(";")[13], "000123");
  assert.equal(lines.find((line) => line.startsWith("ABC1D24;"))!.split(";")[13], "");
  assert.deepEqual(events, ["context", "history"]);
});

test("T-DFE-07 erro ou ambiguidade do leitor recusa a geração antes da auditoria", async () => {
  const f = fixture();
  const id = f.seed("ABC1D23");
  let audits = 0;
  f.audit.recordExport = async () => { audits++; };
  const actor = { ...f.actor, permissions: [...f.actor.permissions, "fiscal_documents:read" as const] };
  for (const rows of [[{ processId: id, sourcePresent: true, fiscalNumber: "123" }, { processId: id, sourcePresent: true, fiscalNumber: "456" }], null]) {
    const client = { $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
      $executeRaw: async () => undefined,
      $queryRaw: async () => { if (!rows) throw new Error("source_unavailable"); return rows; },
    }) } as never;
    const report = new ProcessSheetReport(async () => f.impound, f.reports, undefined, undefined, undefined,
      createProcessSheetHistoricalReader(client));
    await assert.rejects(report.request(actor, { profile: "process_sheet", format: "csv" }), { reason: "export_failed" });
  }
  assert.equal(audits, 0);
});

test("T-DFE-09 Excel preserva zeros e ausência; histórico recebe só os IDs de cada página autorizada", async () => {
  const f = fixture();
  const expected = Array.from({ length: 101 }, (_, index) => f.seed(`ABC${String(index).padStart(4, "0")}`));
  const outside = f.seed("FORA111", { supplierId: randomUUID() });
  const pages: string[][] = [];
  const client = { $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
    $executeRaw: async () => undefined,
    $queryRaw: async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      const ids = values.find(Array.isArray) as string[];
      pages.push(ids);
      return ids.includes(expected[0]!) ? [{ processId: expected[0], sourcePresent: true, fiscalNumber: "000123" }] : [];
    },
  }) } as never;
  const actor = { ...f.actor, permissions: ["impound:read", "screen:reports.processMovements", "reports:read", "reports:export", "fiscal_documents:read"] as ReportActor["permissions"] };
  const result = await new ProcessSheetReport(async () => f.impound, f.reports, undefined, undefined, undefined,
    createProcessSheetHistoricalReader(client)).request(actor, { profile: "process_sheet", format: "xlsx", supplier_id: f.supplierId });
  assert.ok(result.status === 200);
  if (result.status !== 200) throw new Error("Esperado Excel");
  assert.equal(result.file.rowCount, 101);
  assert.deepEqual(pages.map((page) => page.length), [100, 1]);
  assert.deepEqual(new Set(pages.flat()), new Set(expected));
  assert.equal(pages.flat().includes(outside), false);
  const sheet = zipEntries(result.file.body).get("xl/worksheets/sheet1.xml")!.toString("utf8");
  const lines = [...sheet.matchAll(/<row\b[^>]*>.*?<\/row>/g)].map(([line]) => line);
  assert.match(lines.find((line) => line.includes("ABC0000"))!, /<c r="N\d+" t="inlineStr"><is><t>000123<\/t>/);
  assert.match(lines.find((line) => line.includes("ABC0001"))!, /<c r="N\d+" t="inlineStr"><is><t><\/t>/);
  assert.ok(!sheet.includes("FORA111"));
});

test("T-G1P-dia entrada às 22h e saída às 23h de Brasília ficam no próprio dia, não no dia seguinte de UTC", () => {
  const late = { ...row, enteredAt: new Date("2026-12-01T22:00:00-03:00"), releasedAt: new Date("2026-12-31T23:00:00-03:00") };
  const cells = buildProcessMovementsExport("csv", [late], false, "process_sheet").body.toString("utf8").split("\r\n")[1]!.split(";");
  assert.deepEqual([cells[headers.indexOf("Entrada")], cells[headers.indexOf("Saída")]], ["2026-12-01", "2026-12-31"]);
});
