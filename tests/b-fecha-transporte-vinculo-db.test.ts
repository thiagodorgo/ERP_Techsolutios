import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import { desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { buildApplicationName, waitForOwnBlockedOrSettled, withApplicationName } from "./helpers/pg-barrier.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";
let h: SessaoRealHarness;
let tenant: string;
let otherTenant: string;
let headers: Record<string, string>;
let vehicleId: string;
let supplierId: string;
let yardId: string;
const applicationName = buildApplicationName("transporte-vinculo");

async function request(method: string, path: string, body: unknown) {
  const response = await fetch(`${h.baseUrl}/api/v1${path}`, { method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as any };
}

before(async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL necessária para T-08");
  h = await montarSessaoReal(withApplicationName(process.env.DATABASE_URL, applicationName));
  const [roleInfo] = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
  assert.deepEqual(roleInfo, { rolsuper: false, rolbypassrls: false });
  const globalRole = await ensureSharedGlobalRole(h.admin, { key: "tenant_admin" });
  if (globalRole.created) h.createdGlobalRoleIds.push(globalRole.id);
  tenant = (await novaOrganizacao(h, "transporte")).tenantId;
  otherTenant = (await novaOrganizacao(h, "transporte-outra")).tenantId;
  await h.admin.$executeRawUnsafe("UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid", [...TODOS_OS_MODULOS], tenant);
  const user = await novoUsuario(h, tenant, "transporte", "tenant_admin");
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenant, key: "tenant_admin" } });
  const { PERMISSION_CATALOG } = await import("../src/modules/core-saas/permissions/catalog.js");
  if ((await h.admin.rolePermission.count({ where: { role_id: role.id } })) === 0) {
    for (const key of PERMISSION_CATALOG) {
      const permission = await ensurePermission(h.admin, key);
      await h.admin.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
  }
  await h.admin.userAccessScope.create({ data: { tenant_id: tenant, user_id: user.userId, scope_type: "ORGANIZATION", created_by: user.userId, updated_by: user.userId } });
  headers = portador((await entrar(h, { tenantId: tenant, email: user.email, password: user.password })).accessToken);
  const branch = await h.admin.branch.create({ data: { tenant_id: tenant, name: "Filial", code: `F${randomUUID().slice(0, 6)}` } });
  const yard = await h.admin.yard.create({ data: { tenant_id: tenant, branch_id: branch.id, name: "Pátio", address: "x" } });
  const supplier = await request("POST", "/suppliers", { name: "Prestador", document: "12345678000190", phone: "11999990000", accessScopes: [{ type: "YARD", resourceId: yard.id }] });
  assert.equal(supplier.status, 201, JSON.stringify(supplier.body));
  supplierId = supplier.body.data.id;
  yardId = yard.id;
  const vehicle = await request("POST", "/provider-vehicles", { plate: `T${randomUUID().replaceAll("-", "").slice(0, 6)}`, kind: "RAMPA", supplierId: supplier.body.data.id, yardId: yard.id, authorizedUntil: "2030-01-15" });
  assert.equal(vehicle.status, 201, JSON.stringify(vehicle.body));
  vehicleId = vehicle.body.data.id;
});

test("T-08 · CA-08: exclusão concorrente devolve 422 sem gravar vínculo", async () => {
  const party = await h.admin.party.create({ data: { tenant_id: tenant, kind: "PERSON", display_name: "Pessoa concorrente", document_type: "NONE" } });
  await h.admin.partyKind.create({ data: { tenant_id: tenant, party_id: party.id, kind: "AUTHORIZED_TRANSPORTER" } });
  const { Client } = await import("pg");
  const remover = new Client({ connectionString: process.env.DATABASE_URL });
  await remover.connect();
  try {
    await remover.query("BEGIN");
    await remover.query("DELETE FROM party_kinds WHERE tenant_id = $1 AND party_id = $2", [tenant, party.id]);
    await remover.query("DELETE FROM parties WHERE tenant_id = $1 AND id = $2", [tenant, party.id]);
    const pending = request("PATCH", `/provider-vehicles/${vehicleId}`, { transporterPartyId: party.id });
    // Barreira SEM fragmento: sem o conserto o vínculo bloqueia na FK de provider_vehicles; com o conserto,
    // bloqueia antes, no FOR UPDATE da pessoa. As duas formas bloqueiam atrás da exclusão.
    const deletionState = await waitForOwnBlockedOrSettled(h.admin, { applicationName, loser: pending, label: "vínculo aguarda exclusão" });
    assert.match(deletionState, /^bloqueado/, `a gravação do vínculo deveria bloquear atrás da exclusão (resolveu: ${deletionState})`);
    await remover.query("COMMIT");
    const result = await pending;
    assert.equal(result.status, 422, JSON.stringify(result.body));
    assert.equal(result.body.error.reason, "transporter_not_found");
    assert.equal((await h.admin.providerVehicle.findUniqueOrThrow({ where: { id: vehicleId } })).transporter_party_id, null);
  } finally {
    await remover.query("ROLLBACK");
    await remover.end();
  }
});

