// B-LEG-IMPRESSOS-F2c-srv — os itens cobrados no termo de liberação, pela rota da F2a (plano F2, Emenda 3, E3.6;
// E4.2; E5.1). P-F2c-2 = A (D-DONO-0612-RESPOSTAS-TARDE): todo papel que lê o termo recebe os itens, inclusive o
// operador de pátio, e as rotas de cobrança seguem fechadas para ele. Só dado fictício.
// B-GRV-VALOR-SEM-PERMISSAO (decisão do dono, decisoes-dono.md:663): o operador de pátio (único leitor do termo
// sem charging:read) recebe os ITENS sem os campos de VALOR — o T-F2c-09 confere a forma redigida exata para ele
// e mantém a referência cheia, inalterada, para os 8 papéis com charging:read.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { User } from "../src/modules/core-saas/types/core-saas.types.js";
import type { ProcessCharge } from "../src/modules/charging/charge.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const ORG_A = "00000000-0000-4000-8000-000000000001";
const ORG_B = "00000000-0000-4000-8000-000000000002";
const TOP_KEYS = ["items", "showMaxQuantity", "showPeriod", "total", "currency", "observation"];
const ITEM_KEYS = ["name", "billingModeLabel", "quantity", "maxQuantity", "unitAmount", "total", "periodText"];
const SENTINELS_B = ["ITEM_B_TERMO", "888.88", "OBS_B_TERMO", "DESC_B_TERMO"];
const SENTINELS_P2 = ["ITEM_P2_TERMO", "222.22", "OBS_P2_TERMO"];
const SENTINELS_U = ["ITEM_U_TERMO", "333.33"];
// Os 9 papéis que leem o termo (impound:read e release:process), congelados: papel novo que passe a ler deixa o teste vermelho.
const TERM_READERS = ["tenant_admin", "platform_admin", "super_admin", "manager", "legacy_release_operator", "legacy_yard_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"];

type Row = { tenantId: string; processId: string; yardId: string };
let baseUrl = "";
let server: Server;
const users = new Map<string, User>();
let x1: Row;
let x2: Row;
let b1: Row;
let unbalanced: Row;
let legacy: Row;
let legacyBodies: () => Promise<string[]>;
let chargeRepo: { loadAccrualContext: (tenantId: string, processId: string) => Promise<unknown> };
let partyAccesses: () => number;
let setScopes: (reader: { listByUserForTenant: (userId: string) => Promise<readonly Record<string, string>[]> }) => void;

function headers(tenantId: string, role: Role): Record<string, string> {
  return {
    "x-tenant-id": tenantId, "x-user-id": users.get(`${tenantId}:${role}`)!.id, "x-role": role,
    ...(role.startsWith("legacy_") ? { "x-screen-path": "/patios/liberacoes" } : {}),
  };
}

async function get(path: string, tenantId: string, role: Role, without?: string) {
  const kept = without ? { "x-permissions": ROLE_PERMISSIONS[role].filter((key) => key !== without).join(",") } : {};
  const response = await fetch(`${baseUrl}/api/v1${path}`, { headers: { ...headers(tenantId, role), ...kept } });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Record<string, any> };
}

const getTerm = (processId: string, tenantId = ORG_A, role: Role = "manager") => get(`/impound-processes/${processId}/release/term`, tenantId, role);

function cents(value: string): number {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(value);
  assert.ok(match, `valor fora do formato: ${value}`);
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 100 + Number(match[3]));
}

function at(day: number, minute: number): Date {
  return new Date(Date.UTC(2026, 0, day, 12, minute, 0));
}

