import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { toImpoundProcessDto } from "../src/modules/impound/impound.dto.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { scopeFromPersistedRows } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { RemovalPartyReader } from "../src/modules/impound/impound.removal-parties.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { InMemoryProcessReportRepository, type ProcessMovementSeed } from "../src/modules/reports/report.process.repository.js";
import { ProcessReportService } from "../src/modules/reports/report.process.service.js";
import { parseProcessReportFilters } from "../src/modules/reports/report.process.validators.js";
import { ReportError, type ReportActor } from "../src/modules/reports/report.types.js";
import { memoryVehicleTypeId } from "./helpers/tipo-de-veiculo.js";

// B-LEG-M09-06 (G-CAMPOS) — prestador, guincheiro e credencial da autoridade no processo, e os filtros das três
// saídas. O recorte de verdade (rota, papel sem bypass) está na suíte com PostgreSQL. Dados sintéticos.

const [ACTIVE, OTHER, STOPPED, DRIVER, DRIVER_OTHER, DRIVER_STOPPED, CRED, CRED_SUSPENDED, CRED_REVOKED, HIDDEN] = Array.from({ length: 10 }, () => randomUUID()) as string[] as [string, string, string, string, string, string, string, string, string, string];

const [YARD_IN, YARD_OUT, CRED_IN, CRED_OUT] = Array.from({ length: 4 }, () => randomUUID()) as [string, string, string, string];

/** `yards` = alcance de quem grava (ausente: organização inteira). `duringWrite` muda o cadastro entre a conferência e a gravação. */
function stage(yards?: readonly string[]) {
  const suppliers = new Map([[ACTIVE, { isActive: true }], [OTHER, { isActive: true }], [STOPPED, { isActive: false }]]);
  const drivers = new Map([
    [DRIVER, { isActive: true, supplierId: ACTIVE }], [DRIVER_OTHER, { isActive: true, supplierId: OTHER }], [DRIVER_STOPPED, { isActive: false, supplierId: ACTIVE }],
  ]);
  const credentials = new Map([
    [CRED, { status: "ACTIVE", yardId: null as string | null }], [CRED_SUSPENDED, { status: "SUSPENDED", yardId: null }], [CRED_REVOKED, { status: "REVOKED", yardId: null }],
    [CRED_IN, { status: "ACTIVE", yardId: YARD_IN }], [CRED_OUT, { status: "ACTIVE", yardId: YARD_OUT }],
  ]);
  const reach = { rows: yards?.map((yard) => ({ scope_type: "YARD", yard_id: yard })) ?? [{ scope_type: "ORGANIZATION" }] };
  const reader: RemovalPartyReader = {
    findSupplier: async (_actor, id) => suppliers.get(id),
    findTowDriver: async (_actor, id) => drivers.get(id),
    findAuthorityCredential: async (_actor, id) => credentials.get(id),
    readReach: async () => scopeFromPersistedRows(reach.rows as never),
  };
  const actor: ImpoundActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:create", "impound:read", "impound:update"] };
  const none = undefined;
  const repository = new InMemoryImpoundRepository();
  // A gravação com banco chama a conferência com o processo já travado; aqui, o mesmo passo, com o cadastro mudando antes dele.
  const race: { duringWrite?: () => void } = {};
  const { createProcess, updateProcess } = { createProcess: repository.createProcess.bind(repository), updateProcess: repository.updateProcess.bind(repository) };
  repository.createProcess = async (input) => { race.duringWrite?.(); await input.checkRemovalParties?.({} as never); return createProcess(input); };
  repository.updateProcess = async (input) => {
    race.duringWrite?.();
    await input.checkRemovalParties?.({} as never, await repository.findProcessById(input.tenantId, input.processId));
    return updateProcess(input);
  };
  const service = new ImpoundService(repository, none, { listByUserForTenant: async () => reach.rows as never }, none, none, {
    findById: async () => undefined, findYardBranchId: async () => undefined, list: async () => ({ items: [], total: 0, limit: 1, offset: 0 }),
  } as never, none, none, none, none, none, none, none, none, reader);
  const body = (overrides: Record<string, unknown> = {}) => ({
    profile_id: randomUUID(), yard_id: randomUUID(), vehicle_type_id: memoryVehicleTypeId(actor.tenantId), origin_authority: "Autoridade Municipal",
    vehicle_plate: `R${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`, owner_name: "Proprietário de teste", vehicle_brand: "Fabricante",
    vehicle_model: "Modelo", vehicle_color: "Cor", removal_document_number: "REM-1", ...overrides,
  });
  // A correção de dados só vale com a entrada confirmada; aqui basta o estado de partida.
  const confirmed = async (overrides: Record<string, unknown>) => {
    const created = await service.create(actor, body(overrides));
    const stored = (repository as unknown as { processes: Map<string, ImpoundProcess> }).processes;
    for (const [key, value] of stored) if (value.id === created.id) stored.set(key, { ...value, status: "ACTIVE_CUSTODY" });
    return created.id;
  };
  return { service, actor, body, suppliers, drivers, credentials, reach, race, confirmed };
}