after(async () => { if (h) await desmontarSessaoReal(h); });

test("T-08 · CA-08: vínculo exige pessoa não mesclada e papel vigente da mesma organização", async () => {
  async function party(org: string, kind: "current" | "ended" | "none" | "merged") {
    const canonical = kind === "merged" ? await h.admin.party.create({ data: { tenant_id: org, kind: "PERSON", display_name: "Canônica", document_type: "NONE" } }) : undefined;
    const row = await h.admin.party.create({ data: { tenant_id: org, kind: "PERSON", display_name: "Pessoa", document_type: "NONE", canonical_party_id: canonical?.id } });
    if (kind !== "none") await h.admin.partyKind.create({ data: { tenant_id: org, party_id: row.id, kind: "AUTHORIZED_TRANSPORTER", ended_at: kind === "ended" ? new Date() : null } });
    return row.id;
  }
  const valid = await party(tenant, "current");
  const invalid = [randomUUID(), await party(otherTenant, "current"), await party(tenant, "none"), await party(tenant, "ended"), await party(tenant, "merged")];
  const createBody = { plate: `T${randomUUID().replaceAll("-", "").slice(0, 6)}`, kind: "RAMPA", supplierId, yardId, authorizedUntil: "2030-01-15" };
  const rejected = await request("POST", "/provider-vehicles", { ...createBody, transporterPartyId: invalid[0] });
  assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
  const created = await request("POST", "/provider-vehicles", { ...createBody, transporterPartyId: valid });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.transporterPartyId, valid);
  const linked = await request("PATCH", `/provider-vehicles/${vehicleId}`, { transporterPartyId: valid });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(linked.body.data.transporterPartyId, valid);
  const { Client } = await import("pg");
  const deleting = new Client({ connectionString: process.env.DATABASE_URL });
  await deleting.connect();
  try {
    await deleting.query("BEGIN");
    await deleting.query("DELETE FROM party_kinds WHERE tenant_id = $1 AND party_id = $2", [tenant, valid]);
    await assert.rejects(deleting.query("DELETE FROM parties WHERE tenant_id = $1 AND id = $2", [tenant, valid]), (error: any) =>
      error.code === "23503" && error.constraint === "provider_vehicles_transporter_party_fkey");
  } finally {
    await deleting.query("ROLLBACK");
    await deleting.end();
  }
  for (const id of invalid) {
    const response = await request("PATCH", `/provider-vehicles/${vehicleId}`, { transporterPartyId: id });
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.equal(response.body.error.reason, "transporter_not_found");
    assert.equal((await h.admin.providerVehicle.findUniqueOrThrow({ where: { id: vehicleId } })).transporter_party_id, valid);
  }
  // d1vinculoreboque-2712 · T-REB-VINC-01 (-db): `transporterPartyId` e `transporter_party_id` são dois nomes da
  // MESMA instrução. Conflito → 400 antes de persistir, e o vínculo existente mantém o valor (leitura no banco e GET).
  const conflitos: Array<[string, Record<string, unknown>]> = [
    ["null no camelCase e UUID válido no snake_case", { transporterPartyId: null, transporter_party_id: valid }],
    ["UUID válido no camelCase e null no snake_case", { transporterPartyId: valid, transporter_party_id: null }],
    ["UUIDs diferentes nos dois nomes", { transporterPartyId: valid, transporter_party_id: randomUUID() }],
  ];
  for (const [rotulo, corpo] of conflitos) {
    const response = await request("PATCH", `/provider-vehicles/${vehicleId}`, corpo);
    assert.equal(response.status, 400, `${rotulo}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.error.reason, "transporter_conflicting_fields", rotulo);
    assert.equal((await h.admin.providerVehicle.findUniqueOrThrow({ where: { id: vehicleId } })).transporter_party_id, valid, `${rotulo}: o vínculo não pode mudar`);
    const detail = await fetch(`${h.baseUrl}/api/v1/provider-vehicles/${vehicleId}`, { headers });
    assert.equal(detail.status, 200, rotulo);
    assert.equal(((await detail.json()) as any).data.transporterPartyId, valid, `${rotulo}: o GET mantém o vínculo anterior`);
  }
  // Um alias de cada vez: o snake_case sozinho reconduz o mesmo transportador vigente.
  const snakeOnly = await request("PATCH", `/provider-vehicles/${vehicleId}`, { transporter_party_id: valid });
  assert.equal(snakeOnly.status, 200, JSON.stringify(snakeOnly.body));
  assert.equal(snakeOnly.body.data.transporterPartyId, valid);
  // Os dois nomes com a mesma instrução: equivalentes depois do parser habitual, aceitos.
  const bothSame = await request("PATCH", `/provider-vehicles/${vehicleId}`, { transporterPartyId: valid, transporter_party_id: valid });
  assert.equal(bothSame.status, 200, JSON.stringify(bothSame.body));
  assert.equal(bothSame.body.data.transporterPartyId, valid);
  // POST com conflito: 400 antes de criar; o reboque não nasce.
  const conflictPlate = `T${randomUUID().replaceAll("-", "").slice(0, 6)}`;
  const createConflict = await request("POST", "/provider-vehicles", { ...createBody, plate: conflictPlate, transporterPartyId: null, transporter_party_id: valid });
  assert.equal(createConflict.status, 400, JSON.stringify(createConflict.body));
  assert.equal(createConflict.body.error.reason, "transporter_conflicting_fields");
  assert.equal(await h.admin.providerVehicle.count({ where: { tenant_id: tenant, plate: conflictPlate } }), 0, "o POST em conflito não pode criar o reboque");
  const cleared = await request("PATCH", `/provider-vehicles/${vehicleId}`, { transporterPartyId: null });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.data.transporterPartyId, null);
});

test("T-09 · P-1230-CORRIDA-PAPEL: encerrar o papel durante a gravação não deixa o vínculo nascer com papel encerrado", async () => {
  const party = await h.admin.party.create({ data: { tenant_id: tenant, kind: "PERSON", display_name: "Transportador corrida", document_type: "NONE" } });
  await h.admin.partyKind.create({ data: { tenant_id: tenant, party_id: party.id, kind: "AUTHORIZED_TRANSPORTER" } });

  // Tx B (o "encerrar o papel" de party.update) segura a LINHA da pessoa — é o lockParty do update de pessoa.
  const { Client } = await import("pg");
  const encerrador = new Client({ connectionString: process.env.DATABASE_URL });
  await encerrador.connect();
  try {
    await encerrador.query("BEGIN");
    await encerrador.query("SELECT id FROM parties WHERE tenant_id = $1 AND id = $2 FOR UPDATE", [tenant, party.id]);
    const tb = await encerrador.query("SELECT pg_backend_pid()::int AS pid");
    const blockerPid = tb.rows[0].pid as number;

    // Tx A: a gravação do vínculo. Sem o conserto, a checagem do papel lê SEM trava e a escrita bloqueia só na FK;
    // com o conserto, a checagem bloqueia logo no FOR UPDATE da pessoa. Nas duas formas, bloqueia atrás do encerrador.
    const pending = request("PATCH", `/provider-vehicles/${vehicleId}`, { transporterPartyId: party.id });
    const state = await waitForOwnBlockedOrSettled(h.admin, {
      applicationName,
      blockedBy: blockerPid,
      loser: pending,
      label: "vínculo aguarda o encerramento do papel",
    });
    assert.match(state, /^bloqueado/, `a gravação do vínculo deveria bloquear atrás do encerramento do papel (resolveu: ${state})`);

    // Encerra o papel de transportador (a mesma escrita do party.update) e libera a linha da pessoa.
    await encerrador.query(
      "UPDATE party_kinds SET ended_at = now() WHERE tenant_id = $1 AND party_id = $2 AND kind = 'AUTHORIZED_TRANSPORTER' AND ended_at IS NULL",
      [tenant, party.id],
    );
    await encerrador.query("COMMIT");

    const result = await pending;
    const kindRow = await h.admin.partyKind.findFirst({ where: { tenant_id: tenant, party_id: party.id, kind: "AUTHORIZED_TRANSPORTER" } });
    const vehicleRow = await h.admin.providerVehicle.findUniqueOrThrow({ where: { id: vehicleId } });

    if (result.status === 200) {
      // Vínculo gravado: o papel TEM de seguir vigente — senão o reboque nasce com papel encerrado (P-1230).
      assert.equal(vehicleRow.transporter_party_id, party.id);
      assert.equal(kindRow?.ended_at, null, "P-1230-CORRIDA-PAPEL: vínculo gravado com papel de transportador já encerrado");
    } else {
      assert.equal(result.status, 422, JSON.stringify(result.body));
      assert.equal(result.body?.error?.reason, "transporter_not_found");
      assert.equal(vehicleRow.transporter_party_id, null);
      assert.ok(kindRow?.ended_at != null, "arranjo: o papel tinha de sair encerrado");
    }
  } finally {
    await encerrador.query("ROLLBACK");
    await encerrador.end();
  }
});
