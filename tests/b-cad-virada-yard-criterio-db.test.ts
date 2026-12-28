import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { projectYardCreation } from "../src/modules/legacy-import/importers/yard-creation.js";
import { persistLegacyYardCreation } from "../src/modules/legacy-import/importers/yard-persistence.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-16-db exige DATABASE_URL e banco migrado.");

const db = createPrismaClient(connectionString);
const sourceSystem = "synthetic_legacy";
let tenantId: string | undefined;
let importBatchId: string;
let branchId: string;
let yardGroupId: string;
let financialAccountId: string;
let actorUserId: string;

function inTenant<T>(work: Parameters<typeof withTenantRls<T>>[2]) {
  assert.ok(tenantId);
  return withTenantRls(db, tenantId, work);
}

function origin(sourceKey: string) {
  assert.ok(tenantId);
  return { tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: sourceKey };
}

function prepare(sourceKey: string, deleted = false) {
  const row = {
    pa_id: sourceKey,
    pa_empresa: "10",
    pa_descricao: `Pátio ${sourceKey}`,
    pa_endereco: "Rua do Pátio",
    pa_end_num: 42,
    pa_end_comp: "Fundos",
    pa_bairro: "Centro",
    pa_cidade: "São Paulo",
    pa_uf: "SP",
    pa_apagado: deleted ? "S" : "N",
  };
  const [decision] = projectYardCreation({
    patios: [row],
    validatedBranchByCompany: new Map([["10", branchId]]),
    criteriaByCompany: new Map([["10", {
      yardGroupId, financialAccountId, cityIbgeCode: "3550308", zipCode: "01001-000", timezone: "America/Sao_Paulo",
    }]]),
  });
  assert.ok(decision?.kind === "create");
  return { row, decision };
}

async function archive({ row }: ReturnType<typeof prepare>) {
  return inTenant((tx) => tx.historicalRecord.create({
    data: {
      ...origin(row.pa_id),
      record_class: "historical",
      period_state: "undetermined",
      payload: row,
      payload_schema_version: "patios@1",
      import_batch_id: importBatchId,
    },
  }));
}

function persist(
  decision: ReturnType<typeof prepare>["decision"],
  batchId = importBatchId,
  system = sourceSystem,
  confirmSharedAccount?: boolean,
  actor = actorUserId,
) {
  return inTenant((tx) => persistLegacyYardCreation(tx, {
    tenantId: origin(decision.sourceKey).tenant_id, sourceSystem: system, importBatchId: batchId,
    decision, actorUserId: actor, confirmSharedAccount,
  }));
}

async function assertNoCreation(sourceKey: string) {
  const source = origin(sourceKey);
  await inTenant(async (tx) => {
    assert.equal(await tx.yard.count({ where: { tenant_id: source.tenant_id, name: `Pátio ${sourceKey}` } }), 0);
    assert.equal(await tx.legacyRecordMap.count({ where: { ...source, target_model: "Yard" } }), 0);
  });
}

before(async () => {
  const slug = `f10b-yard-${randomUUID()}`;
  tenantId = (await db.tenant.create({ data: { name: "Virada de pátios", slug } })).id;
  const tenant_id = tenantId;
  await inTenant(async (tx) => {
    importBatchId = (await tx.legacyImportBatch.create({ data: {
      tenant_id, source_snapshot: slug, extractor_version: "1", transformer_version: "1",
      dictionary_version: "1", scope: "archive",
    } })).id;
    branchId = (await tx.branch.create({ data: { tenant_id, code: "F01", name: "Filial ativa", kind: "FILIAL" } })).id;
    yardGroupId = (await tx.yardGroup.create({ data: { tenant_id, name: "Grupo ativo" } })).id;
    actorUserId = (await tx.user.create({ data: {
      tenant_id, name: "Responsável pela virada", email: `${slug}@example.invalid`, status: "active",
    } })).id;
    await tx.userAccessScope.create({ data: {
      tenant_id, user_id: actorUserId, scope_type: "ORGANIZATION", created_by: actorUserId, updated_by: actorUserId,
    } });
    financialAccountId = (await tx.financialAccount.create({ data: { tenant_id, name: "Conta ativa" } })).id;
  });
});