before(async () => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, branches, yards, impounds, releases, parties, charging, comments, catalogs] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/yard/yard.service.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/release/release.service.js"),
    import("../src/modules/parties/party.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/charging/charge.comments.js"),
    import("../src/modules/service-catalog/service-catalog.service.js"),
  ]);
  branches.resetBranchRuntimeForTests();
  impounds.resetImpoundRuntimeForTests();
  releases.resetReleaseRuntimeForTests();
  parties.resetPartyRuntimeForTests();
  charging.resetChargeRuntimeForTests();
  comments.resetChargeCommentsForTests();
  catalogs.resetServiceCatalogRuntimeForTests();
  setScopes = releases.setMemoryReleaseTermAccessScopesForTests as never;
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenants = [ORG_A, ORG_B].map((id, i) => store.saveTenant({ id, name: `Organização fictícia ${i}`, status: "active", modules: ["dashboard", "patios"], createdAt: new Date("2026-01-01T00:00:00.000Z") }));
  for (const tenant of tenants) {
    for (const role of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      const input = { tenantId: tenant.id, name: `Usuário ${role}`, email: `${role}-${tenant.id.slice(-1)}@example.test`, roles: [role] as Role[] };
      const user = role === "super_admin" || role === "platform_admin"
        ? store.saveUser({ id: randomUUID(), ...input, branchIds: [], teams: [], status: "active", createdAt: new Date("2026-01-01T00:00:00.000Z") })
        : core.createUser(input);
      users.set(`${tenant.id}:${role}`, user);
    }
  }
  const yardRepo = yards.getMemoryYardRepositoryForTests();
  const impoundRepo = impounds.getMemoryImpoundRepositoryForTests();
  const releaseRepo = releases.getMemoryReleaseRepositoryForTests();
  const repo = charging.getMemoryChargeRepositoryForTests();
  chargeRepo = repo as never;
  const ledger = (repo as unknown as { charges: ProcessCharge[] }).charges;
  const catalog = catalogs.getMemoryServiceCatalogRepositoryForTests();
  const commentService = await comments.createDefaultChargeCommentsService();
  partyAccesses = () => parties.getMemoryPartyRepositoryForTests().accesses.length;

  const makeRow = async (tenantId: string, tag: string, vehicleChassis?: string): Promise<Row> => {
    const yard = await yardRepo.createYard({ tenantId, name: `Pátio ${tag}`, address: `Rua ${tag}, 10`, timezone: "America/Sao_Paulo", street: `Rua ${tag}`, addressNumber: "10", addressNeighborhood: `Bairro ${tag}`, addressCity: "Cidade", addressState: "SP", phone: "11999990001" });
    const process = await impoundRepo.createProcess({ tenantId, profileId: randomUUID(), yardId: yard.id, vehicleUnidentified: false, vehiclePlate: `PL${tag}0001`, vehicleChassis, originAuthority: `Autoridade ${tag}`, openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: at(1, 0) } });
    await impoundRepo.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: at(1, 30) } });
    await impoundRepo.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: at(1, 45) } });
    await releaseRepo.startReleaseAtomic({ tenantId, processId: process.id, expectedFrom: "ACTIVE_CUSTODY", kind: "STANDARD", requirements: [], occurredAt: at(5, 0), chargeBasis: { expectedDailyCount: 0, enteredAt: process.enteredAt ?? null, frozenAt: null }, recipientName: `Recebedor ${tag}`, recipientDocument: "98765432100" });
    return { tenantId, processId: process.id, yardId: yard.id };
  };
  let seq = 0;
  const push = (row: Row, partial: Partial<ProcessCharge> & Pick<ProcessCharge, "kind" | "createdAt">): ProcessCharge => {
    seq += 1;
    const line: ProcessCharge = {
      id: `50000000-0000-4000-8000-${String(seq).padStart(12, "0")}`, tenantId: row.tenantId, processId: row.processId, currency: "BRL",
      quantity: "1.00", unitAmount: "0.00", totalAmount: partial.unitAmount ?? "0.00", updatedAt: partial.createdAt, ...partial,
    };
    ledger.push(line);
    return line;
  };
  const commentOn = (row: Row, chargeId: string, body: string) =>
    commentService.create({ tenantId: row.tenantId, userId: users.get(`${row.tenantId}:manager`)!.id, roles: ["manager"], permissions: ["charging:create"] }, row.processId, { body, chargeId });

  x1 = await makeRow(ORG_A, "A");
  x2 = await makeRow(ORG_A, "P2");
  b1 = await makeRow(ORG_B, "B");
  unbalanced = await makeRow(ORG_A, "U");

  // x1: remoção, duas diárias do mesmo unitário, um adicional com ajuste parcial; um comentário na remoção e um no ajuste.
  const removalItem = await catalog.create({ tenantId: ORG_A, name: "Remoção leve A", requiresDestination: false, status: "active" });
  const dailyItem = await catalog.create({ tenantId: ORG_A, name: "Diária de pátio A", requiresDestination: false, status: "active" });
  const feeItem = await catalog.create({ tenantId: ORG_A, name: "Taxa avulsa A", requiresDestination: false, status: "active", quantityCap: 4 });
  const removal = push(x1, { kind: "REMOVAL", serviceCatalogId: removalItem.id, billingMode: "UNIT", unitAmount: "150.00", totalAmount: "150.00", createdAt: at(2, 1) });
  push(x1, { kind: "DAILY", serviceCatalogId: dailyItem.id, billingMode: "DAILY", periodSeq: 1, refDate: "2026-01-02", unitAmount: "40.00", totalAmount: "40.00", createdAt: at(2, 2) });
  push(x1, { kind: "DAILY", serviceCatalogId: dailyItem.id, billingMode: "DAILY", periodSeq: 2, refDate: "2026-01-03", unitAmount: "40.00", totalAmount: "40.00", createdAt: at(3, 2) });
  const fee = push(x1, { kind: "ADDITIONAL", serviceCatalogId: feeItem.id, billingMode: "UNIT", quantity: "2.00", unitAmount: "12.50", totalAmount: "25.00", createdAt: at(2, 3) });
  const feeAdjust = push(x1, { kind: "ADJUSTMENT", adjustmentOfChargeId: fee.id, unitAmount: "5.00", totalAmount: "-5.00", createdAt: at(4, 0) });
  await commentOn(x1, removal.id, "Remoção com guincho leve");
  await commentOn(x1, feeAdjust.id, "Desconto combinado");
  const state = await charging.createMemoryChargeService().getReleaseChargeState(ORG_A, x1.processId);
  const view = await releaseRepo.getActiveReleaseView(ORG_A, x1.processId);
  // O consume completo em memória exigiria tarifa, requisitos e autoridade: o settledTotal é semeado pelo valor que o
  // próprio consume gravaria (getReleaseChargeState(...).settledTotal, a soma de todas as linhas do livro) — H-11.
  (view!.release as { settledTotal?: string }).settledTotal = state!.settledTotal;

  // x2: outro pátio da mesma organização.
  const p2Item = await catalog.create({ tenantId: ORG_A, name: "ITEM_P2_TERMO", requiresDestination: false, status: "active" });
  const p2Line = push(x2, { kind: "ADDITIONAL", serviceCatalogId: p2Item.id, billingMode: "UNIT", unitAmount: "222.22", totalAmount: "222.22", createdAt: at(2, 5) });
  await commentOn(x2, p2Line.id, "OBS_P2_TERMO");

  // b1: outra organização.
  const bItem = await catalog.create({ tenantId: ORG_B, name: "ITEM_B_TERMO", requiresDestination: false, status: "active" });
  const bLine = push(b1, { kind: "ADDITIONAL", serviceCatalogId: bItem.id, billingMode: "UNIT", description: "DESC_B_TERMO", unitAmount: "888.88", totalAmount: "888.88", createdAt: at(2, 6) });
  await commentOn(b1, bLine.id, "OBS_B_TERMO");

  // unbalanced: um ajuste órfão (aponta para encargo que não existe), semeado direto no repositório de memória.
  const uItem = await catalog.create({ tenantId: ORG_A, name: "ITEM_U_TERMO", requiresDestination: false, status: "active" });
  push(unbalanced, { kind: "ADDITIONAL", serviceCatalogId: uItem.id, billingMode: "UNIT", unitAmount: "333.33", totalAmount: "333.33", createdAt: at(2, 7) });
  push(unbalanced, { kind: "ADJUSTMENT", adjustmentOfChargeId: "50000000-0000-4000-8000-0000000009ff", unitAmount: "9.00", totalAmount: "-9.00", createdAt: at(2, 8) });

  // legacy: comentários gravados antes da máscara, direto no repositório (a gravação de hoje já mascara).
  legacy = await makeRow(ORG_A, "L", "5555555555554444");
  const legacyItem = await catalog.create({ tenantId: ORG_A, name: "Taxa antiga", requiresDestination: false, status: "active" });
  const legacyLine = push(legacy, { kind: "ADDITIONAL", serviceCatalogId: legacyItem.id, billingMode: "UNIT", unitAmount: "10.00", totalAmount: "10.00", createdAt: at(2, 9) });
  const rawComments = (commentService as unknown as { repository: { create: (input: Record<string, unknown>) => Promise<unknown> } }).repository;
  for (const body of ["antigo 4111 1111 1111 1111", "outro 4111\n1111\n1111\n1111", "chassi 5555555555554444", "proc. 0001234-56.2026.8.26.0100"]) {
    await rawComments.create({ tenantId: ORG_A, processId: legacy.processId, chargeId: legacyLine.id, authorUserId: randomUUID(), body, alert: false });
  }
  legacyBodies = async () => (await comments.getMemoryChargeCommentListForTerm()(ORG_A, legacy.processId)).map((comment) => comment.body);

  server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => { if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); });

