import { recipientForStart } from "./helpers/release-recipient-start.js";
// B-RECICLAGEM-DIRETA-DESLIGA — a reciclagem direta nasce desligada: o servidor recusa as duas formas, para todo papel,
// antes de ler ou gravar qualquer coisa. Suíte em MEMÓRIA, por HTTP; o banco está em b-fecha-patio-renajud-db.test.ts.
// A reciclagem usa a chave padrão, salvo no T-04. O preparo de rodadas liga a chave apenas durante os atos internos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { env, envSchema } from "../src/config/env.js";
import { getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess, ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryReleaseRepositoryForTests, resetReleaseRuntimeForTests } from "../src/modules/release/release.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OFF = { status: 409, reason: "direct_recycling_disabled" };
const OFF_MESSAGE = "A reciclagem direta está desativada. O veículo continua no pátio.";

type Role = keyof typeof ROLE_PERMISSIONS;
type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json };
type Api = {
  readonly tenant: Tenant;
  readonly other: Tenant;
  readonly user: User;
  as(role: Role, method: string, route: string, body?: unknown, without?: string): Promise<Reply>;
};

const outcome = (reply: Reply) => ({ status: reply.status, reason: reply.body?.error?.reason });
const ok = (reply: Reply, label: string): Json => {
  assert.ok(reply.status < 300, `${label}: ${reply.status} ${JSON.stringify(reply.body)}`);
  return reply.body;
};

function resetAll(): void {
  for (const reset of [
    resetImpoundRuntimeForTests, resetNotificationRuntimeForTests, resetReleaseRuntimeForTests, resetAuctionRuntimeForTests,
    resetChargeRuntimeForTests, resetPriceTableRuntimeForTests, resetTariffRuntimeForTests, resetYardRuntimeForTests,
  ]) reset();
}