after(async () => {
  try {
    const tenant_id = tenantId;
    if (tenant_id) {
      await inTenant(async (tx) => {
        await tx.legacyRecordMap.deleteMany({ where: { tenant_id } });
        await tx.auditLog.deleteMany({ where: { tenant_id } });
        await tx.userAccessScope.deleteMany({ where: { tenant_id } });
        await tx.yard.deleteMany({ where: { tenant_id } });
        await tx.historicalRecord.deleteMany({ where: { tenant_id } });
        await tx.legacyImportBatch.deleteMany({ where: { tenant_id } });
        await tx.yardGroup.deleteMany({ where: { tenant_id } });
        await tx.financialAccount.deleteMany({ where: { tenant_id } });
        await tx.branch.deleteMany({ where: { tenant_id } });
        await tx.user.deleteMany({ where: { tenant_id } });
      });
      await db.tenant.delete({ where: { id: tenant_id } });
    }
  } finally {
    await db.$disconnect();
  }
});

test("T-16-db: pátio completo grava todos os campos e o mapa; repetir conserva o destino e o cadastro", async () => {
  const input = prepare("007");
  await archive(input);
  const created = await persist(input.decision);
  assert.equal(created.kind, "persisted");
  assert.equal(created.created, true);
  assert.deepEqual(await persist({
    ...input.decision, payload: { ...input.decision.payload, name: "Nome novo", active: false },
  }), { kind: "persisted", yardId: created.yardId, created: false });

  const source = origin(input.row.pa_id);
  await inTenant(async (tx) => {
    const { tenant_id } = source;
    assert.deepEqual(await tx.yard.findMany({
      where: { tenant_id },
      select: {
        id: true, branch_id: true, yard_group_id: true, financial_account_id: true, name: true, address: true,
        timezone: true, active: true, city_ibge_code: true, zip_code: true, street: true, address_number: true,
        address_complement: true, address_neighborhood: true, address_city: true, address_state: true,
      },
    }), [{
      id: created.yardId, branch_id: branchId, yard_group_id: yardGroupId, financial_account_id: financialAccountId,
      name: "Pátio 007", address: "Rua do Pátio", timezone: "America/Sao_Paulo", active: true,
      city_ibge_code: "3550308", zip_code: "01001-000", street: "Rua do Pátio", address_number: "42",
      address_complement: "Fundos", address_neighborhood: "Centro", address_city: "São Paulo", address_state: "SP",
    }]);
    assert.deepEqual(await tx.legacyRecordMap.findMany({
      where: { ...source, target_model: "Yard" },
      select: { target_id: true, import_batch_id: true, source_key: true, source_key_normalized: true, relation_type: true },
    }), [{
      target_id: created.yardId, import_batch_id: importBatchId, source_key: "007", source_key_normalized: "7",
      relation_type: "1:1",
    }]);
  });
});

test("T-16-db: pa_apagado S grava pátio desativado e conserva o mesmo mapa na repetição", async () => {
  const input = prepare("008", true);
  await archive(input);
  const created = await persist(input.decision, importBatchId, sourceSystem, true);
  assert.equal(created.kind, "persisted");
  const { yardId } = created;
  assert.deepEqual(await persist(input.decision), { kind: "persisted", yardId, created: false });
  await inTenant(async (tx) => {
    const source = origin(input.row.pa_id);
    const yard = await tx.yard.findFirstOrThrow({ where: { tenant_id: source.tenant_id, id: yardId } });
    assert.equal(yard.active, false);
    const maps = await tx.legacyRecordMap.findMany({
      where: { ...source, target_model: "Yard" }, select: { target_id: true },
    });
    assert.deepEqual(maps, [{ target_id: yardId }]);
  });
});