// Conta as chamadas do leitor de itens: getTermLedger começa por loadAccrualContext no repositório de memória.
async function countingReader<T>(run: (calls: string[]) => Promise<T>): Promise<T> {
  const original = chargeRepo.loadAccrualContext.bind(chargeRepo);
  const calls: string[] = [];
  chargeRepo.loadAccrualContext = async (tenantId, processId) => { calls.push(processId); return original(tenantId, processId); };
  try {
    return await run(calls);
  } finally {
    delete (chargeRepo as { loadAccrualContext?: unknown }).loadAccrualContext;
  }
}

test("T-F2c-08: o termo traz os itens", async () => {
  const got = await getTerm(x1.processId);
  assert.equal(got.status, 200);
  const charges = got.body.data.charges;
  assert.deepEqual(Object.keys(charges), TOP_KEYS);
  for (const item of charges.items) assert.deepEqual(Object.keys(item), ITEM_KEYS);
  assert.deepEqual(charges.items.map((item: Record<string, string>) => [item.name, item.billingModeLabel, item.quantity, item.maxQuantity, item.unitAmount, item.total, item.periodText]), [
    ["Remoção leve A", "Unitária", "1.00", null, "150.00", "150.00", ""],
    ["Diária de pátio A", "Diária", "2.00", null, "40.00", "80.00", "02/01/2026 a 03/01/2026"],
    ["Taxa avulsa A", "Unitária", "2.00", "4.00", "12.50", "20.00", ""],
  ]);
  assert.equal(charges.showPeriod, false);
  assert.equal(charges.showMaxQuantity, false);
  assert.equal(charges.currency, "BRL");
  const rows = charges.items.reduce((acc: number, item: Record<string, string>) => acc + cents(item.total), 0);
  assert.equal(rows, cents(charges.total));
  assert.equal(cents(charges.total), cents(got.body.data.amount.receivedTotal));
  assert.equal(charges.total, "250.00");
  assert.equal(charges.observation, "Remoção com guincho leve / Desconto combinado");
});