async function refused(run: Promise<unknown>): Promise<[number, string]> {
  const error = await run.then(() => assert.fail("era para recusar"), (caught: unknown) => caught);
  assert.ok(error instanceof ImpoundError, String(error));
  assert.doesNotMatch(error.message, /supplier|tow|credential|tenant/i, "mensagem sem termo técnico");
  return [error.statusCode, error.reason];
}

test("abertura grava e devolve prestador, guincheiro e credencial", async () => {
  const { service, actor, body } = stage();
  const created = await service.create(actor, body({ supplier_id: ACTIVE, tow_driver_id: DRIVER, authority_credential_id: CRED }));
  const dto = toImpoundProcessDto(await service.get(actor, created.id));
  assert.deepEqual([dto.supplierId, dto.towDriverId, dto.authorityCredentialId], [ACTIVE, DRIVER, CRED]);
  const empty = toImpoundProcessDto(await service.create(actor, body()));
  assert.deepEqual([empty.supplierId, empty.towDriverId, empty.authorityCredentialId], [null, null, null]);
});

test("abertura recusa com o motivo nomeado e não grava nada", async () => {
  const { service, actor, body } = stage();
  const cases: Array<[Record<string, unknown>, [number, string]]> = [
    [{ supplier_id: ACTIVE, tow_driver_id: DRIVER_OTHER }, [422, "tow_driver_supplier_mismatch"]],
    [{ tow_driver_id: DRIVER }, [422, "tow_driver_supplier_mismatch"]],
    [{ supplier_id: STOPPED }, [422, "supplier_inactive"]],
    [{ supplier_id: ACTIVE, tow_driver_id: DRIVER_STOPPED }, [422, "tow_driver_inactive"]],
    [{ authority_credential_id: CRED_SUSPENDED }, [422, "authority_credential_inactive"]],
    [{ authority_credential_id: CRED_REVOKED }, [422, "authority_credential_inactive"]],
    [{ supplier_id: HIDDEN }, [404, "supplier_not_found"]],
    [{ supplier_id: ACTIVE, tow_driver_id: HIDDEN }, [404, "tow_driver_not_found"]],
    [{ authority_credential_id: HIDDEN }, [404, "authority_credential_not_found"]],
  ];
  for (const [overrides, expected] of cases) assert.deepEqual(await refused(service.create(actor, body(overrides))), expected, JSON.stringify(overrides));
  assert.equal((await service.list(actor, {})).total, 0);
});