test("T-16-db: sem acervo para a origem, recusa e não grava cadastro nem mapa", async () => {
  const input = prepare("009");
  await assert.rejects(persist(input.decision), /legacy_yard_archive_missing/);
  await archive(input);
  await assert.rejects(persist(input.decision, importBatchId, "another_legacy"), /legacy_yard_archive_missing/);
  await assertNoCreation(input.row.pa_id);
});

test("T-16-db: endereço e CEP vazios são recusados antes do cadastro e do mapa", async () => {
  const input = prepare("010");
  await archive(input);
  for (const [property, field] of [["address", "address"], ["zipCode", "zip_code"]] as const) {
    await assert.rejects(persist({
      ...input.decision, payload: { ...input.decision.payload, [property]: " " },
    }), { code: "creation_requirement_missing", field });
    await assertNoCreation(input.row.pa_id);
  }
});

test("T-16-db: filial, grupo e conta precisam estar ativos", async () => {
  const input = prepare("011");
  await archive(input);
  const { tenant_id } = origin(input.row.pa_id);
  const refs = await inTenant(async (tx) => ({
    branch: await tx.branch.create({ data: { tenant_id, code: "F02", name: "Filial inativa", kind: "FILIAL", status: "inactive" } }),
    group: await tx.yardGroup.create({ data: { tenant_id, name: "Grupo inativo", active: false } }),
    account: await tx.financialAccount.create({ data: { tenant_id, name: "Conta inativa", status: "inactive", is_active: false } }),
  }));

  for (const [property, value, error] of [
    ["branchId", refs.branch.id, { code: "creation_requirement_missing", field: "branch_id" }],
    ["yardGroupId", refs.group.id, { code: "YARD_GROUP_NOT_AVAILABLE", reason: "yard_group_not_available" }],
    ["financialAccountId", refs.account.id, { code: "YARD_ACCOUNT_INVALID", reason: "financial_account_inactive" }],
  ] as const) {
    await assert.rejects(persist({
      ...input.decision, payload: { ...input.decision.payload, [property]: value },
    }), error);
    await assertNoCreation(input.row.pa_id);
  }
});

test("T-16-db: erro da FK do mapa reverte o Yard e mantém o original arquivado", async () => {
  const input = prepare("012");
  const original = await archive(input);
  const { tenant_id } = origin(input.row.pa_id);
  const countAudits = () => inTenant((tx) => tx.auditLog.count({ where: { tenant_id, action: "yard.financial_account_changed" } }));
  const auditsBefore = await countAudits();
  await assert.rejects(persist(input.decision, randomUUID(), sourceSystem, true), { code: "P2003" });
  await assertNoCreation(input.row.pa_id);
  await inTenant(async (tx) => {
    const archived = await tx.historicalRecord.findFirstOrThrow({ where: { ...origin(input.row.pa_id), id: original.id } });
    assert.deepEqual(archived.payload, input.row);
  });
  assert.equal(await countAudits(), auditsBefore);
  const retried = await persist(input.decision, importBatchId, sourceSystem, true);
  assert.equal(retried.kind, "persisted");
  assert.equal(retried.created, true);
});

