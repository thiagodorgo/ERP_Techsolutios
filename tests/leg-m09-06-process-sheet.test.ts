// B-LEG-M09-06 (planilha de Processos) — as 14 colunas do sistema antigo, na mesma ordem, com a MESMA consulta e o MESMO
// recorte da exportação de entradas e saídas. Só dado fictício.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { InMemoryProcessReportRepository, type ProcessMovementSeed } from "../src/modules/reports/report.process.repository.js";
import { ProcessReportService } from "../src/modules/reports/report.process.service.js";
import type { ProcessMovementFilters } from "../src/modules/reports/report.process.types.js";
import { parseProcessReportFilters } from "../src/modules/reports/report.process.validators.js";
import { ReportError, type ReportActor } from "../src/modules/reports/report.types.js";

const TENANT_A = "09061400-0000-4000-8000-000000000001";
const TENANT_B = "09061400-0000-4000-8000-000000000002";
const YARD_1 = "09061400-0000-4000-8000-000000000011";
const YARD_2 = "09061400-0000-4000-8000-000000000012";
const SUPPLIER = "09061400-0000-4000-8000-000000000021";
const DRIVER = "09061400-0000-4000-8000-000000000022";
const TYPE = "09061400-0000-4000-8000-000000000031";

const HEADERS = ["Placa", "Lacre", "Fabricante", "Modelo", "Docto.Remoção", "Tipo", "Fotos Entrada", "Fotos Saída", "Pátio", "Status", "N.Chassi", "Entrada", "Saída", "DF-e"];

function actor(...extra: string[]): ReportActor {
  return { tenantId: TENANT_A, userId: "09061400-0000-4000-8000-000000000099", roles: ["manager"], permissions: ["reports:read", "reports:export", ...extra], explicitPermissions: true };
}

function filters(over: Partial<ProcessMovementFilters> = {}): ProcessMovementFilters {
  return { dateType: "auto", sortBy: "entered_at", sortDir: "desc", layout: "processes", ...over };
}

function seed(n: number, over: Partial<ProcessMovementSeed> = {}): ProcessMovementSeed {
  return {
    id: `09061400-a000-4000-8000-${String(n).padStart(12, "0")}`,
    // 01h30 UTC é ainda o dia anterior no Brasil: a planilha escreve o dia de quem estava no pátio.
    status: "RELEASED", enteredAt: new Date("2026-11-06T01:30:00.000Z"), releasedAtList: [new Date("2026-11-11T01:30:00.000Z")], settledAtList: [],
    plate: `FIC1A0${n}`, brand: "Marca", model: "Modelo", drv: "DRV-1", driverName: "Condutor Ficticio", ownerName: "Proprietario Ficticio",
    yardId: YARD_1, yardName: "Pátio Um", branchId: null, branchName: null, uopId: null, uopName: null, profileId: null, profileName: null,
    originAuthority: "PRF", vehicleTypeId: TYPE, vehicleTypeName: "Automóvel",
    sealNumber: "L-77", chassis: "9BFICTICIO0000001", entryPhotos: 9, exitPhotos: 3, fiscalNumbers: ["1201", "1202"],
    ...over,
  };
}

async function csvOf(service: ProcessReportService, who: ReportActor, over: Partial<ProcessMovementFilters> = {}): Promise<string[][]> {
  const result = await service.exportReport(who, filters(over), "csv", "process_movements");
  assert.equal(result.status, 200);
  if (result.status !== 200) throw new Error("esperava o arquivo");
  return result.file.body.toString("utf8").replace(/^\ufeff/, "").split("\r\n").map((line) => line.split(";"));
}

