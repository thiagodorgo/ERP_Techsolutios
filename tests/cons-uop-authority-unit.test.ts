// O campo UOP da abertura usa o cadastro Órgãos e unidades; o processo antigo segue lido pela UOP de filial.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { getMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { getMemoryBranchRepositoryForTests, resetBranchRuntimeForTests } from "../src/modules/branches/branch.service.js";
import { toImpoundProcessDto } from "../src/modules/impound/impound.dto.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { InMemoryProcessReportRepository } from "../src/modules/reports/report.process.repository.js";
import { ProcessReportService } from "../src/modules/reports/report.process.service.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

const units = getMemoryAuthorityUnitRepository();
const actor = (tenantId = randomUUID()): ImpoundActorContext => ({ tenantId, userId: randomUUID(), permissions: ["impound:read", "impound:create"] }) as unknown as ImpoundActorContext;
const refused = (status: number, reason: string) => (error: unknown) => error instanceof ImpoundError && error.statusCode === status && error.reason === reason;

function service() {
  resetImpoundRuntimeForTests();
  resetBranchRuntimeForTests();
  units.reset();
  return createMemoryImpoundService();
}

const unit = async (tenantId: string, name: string, yardId: string | null, kind: "UOP" | "DELEGACIA" = "UOP") =>
  (await units.create({ tenantId, kind, name, parentUnitId: null, defaultYardId: yardId, createdBy: null })).id;

const entry = (who: ImpoundActorContext, yardId: string, extra: Record<string, unknown> = {}) => withVehicleType(who, {
  profile_id: randomUUID(), origin_authority: "Autoridade Municipal", vehicle_plate: "ABC1D23", vehicle_brand: "Fiat", owner_name: "Proprietário de teste",
  vehicle_model: "Uno", vehicle_color: "Prata", removal_document_number: "REM-1", yard_id: yardId, ...extra,
});

test("a abertura oferece, grava e devolve a unidade de Órgãos e unidades", async () => {
  const impound = service();
  const who = actor();
  const yardId = randomUUID();
  const norte = await unit(who.tenantId, "UOP Norte", yardId);
  await unit(who.tenantId, "Delegacia do pátio", yardId, "DELEGACIA");
  await unit(who.tenantId, "UOP de outro pátio", randomUUID());

  const only = await impound.listBranchOptions(who, { yard_id: yardId });
  assert.deepEqual([only.uops, only.defaultUopId], [[{ id: norte, name: "UOP Norte" }], norte]);

  const livre = await unit(who.tenantId, "UOP sem pátio", null);
  const options = await impound.listBranchOptions(who, { yard_id: yardId });
  assert.deepEqual(options.uops.map(({ id }) => id), [norte, livre], "sem ligação a pátio nenhum, a unidade vale para todos");
  assert.equal(options.defaultUopId, norte, "a unidade sem pátio nunca vem escolhida");

  const chosen = await impound.create(who, entry(who, yardId, { uop_id: livre }));
  assert.deepEqual([chosen.authorityUnitId, chosen.uopId], [livre, undefined]);
  const dto = toImpoundProcessDto(await impound.get(who, chosen.id));
  assert.deepEqual([dto.uopId, dto.uopName], [livre, "UOP sem pátio"]);
  const inherited = await impound.create(who, entry(who, yardId, { vehicle_plate: "ABC1D24" }));
  assert.equal(inherited.authorityUnitId, norte);
  assert.deepEqual((await impound.list(who, { uop_id: norte })).items.map((item) => [item.id, item.uopName]), [[inherited.id, "UOP Norte"]]);
});

test("a abertura recusa unidade de outra organização, de outro pátio, inativa ou de outro tipo", async () => {
  const impound = service();
  const who = actor();
  const yardId = randomUUID();
  const inactive = await unit(who.tenantId, "UOP parada", yardId);
  await units.update(who.tenantId, inactive, { isActive: false });
  const cases: readonly (readonly [string, number, string])[] = [
    [await unit(randomUUID(), "UOP alheia", yardId), 404, "not_found"],
    [await unit(who.tenantId, "UOP longe", randomUUID()), 400, "uop_yard_mismatch"],
    [inactive, 422, "uop_inactive"],
    [await unit(who.tenantId, "Delegacia", yardId, "DELEGACIA"), 400, "invalid_unit_kind"],
  ];
  for (const [id, status, reason] of cases) {
    await assert.rejects(impound.create(who, entry(who, yardId, { uop_id: id })), refused(status, reason), reason);
  }
  assert.equal((await impound.list(who, {})).total, 0);
});

test("o processo antigo segue com o nome e o filtro da UOP de filial, que a abertura não oferece mais", async () => {
  const impound = service();
  const who = actor();
  const yardId = randomUUID();
  const former = await getMemoryBranchRepositoryForTests().create({ tenantId: who.tenantId, name: "UOP antiga", code: "UOP-1", kind: "UOP", status: "active", yardId });
  const now = new Date();
  const id = randomUUID();
  getMemoryImpoundRepositoryForTests().seedProcessForTests({
    id, tenantId: who.tenantId, yardId, profileId: randomUUID(), uopId: former.id, vehiclePlate: "OLD1A11", vehicleUnidentified: false,
    status: "ACTIVE_CUSTODY", originAuthority: "Autoridade", custodySeqHead: 0, createdAt: now, updatedAt: now,
  });
  const dto = toImpoundProcessDto(await impound.get(who, id));
  assert.deepEqual([dto.uopId, dto.uopName], [former.id, "UOP antiga"]);
  assert.deepEqual((await impound.list(who, { uop_id: former.id })).items.map((item) => item.id), [id]);
  const options = await impound.listBranchOptions(who, { yard_id: yardId });
  assert.deepEqual([options.uops, options.defaultUopId, options.formerUops.map((uop) => uop.id)], [[], undefined, [former.id]]);
});

test("em Entradas e saídas, a unidade só estreita o alcance e a UOP de filial sem concessão segue recusada", async () => {
  service();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const own = await unit(tenantId, "UOP Norte", yardId);
  const foreign = await unit(randomUUID(), "UOP alheia", yardId);
  const repository = new InMemoryProcessReportRepository();
  const reports = new ProcessReportService(repository, { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardId }] as never });
  const who = { tenantId, userId: randomUUID(), permissions: ["reports:read"] } as never;
  const query = (uopId: string) => reports.queryMovements(who, { group: "all", dateType: "entry", uopId } as never, { limit: 10, offset: 0 });
  await query(own);
  assert.deepEqual([repository.lastMovementsQuery?.uopId, repository.lastMovementsQuery?.allowedYardIds], [own, [yardId]]);
  for (const id of [foreign, randomUUID()]) await assert.rejects(query(id), (error: unknown) => (error as { reason?: string }).reason === "scope_forbidden");
});