test("correção: troca o par inteiro, retira com vazio e confere o par final", async () => {
  const { service, actor, confirmed, suppliers } = stage();
  const id = await confirmed({ supplier_id: ACTIVE, tow_driver_id: DRIVER, authority_credential_id: CRED });
  const now = async () => { const row = await service.get(actor, id); return [row.supplierId, row.towDriverId, row.authorityCredentialId]; };
  assert.deepEqual(await refused(service.update(actor, id, { supplier_id: OTHER })), [422, "tow_driver_supplier_mismatch"], "trocar só o prestador");
  assert.deepEqual(await refused(service.update(actor, id, { supplier_id: null })), [422, "tow_driver_supplier_mismatch"], "retirar só o prestador");
  assert.deepEqual(await refused(service.update(actor, id, { tow_driver_id: DRIVER_OTHER })), [422, "tow_driver_supplier_mismatch"]);
  assert.deepEqual(await refused(service.update(actor, id, { supplier_id: STOPPED, tow_driver_id: null })), [422, "supplier_inactive"]);
  assert.deepEqual(await refused(service.update(actor, id, { authority_credential_id: CRED_REVOKED })), [422, "authority_credential_inactive"]);
  assert.deepEqual(await refused(service.update(actor, id, { supplier_id: HIDDEN })), [404, "supplier_not_found"]);
  assert.deepEqual(await now(), [ACTIVE, DRIVER, CRED], "recusa não grava");

  // Cadastro inativado depois: corrigir outro campo, ou reenviar o mesmo valor, segue valendo.
  suppliers.set(ACTIVE, { isActive: false });
  assert.equal((await service.update(actor, id, { vehicle_brand: "Outra", supplier_id: ACTIVE })).vehicleBrand, "Outra");

  await service.update(actor, id, { supplier_id: OTHER, tow_driver_id: DRIVER_OTHER });
  assert.deepEqual(await now(), [OTHER, DRIVER_OTHER, CRED]);
  await service.update(actor, id, { supplier_id: null, tow_driver_id: "", authority_credential_id: null });
  assert.deepEqual(await now(), [undefined, undefined, undefined]);
  await service.update(actor, id, { supplierId: ACTIVE }).then(() => assert.fail("inativo"), (error: ImpoundError) => assert.equal(error.reason, "supplier_inactive"));
});

test("credencial fora do alcance de quem grava é recusada igual à inexistente, na abertura e na correção", async () => {
  const { service, actor, body, confirmed } = stage([YARD_IN]);
  const mine = (over: Record<string, unknown>) => body({ yard_id: YARD_IN, ...over });
  const id = await confirmed({ yard_id: YARD_IN, authority_credential_id: CRED_IN });
  for (const credential of [CRED_OUT, CRED, HIDDEN]) {
    assert.deepEqual(await refused(service.create(actor, mine({ authority_credential_id: credential }))), [404, "authority_credential_not_found"]);
    assert.deepEqual(await refused(service.update(actor, id, { authority_credential_id: credential })), [404, "authority_credential_not_found"]);
  }
  assert.equal((await service.get(actor, id)).authorityCredentialId, CRED_IN, "recusa não grava");
  assert.equal((await service.list(actor, {})).total, 1);
  const wide = stage();
  assert.equal((await wide.service.create(wide.actor, wide.body({ authority_credential_id: CRED_OUT }))).authorityCredentialId, CRED_OUT, "organização inteira alcança");
});

test("cadastro que muda entre a conferência e a gravação é visto por quem grava, e nada é gravado", async () => {
  type Stage = ReturnType<typeof stage>;
  const cases: Array<[string, (s: Stage) => void, Record<string, unknown>, [number, string]]> = [
    ["prestador inativado", (s) => s.suppliers.set(OTHER, { isActive: false }), { supplier_id: OTHER, tow_driver_id: DRIVER_OTHER }, [422, "supplier_inactive"]],
    ["guincheiro trocou de prestador", (s) => s.drivers.set(DRIVER_OTHER, { isActive: true, supplierId: ACTIVE }), { supplier_id: OTHER, tow_driver_id: DRIVER_OTHER }, [422, "tow_driver_supplier_mismatch"]],
    ["credencial suspensa", (s) => s.credentials.set(CRED_IN, { status: "SUSPENDED", yardId: YARD_IN }), { authority_credential_id: CRED_IN }, [422, "authority_credential_inactive"]],
    ["alcance reduzido", (s) => { s.reach.rows = [{ scope_type: "YARD", yard_id: YARD_OUT }]; }, { authority_credential_id: CRED_IN }, [404, "authority_credential_not_found"]],
  ];
  for (const [label, change, over, expected] of cases) {
    const opening = stage();
    opening.race.duringWrite = () => change(opening);
    assert.deepEqual(await refused(opening.service.create(opening.actor, opening.body(over))), expected, `abertura: ${label}`);
    for (const extra of [{}, { entered_at: new Date(Date.now() - 1000).toISOString(), entry_date_reason: "Conferido" }]) {
      const editing = stage();
      const actor = { ...editing.actor, permissions: [...editing.actor.permissions, "impound:correct_entry_date" as const] };
      const id = await editing.confirmed({ supplier_id: ACTIVE, tow_driver_id: DRIVER });
      editing.race.duringWrite = () => change(editing);
      assert.deepEqual(await refused(editing.service.update(actor, id, { ...over, ...extra })), expected, `correção: ${label} ${Object.keys(extra).length}`);
      editing.reach.rows = [{ scope_type: "ORGANIZATION" }];
      const row = await editing.service.get(editing.actor, id);
      assert.deepEqual([row.supplierId, row.towDriverId, row.authorityCredentialId], [ACTIVE, DRIVER, undefined], label);
    }
  }
});