test("T-G1P-cols: a planilha de Processos tem as 14 colunas do antigo, na ordem, e fecha com os totais por tipo", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [
    seed(1),
    seed(2, { vehicleTypeId: null, vehicleTypeName: null, sealNumber: null, chassis: null, entryPhotos: 0, exitPhotos: 0, fiscalNumbers: [], releasedAtList: [], status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-04T12:00:00.000Z") }),
    seed(3, { enteredAt: new Date("2026-11-03T12:00:00.000Z") }),
  ]);
  const lines = await csvOf(new ProcessReportService(repo), actor("impound:read", "fiscal_documents:read"));
  assert.deepEqual(lines[0], HEADERS);
  assert.deepEqual(lines[1], ["FIC1A01", "L-77", "Marca", "Modelo", "DRV-1", "Automóvel", "9", "3", "Pátio Um", "Liberado", "9BFICTICIO0000001", "2026-11-05", "2026-11-10", "1201, 1202"]);
  assert.deepEqual(lines[2], ["FIC1A02", "", "Marca", "Modelo", "DRV-1", "Sem tipo informado", "0", "0", "Pátio Um", "Custódia ativa", "", "2026-11-04", "", ""]);
  const totals = lines.slice(4).map((line) => line.slice(0, 2));
  assert.deepEqual(totals, [["Totais por Tipo de Veículo", "Quant."], ["Automóvel", "2"], ["Sem tipo informado", "1"], ["Total de Veículos", "3"]]);
  assert.ok(lines.every((line) => line.length === 14));
  // Nenhum nome de pessoa entra nesta planilha, nem para quem pode ver dado pessoal.
  assert.doesNotMatch(lines.flat().join(";"), /Ficticio/);
});

test("T-G1P-scope: outra organização, outro pátio, transportador e condutor seguem o recorte da lista", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [seed(1, { supplierId: SUPPLIER, towDriverId: DRIVER }), seed(2, { yardId: YARD_2 })]);
  repo.setProcesses(TENANT_B, [seed(3, { sealNumber: "OUTRA-ORG" })]);
  const everyone = new ProcessReportService(repo);
  const placas = (lines: string[][]) => lines.slice(1).map((line) => line[0]).filter((value) => value.startsWith("FIC"));
  assert.deepEqual(placas(await csvOf(everyone, actor("impound:read"), { supplierId: SUPPLIER, towDriverId: DRIVER })), ["FIC1A01"]);
  const oneYard = new ProcessReportService(repo, { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: YARD_2 }] });
  assert.deepEqual(placas(await csvOf(oneYard, actor("impound:read"))), ["FIC1A02"]);
  assert.doesNotMatch((await csvOf(everyone, actor("impound:read"))).flat().join(";"), /OUTRA-ORG/);
  assert.deepEqual(await repo.listProcessSheetFacts(TENANT_A, [seed(3).id]), new Map());
});

test("T-G1P-perm: a planilha exige a leitura de Processos, e a nota só sai para quem lê documentos fiscais", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [seed(1)]);
  const service = new ProcessReportService(repo);
  await assert.rejects(service.exportReport(actor("fiscal_documents:read"), filters(), "csv", "process_movements"),
    (error: unknown) => error instanceof ReportError && error.statusCode === 403 && error.reason === "process_sheet_forbidden");
  assert.equal(repo.audits.length, 0);
  assert.equal((await csvOf(service, actor("impound:read")))[1]![13], "");
  assert.equal(repo.audits.length, 1);
  assert.equal(repo.audits[0]!.metadata.layout, "processes");
  assert.equal(repo.audits[0]!.metadata.record_count, 1);
});

test("T-G1P-param: layout desconhecido é recusado, e sem ele a exportação continua a mesma", () => {
  assert.equal(parseProcessReportFilters({ layout: "processes" }).layout, "processes");
  assert.ok(!Object.hasOwn(parseProcessReportFilters({}), "layout"));
  assert.throws(() => parseProcessReportFilters({ layout: "outro" }), (error: unknown) => error instanceof ReportError && error.reason === "layout_invalid");
});

test("T-G1P-sql: a leitura complementar filtra a organização em cada tabela que toca", () => {
  const source = readFileSync(new URL("../src/modules/reports/report.process.repository.ts", import.meta.url), "utf8");
  const start = source.indexOf("listProcessSheetFacts(tenantId: string", source.indexOf("class PrismaProcessReportRepository"));
  const body = source.slice(start, source.indexOf("\n  }\n", start));
  for (const alias of ["ip", "ii", "a", "fd", "md"]) assert.match(body, new RegExp(`${alias}\\.tenant_id = \\$\\{tenantId\\}::uuid`), alias);
  assert.match(body, /withTenantRls\(this\.client, tenantId/);
});