test("T-16-db: dois destinos para a origem recusam a criação sem escolher nem alterar o mapa", async () => {
  const input = prepare("013");
  await archive(input);
  const first = await persist(input.decision, importBatchId, sourceSystem, true);
  assert.equal(first.kind, "persisted");
  const other = prepare("014");
  await archive(other);
  const second = await persist(other.decision, importBatchId, sourceSystem, true);
  assert.equal(second.kind, "persisted");
  const source = origin(input.row.pa_id);
  const readMaps = () => inTenant((tx) => tx.legacyRecordMap.findMany({
    where: { ...source, target_model: "Yard" }, orderBy: { target_id: "asc" },
  }));
  await inTenant((tx) => tx.legacyRecordMap.create({ data: {
    ...source, source_key_normalized: "13", target_model: "Yard", target_id: second.yardId,
    relation_type: "1:1", import_batch_id: importBatchId,
  } }));

  const beforeMaps = await readMaps();
  assert.deepEqual(beforeMaps.map(({ target_id }) => target_id), [first.yardId, second.yardId].sort());
  await assert.rejects(persist(input.decision), /legacy_yard_map_ambiguous/);
  assert.deepEqual(await readMaps(), beforeMaps);
  const yardCount = await inTenant((tx) => tx.yard.count({ where: { tenant_id: source.tenant_id, name: input.row.pa_descricao } }));
  assert.equal(yardCount, 1);
});

test("T-16-db: sem ator, recusa até uma origem já mapeada", async () => {
  const input = prepare("015");
  await archive(input);
  const persistWithoutActor = () => persist(input.decision, importBatchId, sourceSystem, true, "");
  await assert.rejects(persistWithoutActor(), /legacy_yard_actor_required/);
  await assertNoCreation(input.row.pa_id);

  const created = await persist(input.decision, importBatchId, sourceSystem, true);
  assert.equal(created.kind, "persisted");
  await assert.rejects(persistWithoutActor(), /legacy_yard_actor_required/);
});

test("T-16-db: conta compartilhada espera por confirmação explícita e audita o ator da virada", async () => {
  const original = prepare("016");
  const next = prepare("017");
  const { tenant_id } = origin(next.row.pa_id);
  const account = await inTenant((tx) => tx.financialAccount.create({
    data: { tenant_id, name: "Conta para confirmar compartilhamento" },
  }));
  const useAccount = (decision: typeof next.decision) => ({
    ...decision, payload: { ...decision.payload, financialAccountId: account.id },
  });
  await archive(original);
  const first = await persist(useAccount(original.decision));
  assert.equal(first.kind, "persisted");

  await archive(next);
  const decision = useAccount(next.decision);
  const findAudits = () => inTenant((tx) => tx.auditLog.findMany({
    where: { tenant_id, action: "yard.financial_account_changed", metadata: { path: ["newAccountId"], equals: account.id } },
    select: { actor_user_id: true, entity_id: true, metadata: true },
  }));
  const auditsBefore = await findAudits();
  assert.equal(auditsBefore.length, 1);
  assert.deepEqual(await persist(decision), { kind: "hold", reason: "shared_account_confirmation_required" });
  assert.deepEqual(await persist(decision, importBatchId, sourceSystem, false), {
    kind: "hold", reason: "shared_account_confirmation_required",
  });
  await assertNoCreation(next.row.pa_id);
  assert.deepEqual(await findAudits(), auditsBefore);

  const created = await persist(decision, importBatchId, sourceSystem, true);
  assert.equal(created.kind, "persisted");
  assert.equal(created.created, true);
  await inTenant(async (tx) => {
    const yard = await tx.yard.findFirstOrThrow({ where: { tenant_id, id: created.yardId } });
    assert.equal(yard.financial_account_id, account.id);
    assert.equal(yard.created_by, actorUserId);
    const map = await tx.legacyRecordMap.findFirstOrThrow({ where: { ...origin(next.row.pa_id), target_model: "Yard" } });
    assert.equal(map.target_id, yard.id);
    assert.equal(map.created_by, actorUserId);
  });
  const audits = await findAudits();
  assert.equal(audits.length, 2);
  assert.deepEqual(audits.find((row) => row.entity_id === created.yardId), {
    actor_user_id: actorUserId,
    entity_id: created.yardId,
    metadata: { previousAccountId: null, newAccountId: account.id, sharedAccount: true },
  });
  assert.deepEqual(await persist(decision), { kind: "persisted", yardId: created.yardId, created: false });
  assert.equal((await findAudits()).length, 2);
});