test("lista: filtros por prestador e guincheiro, sozinhos e juntos; id malformado é 400", async () => {
  const { service, actor, body } = stage();
  const mine = await service.create(actor, body({ supplier_id: ACTIVE, tow_driver_id: DRIVER }));
  const noDriver = await service.create(actor, body({ supplier_id: ACTIVE }));
  const other = await service.create(actor, body({ supplier_id: OTHER, tow_driver_id: DRIVER_OTHER }));
  await service.create(actor, body());
  const ids = async (query: Record<string, unknown>) => (await service.list(actor, query)).items.map((item) => item.id).sort();
  assert.deepEqual(await ids({ supplier_id: ACTIVE }), [mine.id, noDriver.id].sort());
  assert.deepEqual(await ids({ tow_driver_id: DRIVER_OTHER }), [other.id]);
  assert.deepEqual(await ids({ supplier_id: ACTIVE, tow_driver_id: DRIVER }), [mine.id]);
  assert.deepEqual(await ids({ supplier_id: ACTIVE, tow_driver_id: DRIVER_OTHER }), []);
  await assert.rejects(service.list(actor, { supplier_id: "x" }), (error: ImpoundError) => error.statusCode === 400);
});

const seed = (id: string, over: Partial<ProcessMovementSeed>): ProcessMovementSeed => ({
  id, status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T12:00:00.000Z"), releasedAtList: [], settledAtList: [], plate: "ABC1D23", unidentified: false,
  brand: null, model: null, drv: null, driverName: null, ownerName: null, yardId: null, yardName: null, branchId: null, branchName: null, uopId: null, uopName: null,
  profileId: null, profileName: null, originAuthority: "Autoridade Municipal", vehicleTypeId: null, vehicleTypeName: null, ...over,
} as ProcessMovementSeed);

test("relatório de movimentos: tabela, contagem dos grupos e arquivo usam os mesmos dois filtros", async () => {
  const repository = new InMemoryProcessReportRepository();
  const service = new ProcessReportService(repository);
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["reports:read", "reports:export"], explicitPermissions: true } as ReportActor;
  repository.setProcesses(actor.tenantId, [
    seed("mine", { supplierId: ACTIVE, towDriverId: DRIVER }), seed("noDriver", { supplierId: ACTIVE }), seed("other", { supplierId: OTHER, towDriverId: DRIVER_OTHER }), seed("none", {}),
  ]);
  const period = { from: "2026-11-01", to: "2026-11-30" };
  for (const [query, total] of [[{ supplier_id: ACTIVE }, 2], [{ supplier_id: ACTIVE, tow_driver_id: DRIVER }, 1], [{ tow_driver_id: DRIVER_OTHER }, 1], [{}, 4]] as const) {
    const filters = parseProcessReportFilters({ ...period, ...query });
    const view = await service.queryMovements(actor, filters, { limit: 20, offset: 0 });
    const label = JSON.stringify(query);
    assert.equal(view.pagination.total, total, label);
    assert.equal(view.groups.entered, total, label);
    await service.exportReport(actor, filters, "csv", "process_movements");
    const audit = repository.audits.at(-1)!.metadata as Record<string, unknown>;
    assert.deepEqual([audit.record_count, audit.supplier_id, audit.tow_driver_id], [total, (query as Record<string, string>).supplier_id ?? null, (query as Record<string, string>).tow_driver_id ?? null], label);
  }
  for (const field of ["supplier_id", "tow_driver_id"]) {
    assert.throws(() => parseProcessReportFilters({ ...period, [field]: "x" }), (error: ReportError) => error.reason === `${field}_invalid`);
  }
});
