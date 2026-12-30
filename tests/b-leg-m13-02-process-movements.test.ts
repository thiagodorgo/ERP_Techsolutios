import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createApp } from "../src/app.js";
import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { maskName } from "../src/modules/parties/party.dto.js";
import { MOVEMENT_HEADERS, REMOVAL_HEADERS, buildProcessMovementsExport } from "../src/modules/reports/report.process.export.js";
import { ExportJobStore } from "../src/modules/reports/report.export-jobs.js";
import { InMemoryProcessReportRepository, type ProcessMovementSeed, type ProcessMovementQuery, type ProcessMovementRepositoryResult } from "../src/modules/reports/report.process.repository.js";
import {
  ProcessReportService,
  getMemoryProcessReportRepositoryForTests,
  resetProcessReportRuntimeForTests,
} from "../src/modules/reports/report.process.service.js";
import { REPORT_IN_YARD_STATUSES, statusesForQueue, type ProcessMovementFilters } from "../src/modules/reports/report.process.types.js";
import { parseProcessReportFilters, parseProcessReportGroup, parseRemovalsFilters } from "../src/modules/reports/report.process.validators.js";
import { EXPORT_PAGE_SIZE, SYNC_EXPORT_LIMIT } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { ReportError } from "../src/modules/reports/report.types.js";
import { ROUTE_MODULE_OVERRIDES } from "../src/modules/navigation/route-modules.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "33333333-3333-4333-8333-333333333333";
const BRANCH_A = "44444444-4444-4444-8444-444444444444";
const BRANCH_B = "55555555-5555-4555-8555-555555555555";
const YARD_A = "66666666-6666-4666-8666-666666666666";
const UOP_A = "77777777-7777-4777-8777-777777777777";
const PROFILE_A = "88888888-8888-4888-8888-888888888888";
const VT_A = "99999999-9999-4999-8999-999999999999";
const FROM = new Date("2026-11-01T00:00:00.000Z");
const TO_EXCLUSIVE = new Date("2026-12-01T00:00:00.000Z");
const ENTERED = new Date("2026-11-05T12:00:00.000Z");
const RELEASED = new Date("2026-11-10T12:00:00.000Z");
const SETTLED = new Date("2026-11-15T12:00:00.000Z");

const actorA: ReportActor = {
  tenantId: TENANT_A,
  userId: USER_A,
  roles: ["manager"],
  permissions: ["reports:read", "reports:export"],
  explicitPermissions: true,
};

function movementFilters(over: Partial<ProcessMovementFilters> = {}): ProcessMovementFilters {
  return { dateType: "auto", sortBy: "entered_at", sortDir: "desc", ...over };
}

function seed(id: string, over: Partial<ProcessMovementSeed> = {}): ProcessMovementSeed {
  return {
    id,
    status: "ACTIVE_CUSTODY",
    enteredAt: ENTERED,
    releasedAtList: [],
    settledAtList: [],
    plate: "ABC1D23",
    unidentified: false,
    brand: "Fiat",
    model: "Uno",
    drv: "DRV-001",
    driverName: "Condutor Teste",
    ownerName: "Proprietario Teste",
    yardId: YARD_A,
    yardName: "Patio A",
    branchId: BRANCH_A,
    branchName: "Filial A",
    uopId: UOP_A,
    uopName: "UOP A",
    profileId: PROFILE_A,
    profileName: "PRF",
    originAuthority: "PRF",
    vehicleTypeId: VT_A,
    vehicleTypeName: "Carro utilitario",
    ...over,
  };
}

function reasonOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof ReportError) return error.reason;
    throw error;
  }
  return undefined;
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function withServer<T>(run: (base: string) => Promise<T>): Promise<T> {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0);
  try {
    return await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await close(server);
  }
}