async function withApi(work: (api: Api) => Promise<void>): Promise<void> {
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetAll();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização Reciclagem A" });
  const other = core.createTenant({ name: "Organização Reciclagem B" });
  const user = core.createUser({ tenantId: tenant.id, name: "Pessoa de teste", email: "reciclagem-a@example.com", roles: ["tenant_admin"] });
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: tenant.id, userId: user.id, actorUserId: user.id, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  try {
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const as: Api["as"] = async (role, method, route, body, without) => {
      const permissions = (ROLE_PERMISSIONS[role] as readonly string[]).filter((permission) => permission !== without);
      const response = await fetch(`${baseUrl}${route}`, {
        method,
        headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role, "x-permissions": permissions.join(",") },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
    };
    await work({ tenant, other, user, as });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    resetAll();
  }
}

/** Veículo numa vaga, com remoção lançada, perfil de cobrança, tarifa e três diárias vencidas ainda NÃO lançadas. */
async function vehicle(tenantId: string, overrides: Partial<ImpoundProcess> = {}): Promise<string> {
  const now = new Date();
  const [id, profileId, dailyServiceCatalogId] = [randomUUID(), randomUUID(), randomUUID()];
  const impound = getMemoryImpoundRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({ tenantId, name: `Pátio ${id.slice(0, 6)}`, address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "S1" });
  impound.seedProcessForTests({
    id, tenantId, vehicleUnidentified: false, vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata", ownerName: "Pessoa proprietária", profileId, status: "ACTIVE_CUSTODY", originAuthority: "Autoridade Municipal",
    enteredAt: new Date(now.getTime() - 3 * DAY - HOUR), custodySeqHead: 0, createdAt: now, updatedAt: now, ...overrides,
  });
  await impound.assignSpotAtomic({ tenantId, processId: id, spotId: spot.id, occurredAt: now });
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  const inspection = await impound.upsertInspection({
    tenantId, processId: id, inspectedAt: now, bodyworkState: "Sem avarias", paintState: "Original", tiresState: "Bom",
    internalObjects: "nenhum", missingEquipment: "nenhum", signatureStatus: "ABSENT",
  } as Parameters<typeof impound.upsertInspection>[0]);
  await impound.addInspectionPhoto({ tenantId, processId: id, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT", fileUrl: "https://arquivos.invalid/frente.jpg", occurredAt: now });
  await impound.completeInspection({ tenantId, processId: id, occurredAt: now });
  const charges = getMemoryChargeRepositoryForTests();
  await charges.createManualCharge({ tenantId, processId: id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: now });
  charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${id.slice(0, 6)}`, currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 40, currency: "BRL", origin: "test", status: "active",
  });
  const { getMemoryNotificationRepositoryForTests } = await import("../src/modules/impound/impound.notifications.service.js");
  const notices = getMemoryNotificationRepositoryForTests();
  const marked = await notices.markDue({ tenantId, processId: id, kind: "OWNER_INITIAL", dueAt: now, occurredAt: now });
  if (marked.notification) await notices.waive({ tenantId, processId: id, notificationId: marked.notification.id, reason: "Dispensa documentada para o cenário", occurredAt: now });
  return id;
}

const edict = (round: number, classification = "CONSERVED") => ({
  round_number: round, classification, edict_reference: `EDITAL-2026/00${round}`, published_at: new Date(Date.now() - 30 * DAY).toISOString(), business_days: 15,
});
const auctionRoute = (id: string, action = "") => `/impound-processes/${id}/auction${action}`;

async function withInternalConduct(run: () => Promise<void>): Promise<void> {
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  const originalRecycling = env.AUCTION_DIRECT_RECYCLING_ENABLED;
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  env.AUCTION_DIRECT_RECYCLING_ENABLED = true;
  try {
    await run();
  } finally {
    env.AUCTION_INTERNAL_CONDUCT_ENABLED = original;
    env.AUCTION_DIRECT_RECYCLING_ENABLED = originalRecycling;
  }
}

/** Duas rodadas sem lance, cada uma com o edital completo: o ponto em que a sucata seria oferecida. */
async function twoDesertedRounds(api: Api, id: string): Promise<void> {
  await withInternalConduct(async () => {
    for (const round of [1, 2]) {
      ok(await api.as("legacy_yard_supervisor", "POST", auctionRoute(id, "/edicts"), edict(round)), `edital ${round}`);
      ok(await api.as("legacy_yard_supervisor", "POST", auctionRoute(id, "/attempts"), { round_number: round }), `rodada ${round} sem lance`);
    }
  });
}

/** Retrato completo do veículo: processo, cadeia, cobranças, vaga, leilão e liberação. */
async function portrait(tenantId: string, id: string): Promise<unknown> {
  const impound = getMemoryImpoundRepositoryForTests();
  const process = await impound.findProcessById(tenantId, id);
  return JSON.parse(JSON.stringify({
    process,
    events: await impound.listEvents(tenantId, id),
    charges: await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId: id }),
    spots: process?.yardId ? await getMemoryYardRepositoryForTests().listSpotsByYard({ tenantId, yardId: process.yardId }) : [],
    auction: await getMemoryAuctionRepositoryForTests().getState(tenantId, id),
    release: await getMemoryReleaseRepositoryForTests().getActiveReleaseView(tenantId, id),
  }));
}

const situation = async (tenantId: string, id: string): Promise<ImpoundStatus | undefined> =>
  (await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, id))?.status;
const dailies = async (tenantId: string, id: string): Promise<number> =>
  (await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId: id })).filter((charge) => charge.kind === "DAILY").length;

const UNRECOVERABLE = { legal_basis: "OVER_ONE_YEAR", classification: "UNRECOVERABLE", reason: "Laudo de inservibilidade" };
const recycle = async (api: Api, role: Role, id: string, without?: string): Promise<readonly Reply[]> => [
  await api.as(role, "POST", auctionRoute(id, "/reclassify-unrecoverable"), UNRECOVERABLE, without),
  await api.as(role, "POST", auctionRoute(id, "/reclassify-scrap"), {}, without),
];

// Lista escrita à mão, de propósito: papel novo no catálogo que passe a poder conduzir leilão derruba o teste.
const CONDUCTS: readonly Role[] = [
  "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager",
  "manager", "tenant_admin", "platform_admin", "super_admin",
];

test("reciclagem desligada recusa todo mundo e nao deixa rastro", async () => {
  assert.deepEqual(
    (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((role) => ["auction:manage", "impound:transition"].every((key) => (ROLE_PERMISSIONS[role] as readonly string[]).includes(key))).sort(),
    [...CONDUCTS].sort(), "os papéis que conduzem o leilão são exatamente os desta lista",
  );
  await withApi(async (api) => {
    const tenantId = api.tenant.id;
    const frozenAt = new Date(Date.now() - 2 * DAY); // congelamento herdado do sistema antigo: reciclar o desfaria
    const cases = { custody: await vehicle(tenantId), custodyFrozen: await vehicle(tenantId, { frozenAt }), eligible: await vehicle(tenantId, { status: "AUCTION_ELIGIBLE" }), eligibleFrozen: await vehicle(tenantId, { status: "AUCTION_ELIGIBLE", frozenAt }) };
    await twoDesertedRounds(api, cases.eligible);
    await twoDesertedRounds(api, cases.eligibleFrozen);
    const foreign = await vehicle(api.other.id);
    const before = new Map<string, unknown>();
    for (const [name, id] of Object.entries(cases)) before.set(name, await portrait(tenantId, id));
    const foreignBefore = await portrait(api.other.id, foreign);

    for (const role of CONDUCTS) {
      const answers: Json[] = [];
      for (const id of [...Object.values(cases), foreign, randomUUID()]) {
        for (const reply of await recycle(api, role, id)) {
          assert.deepEqual(outcome(reply), OFF, `${role}: ${JSON.stringify(reply.body)}`);
          assert.equal(reply.body.error.message, OFF_MESSAGE, "a recusa é uma frase em português");
          answers.push(reply.body);
        }
      }
      for (const answer of answers) assert.deepEqual(answer, answers[0], `${role}: a resposta não revela se o veículo existe nem de quem é`);
      for (const [name, id] of Object.entries(cases)) assert.deepEqual(await portrait(tenantId, id), before.get(name), `${role} · ${name}: nada muda no veículo`);
    }
    assert.deepEqual(await portrait(api.other.id, foreign), foreignBefore);

    // Sem permissão a recusa continua sendo a de permissão: papel sem conduzir leilão, e papel que conduz sem mudar situação.
    const DENIED = { status: 403, reason: "permission_required" };
    for (const role of ["legacy_consultation", "operator", "auditor"] as const) {
      for (const reply of await recycle(api, role, cases.custody)) assert.deepEqual(outcome(reply), DENIED, role);
    }
    for (const missing of ["auction:manage", "impound:transition"]) {
      for (const reply of await recycle(api, "legacy_yard_operator", cases.custody, missing)) assert.deepEqual(outcome(reply), DENIED, `Operador sem ${missing}`);
    }
  });
});

// ── quem grava a situação ───────────────────────────────────────────────────────────────────────────────────────
type SourceFile = { readonly name: string; readonly text: string };

/** Gravações de situação em `impoundProcess` (create/update/upsert): por valor fixo de reciclagem e por valor variável. */
function situationWriters(files: readonly SourceFile[]): { fixed: string[]; variable: string[] } {
  const found = { fixed: [] as string[], variable: [] as string[] };
  for (const file of files) {
    if (/(update|insert\s+into)\s+"?impound_processes"?[^;`]*DIRECT_RECYCLING/i.test(file.text)) found.fixed.push(`${file.name} SQL`);
    const source = ts.createSourceFile(file.name, file.text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      const name = ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) ? node.name.getText() : undefined;
      if (name === "status" || name === '"status"') {
        let inData = false;
        let method = "";
        for (let up: ts.Node | undefined = node.parent; up; up = up.parent) {
          if (ts.isPropertyAssignment(up) && ["data", "create", "update"].includes(up.name.getText())) inData = true;
          if (!method && ts.isMethodDeclaration(up)) method = up.name.getText();
          if (inData && ts.isCallExpression(up) && /\bimpoundProcess\.(create|update|upsert)\w*$/.test(up.expression.getText())) {
            for (let owner: ts.Node | undefined = up; owner && !method; owner = owner.parent) if (ts.isMethodDeclaration(owner) || ts.isFunctionDeclaration(owner)) method = owner.name?.getText() ?? "";
            const value = ts.isPropertyAssignment(node) ? node.initializer : undefined;
            if (value && ts.isStringLiteralLike(value)) {
              if (value.text === "DIRECT_RECYCLING") found.fixed.push(`${file.name} ${method}`);
            } else found.variable.push(`${file.name} ${method}`);
            break;
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { fixed: found.fixed.sort(), variable: found.variable.sort() };
}

const productSources = (): SourceFile[] => ["src", "scripts"].flatMap((dir) =>
  readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" }).filter((name) => /\.(ts|mjs|js)$/.test(name))
    .map((name) => ({ name: `${dir}/${name.replaceAll("\\", "/")}`, text: readFileSync(path.join(ROOT, dir, name), "utf8") })));

test("nenhuma outra via leva a reciclagem", async () => {
  const writers = situationWriters(productSources());
  assert.deepEqual(writers.fixed, [
    "src/modules/auction/auction-prisma.repository.ts reclassifyScrapAtomic",
    "src/modules/auction/auction-prisma.repository.ts reclassifyUnrecoverableAtomic",
  ], "só os dois atos do leilão gravam a reciclagem por valor fixo");
  // Gravação de valor variável: a mudança genérica (applyTransition) é barrada pela guarda, provado por HTTP logo abaixo.
  assert.ok(writers.variable.includes("src/modules/impound/impound-prisma.repository.ts applyTransition"), writers.variable.join(", "));
  // Um terceiro gravador, montado em memória, é acusado: por objeto e por SQL.
  const intruder = situationWriters([
    { name: "a.ts", text: 'class A { async sucata(tx) { await tx.impoundProcess.update({ where: { id }, data: { status: "DIRECT_RECYCLING" } }); } }' },
    { name: "b.ts", text: "const q = `UPDATE impound_processes SET status = 'DIRECT_RECYCLING' WHERE id = 1`;" },
  ]);
  assert.deepEqual(intruder.fixed, ["a.ts sucata", "b.ts SQL"]);

  await withApi(async (api) => {
    const tenantId = api.tenant.id;
    const custody = await vehicle(tenantId);
    const eligible = await vehicle(tenantId, { status: "AUCTION_ELIGIBLE" });
    await twoDesertedRounds(api, eligible);
    for (const [id, status] of [[custody, "ACTIVE_CUSTODY"], [eligible, "AUCTION_ELIGIBLE"]] as const) {
      const before = await portrait(tenantId, id);
      const reply = await api.as("tenant_admin", "POST", `/impound-processes/${id}/transitions`, { to: "DIRECT_RECYCLING", reason: "Laudo de inservibilidade" });
      assert.deepEqual(outcome(reply), { status: 409, reason: "auction_gate_unresolved" }, `${status}: ${JSON.stringify(reply.body)}`);
      assert.deepEqual(await portrait(tenantId, id), before, `${status}: nada muda`);
    }

    // Resultado do leilão, digitado ou importado: só vendido, sem lance e não pago.
    const branch = await getMemoryBranchRepositoryForTests().create({
      tenantId, name: "Filial do evento", code: "LEILAO", kind: "FILIAL", status: "active",
    });
    const event = ok(await api.as("tenant_admin", "POST", "/auction-events", {
      client_action_id: randomUUID(), name: "Leilão de teste", auction_on: new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10), classification: "CONSERVED",
      branch_id: branch.id, edict_on: new Date().toISOString().slice(0, 10),
    }), "evento");
    const eventId = String(event.id ?? event.data?.id);
    const invented = ["DIRECT_RECYCLING", "SCRAP", "RECYCLED", ""];
    const before = await portrait(tenantId, eligible);
    const typed = ok(await api.as("tenant_admin", "POST", `/auction-events/${eventId}/results`, { results: invented.map((value) => ({ process_id: eligible, round_number: 3, outcome: value })) }), "resultados");
    const imported = await api.as("tenant_admin", "POST", `/auction-events/${eventId}/result-import`, {
      file_name: "resultado.csv", content: ["process_id,round_number,outcome", ...invented.map((value) => `${eligible},3,${value}`)].join("\n"),
    });
    for (const [label, body] of [["digitado", typed], ["importado", imported.body]] as const) {
      const rows = (body.rows ?? body.data?.rows) as Json[];
      assert.deepEqual(rows.map((row) => row.code), invented.map(() => "OUTCOME_INVALID"), `${label}: ${JSON.stringify(body)}`);
    }
    assert.deepEqual(await portrait(tenantId, eligible), before);
  });
});

/** Lança as diárias vencidas e quita tudo no balcão, em dinheiro, na conta do pátio. */
async function settleAll(tenantId: string, processId: string, userId: string): Promise<void> {
  const charge = createMemoryChargeService();
  const actor = { tenantId, userId, roles: ["manager" as const], permissions: [...ROLE_PERMISSIONS.manager] };
  await charge.accrueProcess(tenantId, processId, new Date(), userId);
  const due = await charge.getSettleableDueCents(tenantId, processId);
  const account = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name: `Caixa ${processId.slice(0, 6)}`, kind: "cash", currency: "BRL", openingBalance: 0, status: "active" });
  await setProcessYardAccount(tenantId, processId, account.id);
  await charge.settle(actor as never, processId, { account_id: account.id, payment_method: "cash", amount: ((due?.dueCents ?? 0) / 100).toFixed(2), client_action_id: randomUUID() });
}

// A condução interna do leilão (B-LEILAO-ENVIO-E-RETORNO) vai trocar este caso e a frase da tela: lá estas rotas saem.
test("deserto tem saida e reciclado antigo continua igual", async () => {
  await withApi(async (api) => {
    const tenantId = api.tenant.id;
    const supervisor = (id: string, action: string, body: unknown = {}) => api.as("legacy_yard_supervisor", "POST", auctionRoute(id, action), body);

    const resold = await vehicle(tenantId, { status: "AUCTION_ELIGIBLE" });
    await twoDesertedRounds(api, resold);
    // Quem registra o edital da nova rodada pode ser o próprio Operador; avaliar e preparar é do Supervisor.
    await withInternalConduct(async () => {
      ok(await api.as("legacy_yard_operator", "POST", auctionRoute(resold, "/edicts"), edict(3)), "edital da 3ª rodada");
      ok(await supervisor(resold, "/appraisal", { round_number: 3, appraisal_amount: "10000.00", min_bid_amount: "5000.00" }), "avaliação");
      ok(await supervisor(resold, "/prep", { round_number: 3 }), "preparar");
      ok(await supervisor(resold, "/lot", { round_number: 3 }), "lotear");
    });
    assert.equal(await situation(tenantId, resold), "LOTTED", "segue para o lote na 3ª rodada");

    const paid = await vehicle(tenantId, { status: "AUCTION_ELIGIBLE" });
    await twoDesertedRounds(api, paid);
    await settleAll(tenantId, paid, api.user.id);
    // B-LEI-RETIRADA-QUITADO: a própria quitação total tira do leilão; a retirada à mão não tem mais o que fazer.
    assert.equal(await situation(tenantId, paid), "ACTIVE_CUSTODY", "a quitação já tirou do leilão");
    const again = await supervisor(paid, "/withdraw-settled");
    assert.equal(again.status, 409, "retirar de novo é recusado");
    assert.equal(again.body?.error?.reason, "invalid_transition");
    assert.equal(await situation(tenantId, paid), "ACTIVE_CUSTODY");
    ok(await api.as("legacy_yard_supervisor", "POST", `/impound-processes/${paid}/release/start`, recipientForStart), "a liberação abre");
    assert.equal(await situation(tenantId, paid), "RELEASE_IN_PROGRESS");

    // Quem já estava reciclado: a ficha abre, a diária continua parada, a vaga sai e a saída física segue a regra de antes.
    const recycled = await vehicle(tenantId, { status: "DIRECT_RECYCLING", frozenAt: new Date(Date.now() - 3 * DAY) });
    const view = ok(await api.as("legacy_yard_operator", "GET", auctionRoute(recycled)), "leitura do leilão");
    assert.equal(view.data.status, "DIRECT_RECYCLING");
    assert.equal((await createMemoryChargeService().accrueProcess(tenantId, recycled, new Date(), api.user.id)).accrued, 0, "nenhuma diária nova");
    assert.equal(await dailies(tenantId, recycled), 0);
    const yardId = (await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, recycled))!.yardId!;
    const [spot] = await getMemoryYardRepositoryForTests().listSpotsByYard({ tenantId, yardId });
    ok(await api.as("legacy_yard_operator", "DELETE", `/impound-processes/${recycled}/spot`, { spot_id: spot!.id }), "a vaga é liberada");
    ok(await api.as("tenant_admin", "POST", `/impound-processes/${recycled}/exits`, { destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Retirada da sucata", ...(await authorizedExit({ tenantId }, recycled)) }), "saída física");
    assert.equal(await situation(tenantId, recycled), "TRANSFERRED_OUT");
  });
});

test("a chave so liga com valor verdadeiro e o codigo guardado funciona", async () => {
  const parsed = (value?: string) => envSchema.parse(value === undefined ? {} : { AUCTION_INTERNAL_CONDUCT_ENABLED: value }).AUCTION_INTERNAL_CONDUCT_ENABLED;
  assert.deepEqual([undefined, "", "false", "0", "ture"].map(parsed), [false, false, false, false, false], "ausente, vazia ou errada: desligada");
  assert.equal(parsed("true"), true);
  assert.equal(env.AUCTION_INTERNAL_CONDUCT_ENABLED, false, "o servidor sobe com a chave desligada");

  await withApi(async (api) => {
    const id = await vehicle(api.tenant.id);
    assert.equal(ok(await api.as("tenant_admin", "GET", auctionRoute(id)), "leitura").data.directRecyclingEnabled, false, "a leitura avisa a tela");
  });

  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  env.AUCTION_DIRECT_RECYCLING_ENABLED = true;
  try {
    await withApi(async (api) => {
      const tenantId = api.tenant.id;
      const seed = async () => {
        const [custody, eligible] = [await vehicle(tenantId, { enteredAt: new Date(Date.now() - 370 * DAY) }), await vehicle(tenantId, { status: "AUCTION_ELIGIBLE" })];
        await twoDesertedRounds(api, eligible);
        return [recyclePath(custody, "/reclassify-unrecoverable", UNRECOVERABLE), recyclePath(eligible, "/reclassify-scrap", {})];
      };
      const recyclePath = (id: string, action: string, body: unknown) => ({ id, run: () => api.as("legacy_yard_supervisor", "POST", auctionRoute(id, action), body) });

      for (const { id, run } of await seed()) {
        assert.equal(ok(await api.as("legacy_yard_supervisor", "GET", auctionRoute(id)), "leitura").data.directRecyclingEnabled, true);
        assert.equal((await run()).status, 200);
        assert.equal(await situation(tenantId, id), "DIRECT_RECYCLING");
        assert.ok((await dailies(tenantId, id)) > 0, "lança as diárias vencidas, como antes");
      }
      for (const { id, run } of await seed()) {
        await getMemoryImpoundRepositoryForTests().createLegalRestriction({
          tenantId, processId: id, type: "RENAJUD", reason: "Restrição de trânsito", origin: "MANUAL", validFrom: new Date(Date.now() - DAY), createdBy: randomUUID(),
        } as Parameters<ReturnType<typeof getMemoryImpoundRepositoryForTests>["createLegalRestriction"]>[0]);
        const before = await portrait(tenantId, id);
        assert.deepEqual(outcome(await run()), { status: 409, reason: "recycling_blocked_by_renajud" }, "Renajud continua travando");
        assert.deepEqual(await portrait(tenantId, id), before);
      }
    });
  } finally {
    env.AUCTION_INTERNAL_CONDUCT_ENABLED = false;
    env.AUCTION_DIRECT_RECYCLING_ENABLED = false;
  }
});