test("G3: comentário antigo com número de cartão sai mascarado no termo, e o gravado não muda", async () => {
  const got = await getTerm(legacy.processId);
  assert.equal(got.status, 200);
  const parts = String(got.body.data.charges.observation).split(" / ");
  assert.deepEqual([...parts].sort(), ["antigo **** **** **** 1111", "chassi 5555555555554444", "outro ****\n****\n****\n1111", "proc. 0001234-56.2026.8.26.0100"]);
  assert.equal((await legacyBodies()).includes("antigo 4111 1111 1111 1111"), true);
});

test("T-F2c-09: os 9 papéis que leem o termo recebem os itens (P-F2c-2 = A); o operador de pátio também", async () => {
  const roles = Object.keys(ROLE_PERMISSIONS) as Role[];
  const readers = roles.filter((role) => ROLE_PERMISSIONS[role].includes("impound:read") && ROLE_PERMISSIONS[role].includes("release:process"));
  assert.deepEqual([...readers].sort(), [...TERM_READERS].sort());
  // B-OPERADOR-VE-DEBITOS-LIBERACAO: os 9 leem encargos; o Operador de pátio vê os mesmos valores que os outros.
  assert.deepEqual(readers.filter((role) => !ROLE_PERMISSIONS[role].includes("charging:read")), []);
  const reference = (await getTerm(x1.processId)).body.data.charges;
  assert.ok(reference.items.length > 0);
  // B-GRV-VALOR-SEM-PERMISSAO — referência redigida: mesma forma do termo, campos de VALOR em null. É o que vê quem lê
  // o termo SEM charging:read (itens preservados: nome, quantidade, período, observação). Hoje nenhum perfil está assim;
  // quem fica assim é a pessoa com charging:read negada, medida no fim do teste.
  const redactedReference = {
    ...reference,
    items: reference.items.map((item: Record<string, unknown>) => ({ ...item, unitAmount: null, total: null })),
    total: null,
    currency: null,
  };
  for (const role of roles) {
    const got = await getTerm(x1.processId, ORG_A, role);
    if (readers.includes(role)) {
      assert.equal(got.status, 200, role);
      assert.deepEqual(got.body.data.charges, reference, role);
    } else {
      for (const sentinel of ["Remoção leve A", "Desconto combinado", "150.00"]) assert.equal(got.text.includes(sentinel), false, `${role}: ${sentinel}`);
      assert.equal(got.status, 403, role);
      assert.equal("data" in got.body, false, role);
    }
  }
  const yardOperator = await getTerm(x1.processId, ORG_A, "legacy_yard_operator");
  assert.equal(yardOperator.status, 200);
  assert.equal(yardOperator.body.data.charges.observation, "Remoção com guincho leve / Desconto combinado");
  assert.equal(yardOperator.body.data.charges.items[0].name, "Remoção leve A");
  assert.deepEqual(yardOperator.body.data, (await getTerm(x1.processId, ORG_A, "legacy_release_operator")).body.data, "o mesmo termo da Liberação");
  // A mesma pessoa SEM charging:read: o termo continua saindo, sem campos de valor (o cabeçalho só retira permissão).
  const denied = await get(`/impound-processes/${x1.processId}/release/term`, ORG_A, "legacy_yard_operator", "charging:read");
  assert.equal(denied.status, 200);
  assert.deepEqual(denied.body.data.charges, redactedReference);
  assert.equal(denied.body.data.amount.receivedTotal, null);
});