function collectKeys(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((entry, index) => collectKeys(entry, `${prefix}[${index}]`));
  if (value && typeof value === "object") return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) => collectKeys(entry, `${prefix}.${key}`));
  return [prefix];
}
test("M13-02 T-01: relatório de movimentação devolve itens, paginação, blocos e quadro por tipo", async () => {
  resetProcessReportRuntimeForTests();
  getMemoryProcessReportRepositoryForTests().setProcesses(TENANT_A, [seed("0d130300-0000-4000-8000-000000000001"), seed("0d130300-0000-4000-8000-000000000002")]);
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/v1/reports/process-movements`, {
      headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read" },
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as { data: { items: { id: string }[]; pagination: { limit: number; offset: number; total: number }; groups: Record<string, number>; byVehicleType: unknown[]; totalVehicles: number } };
    assert.deepEqual(payload.data.items.map((item) => item.id), ["0d130300-0000-4000-8000-000000000001", "0d130300-0000-4000-8000-000000000002"]);
    assert.deepEqual(payload.data.pagination, { limit: 50, offset: 0, total: 2 });
    assert.deepEqual(Object.keys(payload.data.groups).sort(), ["auction_exit", "entered", "exited", "still_in_yard"].sort());
    assert.equal(payload.data.totalVehicles, 2);
    assert.equal(payload.data.byVehicleType.length, 1);
  });
});

test("M13-02 T-02: paridade de conjunto — mesmos veículos pelos mesmos filtros (A1)", async () => {
  resetProcessReportRuntimeForTests();
  getMemoryProcessReportRepositoryForTests().setProcesses(TENANT_A, [
    seed("0d130300-0000-4000-8000-000000000011", { plate: "P1A2B34", originAuthority: "PRF" }),
    seed("0d130300-0000-4000-8000-000000000012", { plate: "P2A2B34", originAuthority: "PRF-2" }),
    seed("0d130300-0000-4000-8000-000000000013", { plate: "P3A2B34", originAuthority: "PRF", enteredAt: new Date("2026-11-30T12:00:00.000Z") }),
  ]);
  await withServer(async (base) => {
    const url = `${base}/api/v1/reports/process-movements?from=2026-11-01&to=2026-11-30`;
    const prf = await fetch(`${url}&origin=PRF`, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read" } });
    const prfPayload = await prf.json() as { data: { items: { plate: string | null }[] } };
    assert.deepEqual(new Set(prfPayload.data.items.map((item) => item.plate)), new Set(["P1A2B34", "P3A2B34"]));
    const prf2 = await fetch(`${url}&origin=PRF-2`, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read" } });
    const prf2Payload = await prf2.json() as { data: { items: { plate: string | null }[] } };
    assert.deepEqual(prf2Payload.data.items.map((item) => item.plate), ["P2A2B34"]);
  });
});

test("M13-02 T-03: colunas na ordem do velho e códigos trocados por rótulos (A2)", () => {
  assert.deepEqual([...MOVEMENT_HEADERS], ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Status", "Pátio", "Entrada", "Saída"]);
  const bits = ["Placa", "Marca", "Modelo", "DRV", "Proprietário"];
  assert.deepEqual([...REMOVAL_HEADERS], [...bits, "Condutor/Responsável", "UOP", "Pátio", "Entrada", "Saída"]);
});

test("M13-02 T-04: date_type=auto escolhe entrada, saída ou pagamento por situação (A3)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [
    seed("0d130300-0000-4000-8000-000000000021", { status: "ACTIVE_CUSTODY", enteredAt: ENTERED }),
    seed("0d130300-0000-4000-8000-000000000022", { status: "RELEASED", enteredAt: new Date("2026-11-01T12:00:00.000Z"), releasedAtList: [RELEASED] }),
    seed("0d130300-0000-4000-8000-000000000023", { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-01T12:00:00.000Z"), settledAtList: [SETTLED] }),
    seed("0d130300-0000-4000-8000-000000000024", { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-12-02T12:00:00.000Z") }),
    seed("0d130300-0000-4000-8000-000000000025", { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-30T12:00:00.000Z") }),
  ]);
  const service = new ProcessReportService(repo);
  const parsed = parseProcessReportFilters({ from: "2026-11-01", to: "2026-11-30", date_type: "auto" });
  const result = await service.queryMovements(actorA, parsed, { limit: 50, offset: 0 });
  assert.deepEqual(new Set(result.items.map((item) => item.id)), new Set(["0d130300-0000-4000-8000-000000000021", "0d130300-0000-4000-8000-000000000022", "0d130300-0000-4000-8000-000000000023", "0d130300-0000-4000-8000-000000000025"]));
  assert.equal(result.pagination.total, 4);
  assert.equal(result.totalVehicles, 4);
});

test("M13-02 T-05: date_type explícito entry/exit/payment ignora a regra automática", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [
    seed("0d130300-0000-4000-8000-000000000031", { status: "ACTIVE_CUSTODY", enteredAt: ENTERED }),
    seed("0d130300-0000-4000-8000-000000000032", { status: "RELEASED", enteredAt: new Date("2026-12-01T12:00:00.000Z"), releasedAtList: [RELEASED] }),
    seed("0d130300-0000-4000-8000-000000000033", { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-12-01T12:00:00.000Z"), settledAtList: [SETTLED] }),
  ]);
  const service = new ProcessReportService(repo);
  const byEntry = await service.queryMovements(actorA, movementFilters({ dateType: "entry", from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
  assert.deepEqual(byEntry.items.map((item) => item.id), ["0d130300-0000-4000-8000-000000000031"]);
  const byExit = await service.queryMovements(actorA, movementFilters({ dateType: "exit", from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
  assert.deepEqual(byExit.items.map((item) => item.id), ["0d130300-0000-4000-8000-000000000032"]);
  const byPayment = await service.queryMovements(actorA, movementFilters({ dateType: "payment", from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
  assert.deepEqual(byPayment.items.map((item) => item.id), ["0d130300-0000-4000-8000-000000000033"]);
  assert.equal(reasonOf(() => parseProcessReportFilters({ date_type: "exit" })), "period_incomplete");
});

test("M13-02 T-06: atalho IN_YARD é o conjunto da fila em pátio já em produção (A4)", () => {
  assert.deepEqual([...REPORT_IN_YARD_STATUSES], [...statusesForQueue("in_yard")]);
  assert.ok(REPORT_IN_YARD_STATUSES.includes("RECEPTION"));
  assert.ok(REPORT_IN_YARD_STATUSES.includes("JUDICIAL_HOLD"));
});

test("M13-02 T-07: quadro por tipo soma o total, tem balde sem tipo e percentual honesto (A6)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [
    seed("0d130300-0000-4000-8000-000000000041", { vehicleTypeId: null, vehicleTypeName: null }),
    seed("0d130300-0000-4000-8000-000000000042", { vehicleTypeId: null, vehicleTypeName: null }),
    seed("0d130300-0000-4000-8000-000000000043", { vehicleTypeId: null, vehicleTypeName: null }),
    seed("0d130300-0000-4000-8000-000000000044", {}),
  ]);
  const service = new ProcessReportService(repo);
  const result = await service.queryMovements(actorA, movementFilters(), { limit: 50, offset: 0 });
  assert.equal(result.totalVehicles, 4);
  assert.deepEqual(result.byVehicleType.map((entry) => entry.name), ["Sem tipo informado", "Carro utilitario"]);
  assert.deepEqual(result.byVehicleType.map((entry) => entry.quantity), [3, 1]);
  assert.deepEqual(result.byVehicleType.map((entry) => entry.percent), [75, 25]);

  class ZeroAggregateRepository extends InMemoryProcessReportRepository {
    override async aggregateByType(_input: Omit<ProcessMovementQuery, "limit" | "offset" | "sortBy" | "sortDir">) {
      return [{ vehicleTypeId: null, name: "Sem tipo informado", quantity: 0, percent: null }];
    }
  }
  const empty = await new ProcessReportService(new ZeroAggregateRepository()).queryMovements(actorA, movementFilters(), { limit: 50, offset: 0 });
  assert.equal(empty.totalVehicles, 0);
  assert.deepEqual(empty.byVehicleType.map((entry) => entry.percent), [null]);
});
test("M13-02 T-08: os três ramos do auto são disjuntos (A3)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [
    seed("0d130300-0000-4000-8000-000000000051", { status: "RELEASED", enteredAt: new Date("2026-11-01T12:00:00.000Z"), releasedAtList: [RELEASED], settledAtList: [SETTLED] }),
    seed("0d130300-0000-4000-8000-000000000052", { status: "RELEASED", enteredAt: new Date("2026-11-01T12:00:00.000Z"), releasedAtList: [], settledAtList: [] }),
  ]);
  const service = new ProcessReportService(repo);
  const result = await service.queryMovements(actorA, movementFilters({ from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
  assert.deepEqual(new Set(result.items.map((item) => item.id)), new Set(["0d130300-0000-4000-8000-000000000051"]));
  assert.equal(result.pagination.total, 1);
  assert.equal(result.totalVehicles, 1);
});

test("M13-02 T-09: cada bloco é o total da lista filtrada por ele (A5, A13)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [
    seed("0d130300-0000-4000-8000-000000000061", { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-01T12:00:00.000Z") }),
    seed("0d130300-0000-4000-8000-000000000062", { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-02T12:00:00.000Z") }),
    seed("0d130300-0000-4000-8000-000000000063", { status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-03T12:00:00.000Z") }),
    seed("0d130300-0000-4000-8000-000000000064", { status: "RELEASED", enteredAt: new Date("2026-12-01T12:00:00.000Z"), releasedAtList: [RELEASED] }),
    seed("0d130300-0000-4000-8000-000000000065", { status: "AUCTION_CLOSED", enteredAt: new Date("2026-12-01T12:00:00.000Z"), releasedAtList: [new Date("2026-11-15T12:00:00.000Z")] }),
    seed("0d130300-0000-4000-8000-000000000066", { status: "AUCTIONED", enteredAt: new Date("2026-11-20T12:00:00.000Z"), releasedAtList: [new Date("2026-12-05T12:00:00.000Z")] }),
  ]);
  const service = new ProcessReportService(repo);
  for (const group of ["entered", "exited", "still_in_yard", "auction_exit"] as const) {
    const result = await service.queryMovements(actorA, movementFilters({ group, from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
    assert.equal(result.pagination.total, result.groups[group], group);
  }
  const still = await service.queryMovements(actorA, movementFilters({ group: "still_in_yard", from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
  assert.deepEqual(still.groups, { entered: 4, exited: 2, still_in_yard: 4, auction_exit: 1 });
});

test("M13-02 T-10: validação falha fechada com reason nomeado (A17, A18)", () => {
  assert.equal(reasonOf(() => parseProcessReportFilters({ from: "2026-11-01" })), "period_incomplete");
  assert.equal(reasonOf(() => parseProcessReportFilters({ from: "2026-11-02", to: "2026-11-01" })), "period_invalid");
  assert.equal(reasonOf(() => parseProcessReportFilters({ group: "exited", date_type: "entry" })), "group_date_type_conflict");
  assert.equal(reasonOf(() => parseProcessReportFilters({ group: "exited" })), "period_incomplete");
  assert.equal(reasonOf(() => parseProcessReportGroup({ group: "voando" })), "group_invalid");
  assert.equal(reasonOf(() => parseProcessReportFilters({ status: "NAO_EXISTE" })), "status_invalid");
  assert.equal(reasonOf(() => parseRemovalsFilters({ status: "ACTIVE_CUSTODY" })), "status_invalid");
});

test("M13-02 T-11: payment com dois carimbos distintos — comportamento declarado (§3.5)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [
    seed("0d130300-0000-4000-8000-000000000071", {
      status: "ACTIVE_CUSTODY",
      enteredAt: ENTERED,
      settledAtList: [new Date("2026-10-25T12:00:00.000Z"), new Date("2026-11-18T12:00:00.000Z")],
    }),
  ]);
  const service = new ProcessReportService(repo);
  const result = await service.queryMovements(actorA, movementFilters({ dateType: "payment", from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
  assert.deepEqual(result.items.map((item) => item.id), ["0d130300-0000-4000-8000-000000000071"]);
});

test("M13-02 T-12: portas de permissão (A9)", async () => {
  resetProcessReportRuntimeForTests();
  getMemoryProcessReportRepositoryForTests().setProcesses(TENANT_A, [seed("0d130300-0000-4000-8000-000000000081")]);
  await withServer(async (base) => {
    const listUrl = `${base}/api/v1/reports/process-movements`;
    const exportUrl = `${base}/api/v1/reports/process-movements/export`;
    const withoutRead = await fetch(listUrl, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:export" } });
    assert.equal(withoutRead.status, 403);
    const readOnly = await fetch(exportUrl, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read" } });
    assert.equal(readOnly.status, 403);
    const auditor = await fetch(exportUrl, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "auditor", "x-permissions": "reports:read" } });
    assert.equal(auditor.status, 403);
    const exportSemMoney = await fetch(exportUrl, { headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_A, "x-role": "manager", "x-permissions": "reports:read,reports:export", "x-missing-test": "reports:money:read" } });
    assert.equal(exportSemMoney.status, 200);
  });
});
test("M13-02 T-13: exportação é a mesma consulta da tela e a auditoria é allowlist (A7, A8)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [
    seed("0d130300-0000-4000-8000-000000000091"),
    seed("0d130300-0000-4000-8000-000000000092", { plate: "ABC2D23", ownerName: "Outro Proprietario" }),
  ]);
  const service = new ProcessReportService(repo);
  const listed = await service.queryMovements(actorA, movementFilters(), { limit: 50, offset: 0 });
  const exported = await service.exportReport(actorA, movementFilters(), "csv", "process_movements");
  assert.equal(exported.status, 200);
  if (exported.status !== 200) return;
  const csv = exported.file.body.toString("utf8").replace(/^\ufeff/, "");
  const lines = csv.trimEnd().split("\r\n");
  assert.equal(lines.length, 4);
  assert.deepEqual(lines[0]!.split(";"), ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Status", "Pátio", "Entrada", "Saída"]);
  assert.equal(listed.items.length, exported.file.rowCount);
  const rows = await service.queryMovements(actorA, movementFilters({ sortBy: "entered_at", sortDir: "desc" }), { limit: 50, offset: 0 });
  assert.deepEqual(rows.items.map((item) => item.plate), lines.slice(1, -1).map((line) => line.split(";")[0]));
  assert.match(lines.at(-1)!, /^Total de Veículos;2;/);
  const metadata = repo.audits[0]?.metadata ?? {};
  assert.deepEqual(Object.keys(metadata).sort(), [
    "report", "group", "date_type", "from", "to_exclusive", "branch_id", "yard_id", "uop_id",
    "profile_id", "vehicle_type_id", "status", "supplier_id", "tow_driver_id", "format", "record_count",
  ].sort());
  assert.equal(metadata.record_count, 2);
  assert.ok(!Object.hasOwn(metadata, "plate"));
  assert.ok(!Object.hasOwn(metadata, "owner_name"));
  assert.ok(!Object.hasOwn(metadata, "driver_name"));
  assert.ok(!Object.hasOwn(metadata, "tenant_id"));
});

test("M13-02 T-14: job de exportação — 202, dono, expiração, falha e rota certa", async () => {
  const TENANT_C = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  class FailingBigRepository extends InMemoryProcessReportRepository {
    override async listMovements(input: ProcessMovementQuery): Promise<ProcessMovementRepositoryResult> {
      if (input.limit === 1) return { items: [], total: SYNC_EXPORT_LIMIT + 1 };
      throw new Error("falha proposital no paginador");
    }
  }
  const service = new ProcessReportService(new FailingBigRepository());
  const queued = await service.exportReport(actorA, movementFilters(), "csv", "process_movements");
  assert.equal(queued.status, 202);
  if (queued.status !== 202) return;
  const foreign: ReportActor = { ...actorA, tenantId: TENANT_C, permissions: ["reports:read", "reports:export"] };
  await assert.rejects(
    async () => service.getExport(foreign, queued.jobId, "process_movements"),
    (error: unknown) => error instanceof ReportError && error.statusCode === 404 && error.reason === "export_not_found",
  );
  await assert.rejects(
    async () => service.getExport(actorA, queued.jobId, "removals"),
    (error: unknown) => error instanceof ReportError && error.statusCode === 404 && error.reason === "export_not_found",
  );
  let failed = false;
  for (let attempt = 0; attempt < 50 && !failed; attempt += 1) {
    try {
      const state = service.getExport(actorA, queued.jobId, "process_movements");
      assert.ok(state.status === 202 || state.status === 200);
      await new Promise((resolve) => setTimeout(resolve, 5));
    } catch (error) {
      if (error instanceof ReportError && error.statusCode === 503 && error.reason === "export_failed") {
        failed = true;
      } else {
        throw error;
      }
    }
  }
  assert.equal(failed, true);

  const store = new ExportJobStore();
  const storedId = store.enqueue(TENANT_A, USER_A, "process_movements");
  const originalNow = Date.now;
  Date.now = () => originalNow() + 15 * 60_000 + 1;
  try {
    assert.equal(store.get(storedId, actorA, "process_movements"), null);
  } finally {
    Date.now = originalNow;
  }
});

test("M13-02 T-15: isolamento por tenant e escopo fail-closed (A9, A10)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [seed("0d130300-0000-4000-8000-0000000000a1")]);
  repo.setProcesses(TENANT_B, [seed("0d130300-0000-4000-8000-0000000000b1", { plate: "ZZZ9Z99" })]);
  const service = new ProcessReportService(repo);
  const visible = await service.queryMovements(actorA, movementFilters(), { limit: 50, offset: 0 });
  assert.deepEqual(visible.items.map((item) => item.id), ["0d130300-0000-4000-8000-0000000000a1"]);
  assert.ok(!JSON.stringify(visible).includes("ZZZ9Z99"));

  const scopedRepo = new InMemoryProcessReportRepository();
  const scopedService = new ProcessReportService(scopedRepo, {
    async listByUserForTenant() { return [{ scope_type: "BRANCH", branch_id: BRANCH_A }]; },
  });
  await assert.rejects(
    scopedService.queryMovements(actorA, movementFilters({ branchId: BRANCH_B }), { limit: 50, offset: 0 }),
    (error: unknown) => error instanceof ReportError && error.statusCode === 403 && error.reason === "scope_forbidden",
  );
  assert.equal(scopedRepo.lastMovementsQuery, undefined);
});

test("M13-02 T-16: dado pessoal mascarado no servidor (A11)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [seed("0d130300-0000-4000-8000-0000000000c1")]);
  const service = new ProcessReportService(repo);
  const masked = await service.queryMovements(actorA, movementFilters(), { limit: 50, offset: 0 });
  assert.equal(masked.items[0]?.ownerName, maskName("Proprietario Teste"));
  assert.notEqual(masked.items[0]?.ownerName, "Proprietario Teste");

  const personalActor: ReportActor = { ...actorA, permissions: ["reports:read", "reports:export", "parties:read_personal"] };
  const personal = await service.queryMovements(personalActor, movementFilters(), { limit: 50, offset: 0 });
  assert.equal(personal.items[0]?.ownerName, "Proprietario Teste");

  const raw = await repo.listMovements({ tenantId: TENANT_A, ...movementFilters(), limit: 50, offset: 0 });
  const file = buildProcessMovementsExport("csv", raw.items, false);
  const body = file.body.toString("utf8");
  assert.ok(!body.includes("Proprietario Teste"));
  assert.ok(body.includes(maskName("Proprietario Teste") ?? ""));
});
test("M13-02 T-18: nenhum valor monetário sai neste bloco (A15)", async () => {
  const repo = new InMemoryProcessReportRepository();
  repo.setProcesses(TENANT_A, [seed("0d130300-0000-4000-8000-0000000000d1")]);
  const service = new ProcessReportService(repo);
  const dto = await service.queryMovements(actorA, movementFilters(), { limit: 50, offset: 0 });
  const keys = collectKeys(dto);
  const forbidden = keys.filter((key) => /(valor|amount|money|fee|price|settled|paid)/i.test(key));
  assert.deepEqual(forbidden, []);
  assert.ok(keys.some((key) => key.endsWith(".totalVehicles")));
  assert.ok(!MOVEMENT_HEADERS.some((header) => /(valor|total|r\$)/i.test(header)));
  assert.ok(!REMOVAL_HEADERS.some((header) => /(valor|total|r\$)/i.test(header)));
});

test("M13-02 T-19: catálogo, contrato de censo e forma da migração (A14)", () => {
  const roles = [
    "super_admin", "platform_admin", "tenant_admin", "manager", "operator", "auditor",
    "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator",
    "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager",
    "legacy_unit_authority_manager",
  ];
  assert.ok(PERMISSION_CATALOG.includes("screen:reports.processMovements"));
  assert.ok(PERMISSION_CATALOG.includes("screen:reports.removals"));
  for (const role of roles) {
    assert.ok(ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS].includes("screen:reports.processMovements"), role);
    assert.ok(ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS].includes("screen:reports.removals"), role);
  }
  for (const role of ["finance", "legacy_finance", "inventory", "field_technician", "support"] as const) {
    assert.ok(!ROLE_PERMISSIONS[role].includes("screen:reports.processMovements"), role);
    assert.ok(!ROLE_PERMISSIONS[role].includes("screen:reports.removals"), role);
  }

  const fixture = JSON.parse(readFileSync("tests/fixtures/census-contracts/rbac/changes/b-leg-m13-02-reports-movement-screens-rbac.json", "utf8")) as { operations: { kind: string; role: string; permission: string }[] };
  for (const role of roles) {
    const grants = fixture.operations.filter((operation) => operation.kind === "grant" && operation.role === role);
    assert.equal(grants.length, 2, role);
    assert.deepEqual(new Set(grants.map((operation) => operation.permission)), new Set(["screen:reports.processMovements", "screen:reports.removals"]));
  }

  const sql = readFileSync("prisma/migrations/20261211210000_grant_reports_movement_screens/migration.sql", "utf8").replace(/\r/g, "");
  assert.match(sql, /BEGIN;/);
  assert.match(sql, /WHERE r\.tenant_id IS NULL/);
  assert.equal((sql.match(/ON CONFLICT \(key\) DO NOTHING;/g) ?? []).length, 2);
  assert.equal((sql.match(/ON CONFLICT \(role_id, permission_id\) DO NOTHING;/g) ?? []).length, 1);
  assert.doesNotMatch(sql, /(?:DROP|TRUNCATE|DELETE\s+FROM)/i);
  assert.match(sql, /\nCOMMIT;\s*$/);
  const block = sql.match(/r\.key IN \(([\s\S]*?)\)\s*\n\s*AND p\.key IN/);
  assert.ok(block, "bloco de papéis da migração");
  const sqlRoles = [...block![1]!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
  assert.deepEqual(sqlRoles.sort(), [...roles].sort());
});

test("M13-02 T-20: rotas novas classificadas no censo de módulos (A16)", () => {
  const snapshot = JSON.parse(readFileSync("tests/fixtures/san3-18-route-modules.json", "utf8")) as Record<string, string>;
  for (const key of [
    "GET /api/v1/reports/process-movements",
    "GET /api/v1/reports/process-movements/export",
    "GET /api/v1/reports/process-movements/exports/:exportJobId",
    "GET /api/v1/reports/removals",
    "GET /api/v1/reports/removals/export",
    "GET /api/v1/reports/removals/exports/:exportJobId",
  ]) {
    assert.equal(snapshot[key], "{patios}", key);
  }
  assert.ok(ROUTE_MODULE_OVERRIDES.some((override) => override.pattern === "/reports/process-movements" && override.modules?.includes("patios")));
  assert.ok(ROUTE_MODULE_OVERRIDES.some((override) => override.pattern === "/reports/removals" && override.modules?.includes("patios")));
});