test("T-F2c-11: outra organização e outro pátio dão 404 sem dado e sem chamar o leitor", async () => {
  const missing = await getTerm(randomUUID());
  assert.equal(missing.status, 404);
  await countingReader(async (calls) => {
    const cross = await getTerm(b1.processId);
    for (const sentinel of SENTINELS_B) assert.equal(cross.text.includes(sentinel), false, sentinel);
    assert.equal(cross.status, 404);
    assert.deepEqual(cross.body, missing.body);
    assert.deepEqual(calls, []);

    const userId = users.get(`${ORG_A}:legacy_release_operator`)!.id;
    setScopes({ listByUserForTenant: async (id) => (id === userId ? [{ scope_type: "YARD", yard_id: x1.yardId }] : [{ scope_type: "ORGANIZATION" }]) });
    try {
      const otherYard = await getTerm(x2.processId, ORG_A, "legacy_release_operator");
      for (const sentinel of SENTINELS_P2) assert.equal(otherYard.text.includes(sentinel), false, sentinel);
      assert.equal(otherYard.status, 404);
      assert.deepEqual(otherYard.body, missing.body);
      assert.deepEqual(calls, []);
      // Controle positivo: o pátio da alçada lê, e o contador vê o leitor.
      const own = await getTerm(x1.processId, ORG_A, "legacy_release_operator");
      assert.equal(own.status, 200);
      assert.deepEqual(calls, [x1.processId]);
    } finally {
      setScopes({ listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    }
  });
  const ownB = await getTerm(b1.processId, ORG_B);
  assert.equal(ownB.status, 200);
  assert.equal(ownB.body.data.charges.items[0].name, "ITEM_B_TERMO");
});

test("T-F2c-12: o operador de pátio lê as cobranças como a Liberação, e o recibo segue fechado", async () => {
  for (const path of ["charges", "charges/statement", "charge-comments"]) {
    const [mine, release] = await Promise.all((["legacy_yard_operator", "legacy_release_operator"] as Role[]).map((role) => get(`/impound-processes/${x1.processId}/${path}`, ORG_A, role)));
    assert.equal(mine!.status, 200, path);
    for (const got of [mine!, release!]) delete got.body.asOf; // a hora da leitura
    assert.deepEqual(mine!.body, release!.body, path);
  }
  for (const path of ["settlement-receipts", `settlement-receipt/${randomUUID()}`]) {
    const got = await get(`/impound-processes/${x1.processId}/${path}`, ORG_A, "legacy_yard_operator");
    for (const sentinel of ["Remoção leve A", "Desconto combinado", "150.00"]) assert.equal(got.text.includes(sentinel), false, `${path}: ${sentinel}`);
    assert.equal(got.status, 403, path);
    assert.equal("data" in got.body, false, path);
    // Controle positivo: quem lê o recibo passa pela mesma permissão.
    assert.notEqual((await get(`/impound-processes/${x1.processId}/${path}`, ORG_A, "manager")).status, 403, path);
  }
});

test("T-F2c-13: livro que não fecha dá 409 sem dado", async () => {
  const personalReader = TERM_READERS.find((role) => ROLE_PERMISSIONS[role as Role].includes("parties:read_personal")) as Role | undefined;
  const before = partyAccesses();
  for (const role of ["manager", ...(personalReader ? [personalReader] : [])] as Role[]) {
    const got = await getTerm(unbalanced.processId, ORG_A, role);
    for (const sentinel of [...SENTINELS_U, "PLU0001", "Recebedor U"]) assert.equal(got.text.includes(sentinel), false, `${role}: ${sentinel}`);
    assert.equal(got.status, 409, role);
    assert.equal(got.body.error.reason, "term_items_unbalanced", role);
    assert.equal("data" in got.body, false, role);
  }
  assert.equal(partyAccesses(), before);
});
