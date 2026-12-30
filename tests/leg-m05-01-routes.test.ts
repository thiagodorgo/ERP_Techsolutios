import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { FiscalTaxRule } from "../src/modules/fiscal/fiscal.types.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

async function setup(taxProfile = false, clock?: () => Date) {
  const [{ default: express }, { createPayoutRouter }, { getMemoryYardRepositoryForTests }, { getMemoryUserAccessScopeStoreForTests }] = await Promise.all([
    import("express"), import("../src/modules/payouts/payout.routes.js"), import("../src/modules/yard/yard.service.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"),
  ]);
  const tenantId = randomUUID(), otherTenant = randomUUID(), userId = randomUUID();
  const yardRepo = getMemoryYardRepositoryForTests();
  const makeYard = (tenant: string) => yardRepo.createYard({ tenantId: tenant, branchId: randomUUID(), name: "Pátio sintético", address: "Local sintético", timezone: "UTC" });
  const yard = await makeYard(tenantId), otherYard = await makeYard(tenantId), foreignYard = await makeYard(otherTenant);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId,
    scopes: [{ scopeType: "YARD", resourceId: yard.id }] });
  const scopes = getMemoryUserAccessScopeStoreForTests();
  const resolvePayout = taxProfile || clock ? await (async () => {
    const [{ InMemoryPayoutRepository }, { PayoutService }] = await Promise.all([
      import("../src/modules/payouts/payout.repository.js"),
      import("../src/modules/payouts/payout.service.js"),
    ]);
    const repository = Object.assign(new InMemoryPayoutRepository(), {
      async listYardTaxProfile() { return rules; },
      async createTaxProfileDraft(_actor: unknown, draft: Omit<FiscalTaxRule, "id">) {
        const rule = { ...draft, id: randomUUID() };
        rules.push(rule);
        return rule;
      },
    });
    const service = new PayoutService(repository, clock ?? (() => new Date("2026-12-29T12:00:00Z")), scopes);
    return async () => service;
  })() : undefined;
  const rules: FiscalTaxRule[] = [];
  const app = express(); app.use(express.json()); app.use("/api/v1", createPayoutRouter(resolvePayout));
  app.use((_request, response) => { response.status(404).json({ error: { reason: "route_not_found" } }); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const request = async (role: string, path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  return { tenantId, yard, otherYard, foreignYard, request,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

test("T-14 HTTP · cadastro municipal abre rascunho sem vigência e a leitura preserva a precisão", async () => {
  const h = await setup(true);
  try {
    const path = `/payouts/yards/${h.yard.id}/tax-profile`;
    const input = { taxCode: "ISS", ratePercent: "5.000001", regime: "NORMAL", source: "Cadastro fiscal" };
    const created = await h.request("finance", path, "POST", input);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.status, "DRAFT");
    assert.equal(created.body.scopeType, "YARD");
    assert.equal(created.body.taxLevel, "MUNICIPAL");
    assert.equal(created.body.yardId, h.yard.id);
    assert.equal(created.body.effectiveFrom, undefined);
    assert.equal(created.body.tenantId, undefined);
    assert.equal((await h.request("auditor", path, "POST", input)).status, 403);
    for (const field of [{ yardId: h.otherYard.id }, { effectiveFrom: "2026-12-29" }, { status: "ACTIVE" }]) {
      assert.equal((await h.request("finance", path, "POST", { ...input, ...field })).status, 422);
    }
    const read = await h.request("finance", path);
    assert.equal(read.status, 200);
    assert.equal(read.body.items[0].ratePercent, "5.000001");
    assert.deepEqual(read.body.items, [created.body]);
  } finally { await h.close(); }
});

test("T-N9-CONTA: cadastro exige referência de conta e não grava na recusa", async () => {
  const h = await setup();
  try {
    const path = `/payouts/yards/${h.yard.id}/recipients`;
    const input = { displayName: "Recebedor", effectiveFrom: "2026-01-01" };
    for (const paymentAccountRef of [undefined, null, "", "   "]) {
      const response = await h.request("finance", path, "POST", { ...input, paymentAccountRef });
      assert.equal(response.status, 422, "criação sem referência de conta");
      assert.equal(response.body.error.code, "UNPROCESSABLE_ENTITY");
      assert.equal(response.body.error.reason, "payment_account_required");
      assert.deepEqual(response.body.error.fields, ["paymentAccountRef"]);
      assert.deepEqual((await h.request("finance", path)).body, { items: [] });
    }
    const invalidRef = "conta-sintetica".repeat(20);
    const invalid = await h.request("finance", path, "POST", { ...input, paymentAccountRef: invalidRef });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.body.error.reason, "invalid_payment_account");
    assert.equal(JSON.stringify(invalid.body).includes(invalidRef), false);
    assert.deepEqual((await h.request("finance", path)).body, { items: [] });
  } finally { await h.close(); }
});

test("T-12/T-19: fluxo HTTP de recebedor e regra sem divulgar conta", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    const effectiveFrom = "2026-01-01T00:00:00.000Z";
    const missingRecipientDate = await h.request("finance", `${root}/recipients`, "POST", { displayName: "Sem vigência" });
    assert.equal(missingRecipientDate.status, 422);
    assert.equal(missingRecipientDate.body.error.reason, "payout_recipient_vigency_required");
    const created = await h.request("finance", `${root}/recipients`, "POST", { displayName: "Recebedor", effectiveFrom, paymentAccountRef: "conta-sintetica-secreta" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(JSON.stringify(created.body).includes("conta-sintetica-secreta"), false);
    const id = created.body.id as string;
    assert.ok(id);
    assert.equal(created.body.status, "PENDING_ACCOUNT");
    assert.equal(created.body.accountConfirmed, false);
    assert.equal(created.body.effectiveFrom, effectiveFrom);
    const read = await h.request("manager", `${root}/recipients`);
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.items.map((item: { id: string }) => item.id), [id]);
    assert.equal(JSON.stringify(read.body).includes("conta-sintetica-secreta"), false);
    const confirmPath = `${root}/recipients/${id}/confirm-account`;
    for (const paymentAccountRef of [null, "", "  "]) {
      const rejected = await h.request("finance", confirmPath, "POST", { paymentAccountRef });
      assert.equal(rejected.status, 422);
    }
    const confirmed = await h.request("finance", confirmPath, "POST", {});
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.status, "ACTIVE");
    assert.equal(confirmed.body.accountConfirmed, true);
    const rule = { scope: "YARD", recipientId: id, percentage: "10", reason: "configuração" };
    const missingRuleDate = await h.request("finance", `${root}/rules`, "POST", rule);
    assert.equal(missingRuleDate.status, 422);
    assert.equal(missingRuleDate.body.error.reason, "payout_rule_vigency_required");
    const draft = await h.request("finance", `${root}/rules`, "POST", { ...rule, effectiveFrom });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    assert.equal(draft.body.effectiveFrom, effectiveFrom);
    const missingVigency = await h.request("manager", `${root}/rules?missingVigency=true`);
    assert.equal(missingVigency.status, 200);
    assert.deepEqual(missingVigency.body, { items: [] });
    const active = await h.request("finance", `${root}/rules/${draft.body.id}/activate`, "POST", { reason: "ativação" });
    assert.equal(active.status, 200, JSON.stringify(active.body));
    assert.equal(active.body.status, "ACTIVE");
    const readRule = await h.request("manager", `${root}/rules?scope=YARD`);
    assert.equal(readRule.status, 200);
    assert.equal(readRule.body.id, active.body.id);
    assert.equal(JSON.stringify(readRule.body).includes("conta-sintetica-secreta"), false);
  } finally { await h.close(); }
});

test("B-LEG-M05-10: histórico devolve as versões que valeram, da mais nova para a mais antiga, sem conta nem identificador de pessoa", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    assert.deepEqual((await h.request("auditor", `${root}/rules/history`)).body, { items: [] });
    const effectiveFrom = "2026-01-01T00:00:00.000Z";
    const recipient = await h.request("finance", `${root}/recipients`, "POST", { displayName: "Recebedor", effectiveFrom, paymentAccountRef: "conta-sintetica-secreta" });
    await h.request("finance", `${root}/recipients/${recipient.body.id}/confirm-account`, "POST", {});
    for (const [percentage, reason] of [["10", "primeiro acordo"], ["12.5", "novo acordo"]]) {
      const draft = await h.request("finance", `${root}/rules`, "POST", { scope: "YARD", recipientId: recipient.body.id, percentage, reason: "rascunho", effectiveFrom });
      assert.equal((await h.request("finance", `${root}/rules/${draft.body.id}/activate`, "POST", { reason })).status, 200);
    }
    for (const role of ["finance", "manager", "auditor"]) {
      const history = await h.request(role, `${root}/rules/history`);
      assert.equal(history.status, 200, role);
      assert.deepEqual(history.body.items.map((item: Record<string, unknown>) => [item.version, item.status, item.reason]), [[2, "ACTIVE", "novo acordo"], [1, "ARCHIVED", "primeiro acordo"]]);
      assert.deepEqual(history.body.items[1].shares, [{ recipientId: recipient.body.id, recipientName: "Recebedor", percentage: "10.000000" }]);
      assert.equal(history.body.items[1].effectiveTo, history.body.items[0].effectiveFrom, "uma versão acaba quando a outra começa");
      assert.doesNotMatch(JSON.stringify(history.body), /secreta|tenant|confirmedBy"|createdBy/);
    }
    for (const id of [h.otherYard.id, h.foreignYard.id]) assert.equal((await h.request("finance", `/payouts/yards/${id}/rules/history`)).status, 404);
    assert.equal((await h.request("operator", `${root}/rules/history`)).status, 403);
    assert.equal((await h.request("finance", `${root}/rules/history?limit=1`)).status, 422);
  } finally { await h.close(); }
});

test("T-16/T-19: permissões, plataforma e escopo recusam antes de gravar", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    assert.equal((await h.request("manager", `${root}/recipients`, "POST", { displayName: "Negado" })).status, 403);
    assert.equal((await h.request("operator", `${root}/recipients`)).status, 403);
    for (const role of ["platform_admin", "super_admin"]) {
      const denied = await h.request(role, `${root}/recipients`);
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.reason, "platform_identity_forbidden");
    }
    for (const id of [h.otherYard.id, h.foreignYard.id]) {
      const denied = await h.request("finance", `/payouts/yards/${id}/recipients`, "POST", { displayName: "Negado" });
      assert.equal(denied.status, 404);
      assert.equal(denied.body.error.reason, "not_found");
    }
    const after = await h.request("manager", `${root}/recipients`);
    assert.deepEqual(after.body.items, []);
  } finally { await h.close(); }
});

test("T-12/T-19: payload não escolhe organização nem pátio", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    const response = await h.request("finance", `${root}/recipients`, "POST", { displayName: "Negado", tenantId: randomUUID(), yardId: h.otherYard.id });
    assert.equal(response.status, 422);
    const after = await h.request("finance", `${root}/recipients`);
    assert.deepEqual(after.body.items, []);
  } finally { await h.close(); }
});

test("F18: filtros de recebedores no pátio não incluem cadastros completos e únicos", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}/recipients`;
    const created = await h.request("finance", root, "POST", {
      displayName: "Recebedor único",
      effectiveFrom: "2026-01-01T00:00:00Z",
      paymentAccountRef: "conta-sintetica",
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual((await h.request("manager", root)).body.items.map((item: { id: string }) => item.id), [created.body.id]);
    for (const filter of ["duplicates", "missingVigency"]) {
      const response = await h.request("manager", `${root}?${filter}=true`);
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.items, []);
    }
  } finally { await h.close(); }
});

test("T-19P: montagem real serve a leitura tenant e exige módulo de pátio", async () => {
  const [{ app }, { getMemoryYardRepositoryForTests }, { getMemoryUserAccessScopeStoreForTests }, { classifyRoute }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/yard/yard.service.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"), import("../src/modules/navigation/route-modules.js"),
  ]);
  const tenantId = randomUUID(), userId = randomUUID();
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId, branchId: randomUUID(), name: "Pátio", address: "Endereço", timezone: "UTC" });
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: yard.id }] });
  for (const method of ["GET", "POST"]) {
    assert.deepEqual(classifyRoute(method, `/payouts/yards/${yard.id}/recipients`), { kind: "MODULO", modules: ["patios"] });
    assert.deepEqual(classifyRoute(method, `/payouts/yards/${yard.id}/rules`), { kind: "MODULO", modules: ["patios"] });
  }
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts/yards/${yard.id}/recipients`,
      { headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" } });
    assert.equal(response.status, 200, await response.text());
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

test("T-16: token de plataforma é recusado pelo app antes do gate de módulo", async () => {
  const [{ app }, { signAccessToken }] = await Promise.all([import("../src/app.js"), import("../src/modules/auth/services/jwt.service.js")]);
  const token = await signAccessToken({ user_id: randomUUID(), tenant_id: "platform", email: "ator@example.test", roles: ["platform_admin"] });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts/yards/${randomUUID()}/recipients`;
    for (const method of ["GET", "POST"]) {
      const response = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
      const body = await response.json() as { error?: { reason?: string } };
      assert.equal(response.status, 403);
      assert.equal(body.error?.reason, "platform_identity_forbidden");
    }
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

test("CEN-ROTA: papéis de campo não alcançam nenhuma das sete rotas", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    const routes: ReadonlyArray<readonly [string, string]> = [
      ["GET", `${root}/recipients`], ["POST", `${root}/recipients`],
      ["POST", `${root}/recipients/${randomUUID()}/confirm-account`],
      ["GET", `${root}/rules?scope=YARD`], ["POST", `${root}/rules`], ["GET", `${root}/rules/history`],
      ["POST", `${root}/rules/${randomUUID()}/activate`],
    ];
    for (const role of ["field_technician", "technician"]) for (const [method, path] of routes) {
      const response = await h.request(role, path, method, method === "POST" ? {} : undefined);
      assert.equal(response.status, 403, `${role} ${method} ${path}`);
    }
  } finally { await h.close(); }
});

// ---------------------------------------------------------------------------
// T-17a (EF2-07/CA-F2-07): contrato executável da porta de plataforma da fatia
// comercial, linha a linha do plano:558–562. Memória: store fake injetado no
// 7º parâmetro do createPlatformRouter implementando as três interfaces do
// serviço; parseadores (controller), serviço e portões são os reais.
// Portões: permissão própria da fatia e papel platform_admin.
// ---------------------------------------------------------------------------

const DOOR_ACTOR = "54df0c48-67f8-43e1-8cf9-1d97e68a66e2";

type ShareRow = {
  id: string;
  rate_percent: string;
  status: string;
  version: number;
  contract_approved_at: Date | null;
  effective_from: Date | null;
  updated_at: Date;
};

function createShareDoorFixture(knownOrgs: readonly string[], OrgNotFound: new () => Error) {
  const rowsByTenant = new Map<string, ShareRow[]>();
  const receipts = new Map<string, Record<string, unknown>>();
  const audits: unknown[] = [];
  const known = new Set(knownOrgs);
  const receiptKey = (tenantId: string, actorUserId: string, kind: string, clientActionId: string) =>
    JSON.stringify([tenantId, actorUserId, kind, clientActionId]);
  const shareWriteTransaction = (tenantId: string, kind: string) => ({
    async findReceipt(actorUserId: string, clientActionId: string) {
      return receipts.get(receiptKey(tenantId, actorUserId, kind, clientActionId)) ?? null;
    },
    async insertReceipt({ actorUserId, clientActionId, ...result }: { actorUserId: string; clientActionId: string } & Record<string, unknown>) {
      receipts.set(receiptKey(tenantId, actorUserId, kind, clientActionId), result);
    },
    async insertAudit(input: unknown) {
      audits.push({ tenantId, kind, ...input as object });
    },
  });
  const store = {
    async findActive(tenantId: string) {
      if (!known.has(tenantId)) return undefined;
      return (rowsByTenant.get(tenantId) ?? []).find((row) => row.status === "ACTIVE") ?? null;
    },
    async listVersions(tenantId: string) {
      if (!known.has(tenantId)) return undefined;
      return [...(rowsByTenant.get(tenantId) ?? [])].sort((first, second) => second.version - first.version);
    },
    async withVersionCreate(tenantId: string, work: (tx: never) => Promise<unknown>) {
      if (!known.has(tenantId)) throw new OrgNotFound();
      return work({
        ...shareWriteTransaction(tenantId, "VERSION_CREATE"),
        async findLatestVersionNumber() {
          const rows = rowsByTenant.get(tenantId) ?? [];
          return rows.length > 0 ? Math.max(...rows.map((row) => row.version)) : null;
        },
        async insertDraft({ rate_percent, version }: { actorUserId: string; rate_percent: string; reason: string; version: number }) {
          const row: ShareRow = {
            id: randomUUID(), rate_percent, status: "DRAFT", version,
            contract_approved_at: null, effective_from: null, updated_at: new Date(),
          };
          rowsByTenant.set(tenantId, [...(rowsByTenant.get(tenantId) ?? []), row]);
          return row;
        },
      } as never);
    },
    async withVersionChange(tenantId: string, kind: string, work: (tx: never) => Promise<unknown>) {
      return work({
        ...shareWriteTransaction(tenantId, kind),
        async findVersion(id: string) {
          return (rowsByTenant.get(tenantId) ?? []).find((row) => row.id === id) ?? null;
        },
        async approveDraft({ id, at }: { actorUserId: string; id: string; at: Date }) {
          const next = (rowsByTenant.get(tenantId) ?? []).map((row) =>
            row.id === id ? { ...row, contract_approved_at: at, updated_at: at } : row);
          rowsByTenant.set(tenantId, next);
          return next.find((row) => row.id === id)!;
        },
        async activateDraft({ id, at }: { actorUserId: string; id: string; at: Date; reason: string }) {
          const next = (rowsByTenant.get(tenantId) ?? []).map((row) =>
            row.id === id ? { ...row, status: "ACTIVE", effective_from: at, updated_at: at }
              : row.status === "ACTIVE" ? { ...row, status: "ARCHIVED", updated_at: at } : row);
          rowsByTenant.set(tenantId, next);
          return next.find((row) => row.id === id)!;
        },
      } as never);
    },
  };
  return { store, audits, rows: rowsByTenant };
}

async function setupPlatformShareDoor(resolveConnect?: Parameters<typeof import("../src/modules/platform/platform.routes.js").createPlatformRouter>[7]) {
  const [{ default: express }, { createPlatformRouter }, { PayoutError }] = await Promise.all([
    import("express"),
    import("../src/modules/platform/platform.routes.js"),
    import("../src/modules/payouts/payout.types.js"),
  ]);
  const orgA = randomUUID();
  const orgB = randomUUID();
  const fixture = createShareDoorFixture([orgA, orgB], class extends PayoutError {
    constructor() { super(404, "org_not_found", "Organization was not found."); }
  });
  const app = express();
  app.use(express.json());
  app.use("/api/v1/platform", createPlatformRouter(
    undefined, undefined, undefined, undefined, undefined, undefined, async () => fixture.store, resolveConnect));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/platform`;
  const request = async (role: string | null, path: string, method = "GET", body?: unknown, permissions?: string) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (role !== null) {
      headers["x-tenant-id"] = "platform";
      headers["x-user-id"] = DOOR_ACTOR;
      headers["x-role"] = role;
      if (permissions !== undefined) headers["x-permissions"] = permissions;
    }
    const response = await fetch(`${base}${path}`, {
      method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: response.status, body: parsed as { data?: any; error?: { code?: string; reason?: string } } };
  };
  return { orgA, orgB, fixture, request, close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

const PUBLIC_KEYS = ["contract_approval_present", "contract_approved_at", "effective_from", "id", "rate_percent", "status", "updated_at", "version"];

test("T-17a: portões da porta comercial — ator, papel de organização, super_admin e platform_admin", async () => {
  const h = await setupPlatformShareDoor();
  try {
    const ratePath = `/tenants/${h.orgA}/payout-share-rate`;
    const versionsPath = `${ratePath}/versions`;
    const draftBody = { rate_percent: "2.5", reason: "Condição comercial", client_action_id: "gate-1" };

    const anonymous = await h.request(null, ratePath);
    assert.equal(anonymous.status, 403);
    assert.equal(anonymous.body.error?.reason, "platform_actor_required");

    for (const path of [ratePath, versionsPath]) {
      const tenantAdmin = await h.request("tenant_admin", path, "GET", undefined, "platform:payout-share:manage");
      assert.equal(tenantAdmin.status, 403, `tenant_admin ${path}`);
      assert.equal(tenantAdmin.body.error?.reason, "platform_permission_required");
      const superAdmin = await h.request("super_admin", path);
      assert.equal(superAdmin.status, 403, `super_admin ${path}`);
      assert.equal(superAdmin.body.error?.reason, "platform_admin_required");
    }
    const superAdminWrite = await h.request("super_admin", versionsPath, "POST", draftBody);
    assert.equal(superAdminWrite.status, 403);
    assert.equal(superAdminWrite.body.error?.reason, "platform_admin_required");

    const billingOnly = await h.request("platform_admin", versionsPath, "POST", draftBody, "platform:billing:manage");
    assert.equal(billingOnly.status, 403);
    assert.equal(billingOnly.body.error?.reason, "platform_permission_required");

    assert.deepEqual(h.fixture.rows.get(h.orgA) ?? [], [], "recusas não escrevem");
    const allowed = await h.request("platform_admin", ratePath);
    assert.equal(allowed.status, 200);
    assert.deepEqual(allowed.body, { data: null });
  } finally { await h.close(); }
});

test("T-17a: contrato das cinco operações da fatia comercial, linha a linha", async () => {
  const h = await setupPlatformShareDoor();
  try {
    const admin = "platform_admin";
    const ratePath = `/tenants/${h.orgA}/payout-share-rate`;
    const versionsPath = `${ratePath}/versions`;

    const invalidUuid = await h.request(admin, `/tenants/nao-e-uuid/payout-share-rate`);
    assert.equal(invalidUuid.status, 400);
    assert.equal(invalidUuid.body.error?.reason, "invalid_tenant_id");

    const missingOrg = await h.request(admin, `/tenants/${randomUUID()}/payout-share-rate`);
    assert.equal(missingOrg.status, 404);
    assert.equal(missingOrg.body.error?.reason, "org_not_found");
    const missingOrgCreate = await h.request(admin, `/tenants/${randomUUID()}/payout-share-rate/versions`, "POST",
      { rate_percent: "1", reason: "r", client_action_id: "org-ausente" });
    assert.equal(missingOrgCreate.status, 404);
    assert.equal(missingOrgCreate.body.error?.reason, "org_not_found");

    const emptyHistory = await h.request(admin, versionsPath);
    assert.equal(emptyHistory.status, 200);
    assert.deepEqual(emptyHistory.body, { data: [] });

    const draftBody = { rate_percent: "2.5", reason: "Condição comercial", client_action_id: "criar-1" };
    const created = await h.request(admin, versionsPath, "POST", draftBody);
    assert.equal(created.status, 201);
    assert.deepEqual(Object.keys(created.body.data).sort(), PUBLIC_KEYS);
    assert.equal(created.body.data.status, "DRAFT");
    assert.equal(created.body.data.version, 1);
    assert.equal(created.body.data.rate_percent, "2.500000");
    assert.equal(created.body.data.contract_approval_present, false);
    assert.equal(created.body.data.effective_from, null);
    const rateId = created.body.data.id as string;

    const replay = await h.request(admin, versionsPath, "POST", draftBody);
    assert.equal(replay.status, 201, "replay devolve o status do ato original");
    assert.deepEqual(replay.body.data, created.body.data, "replay devolve o corpo DRAFT original");

    const divergent = await h.request(admin, versionsPath, "POST", { ...draftBody, rate_percent: "3" });
    assert.equal(divergent.status, 409);
    assert.equal(divergent.body.error?.reason, "client_action_conflict");

    const tenantInBody = await h.request(admin, versionsPath, "POST", { ...draftBody, client_action_id: "criar-2", tenant_id: h.orgB });
    assert.equal(tenantInBody.status, 400);
    assert.equal(tenantInBody.body.error?.reason, "invalid_body_field");

    const invalidRate = await h.request(admin, versionsPath, "POST", { ...draftBody, client_action_id: "criar-3", rate_percent: "101" });
    assert.equal(invalidRate.status, 422);
    assert.equal(invalidRate.body.error?.reason, "invalid_rate");

    const earlyActivate = await h.request(admin, `${versionsPath}/${rateId}/activate`, "POST",
      { reason: "Ativar sem aprovação", client_action_id: "ativar-1" });
    assert.equal(earlyActivate.status, 422);
    assert.equal(earlyActivate.body.error?.reason, "contract_approval_required");
    const afterRefusal = await h.request(admin, versionsPath);
    assert.equal(afterRefusal.body.data[0].status, "DRAFT", "recusa sem efeito");
    assert.equal(afterRefusal.body.data[0].effective_from, null);

    const approved = await h.request(admin, `${versionsPath}/${rateId}/contract-approval`, "POST",
      { approval_reference: "Contrato 12/2026", reason: "Aprovar condição", client_action_id: "aprovar-1" });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.data.status, "DRAFT");
    assert.equal(approved.body.data.contract_approval_present, true);

    const foreignRate = await h.request(admin, `/tenants/${h.orgB}/payout-share-rate/versions`, "POST",
      { rate_percent: "5", reason: "Condição de B", client_action_id: "criar-b" });
    assert.equal(foreignRate.status, 201);
    const crossOrg = await h.request(admin, `${versionsPath}/${foreignRate.body.data.id}/contract-approval`, "POST",
      { approval_reference: "Contrato de B", reason: "Aprovar em A", client_action_id: "aprovar-cruzado" });
    assert.equal(crossOrg.status, 404, "rateId de outra organização é opaco");
    assert.equal(crossOrg.body.error?.reason, "rate_not_found");
    const invalidRateId = await h.request(admin, `${versionsPath}/nao-e-uuid/activate`, "POST",
      { reason: "Ativar", client_action_id: "ativar-2" });
    assert.equal(invalidRateId.status, 404);
    assert.equal(invalidRateId.body.error?.reason, "rate_not_found");

    const activated = await h.request(admin, `${versionsPath}/${rateId}/activate`, "POST",
      { reason: "Ativar condição", client_action_id: "ativar-3" });
    assert.equal(activated.status, 200);
    assert.equal(activated.body.data.status, "ACTIVE");
    assert.equal(activated.body.data.rate_percent, "2.500000");
    assert.equal(activated.body.data.contract_approval_present, true);

    const current = await h.request(admin, ratePath);
    assert.equal(current.status, 200);
    assert.deepEqual(current.body.data, activated.body.data);

    const secondDraft = await h.request(admin, versionsPath, "POST",
      { rate_percent: "3.5", reason: "Nova condição", client_action_id: "criar-4" });
    assert.equal(secondDraft.status, 201);
    assert.equal(secondDraft.body.data.version, 2);
    const history = await h.request(admin, versionsPath);
    assert.equal(history.status, 200);
    assert.deepEqual(history.body.data.map((row: { version: number }) => row.version), [2, 1], "histórico version DESC");
  } finally { await h.close(); }
});

test("T-17a: rate_percent zero ativa sem aprovação contratual (zero/vazio desliga)", async () => {
  const h = await setupPlatformShareDoor();
  try {
    const admin = "platform_admin";
    const versionsPath = `/tenants/${h.orgA}/payout-share-rate/versions`;
    const zero = await h.request(admin, versionsPath, "POST",
      { rate_percent: "0", reason: "Desligar a fatia", client_action_id: "zero-1" });
    assert.equal(zero.status, 201);
    assert.equal(zero.body.data.rate_percent, "0.000000");
    const activated = await h.request(admin, `${versionsPath}/${zero.body.data.id}/activate`, "POST",
      { reason: "Confirmar desligamento", client_action_id: "zero-2" });
    assert.equal(activated.status, 200);
    assert.equal(activated.body.data.status, "ACTIVE");
    assert.equal(activated.body.data.contract_approval_present, false);
  } finally { await h.close(); }
});

test("T-7 HTTP · grava e ativa percentual com contrato e lê configuração sem credencial", async () => {
  const { createPlatformVehicleConnectService } = await import("../src/modules/platform/platform-vehicle-connect.service.js");
  const connect = createPlatformVehicleConnectService({
    bindings: {
      read: async () => null,
      readVersion: async () => null,
      change: async () => { throw new Error("O percentual não altera o vínculo."); },
    },
    credentialMetadata: async () => null,
    isReleased: () => false,
  });
  const h = await setupPlatformShareDoor(async () => connect);
  const role = "platform_admin";
  const settings = `/tenants/${h.orgA}/vehicle-connect/test`;
  const versions = `/tenants/${h.orgA}/payout-share-rate/versions`;
  try {
    const initial = await h.request(role, settings);
    assert.equal(initial.status, 200);
    assert.equal(initial.body.data.active_rate, null);
    assert.equal(initial.body.data.credential, null);
    const created = await h.request(role, versions, "POST", {
      rate_percent: "2.500001", reason: "Cadastro inicial", client_action_id: "veiculo-taxa-1",
    });
    assert.equal(created.status, 201);
    const rateId = created.body.data.id as string;
    const rejected = await h.request(role, `${versions}/${rateId}/activate`, "POST", {
      reason: "Publicar", client_action_id: "veiculo-publicar-sem-contrato",
    });
    assert.equal(rejected.status, 422);
    assert.equal((await h.request(role, `${versions}/${rateId}/contract-approval`, "POST", {
      reason: "Contrato conferido", approval_reference: "Exemplo", client_action_id: "veiculo-contrato",
    })).status, 200);
    assert.equal((await h.request(role, `${versions}/${rateId}/activate`, "POST", {
      reason: "Publicar", client_action_id: "veiculo-publicar",
    })).status, 200);
    const configured = await h.request(role, settings);
    assert.equal(configured.status, 200);
    assert.equal(configured.body.data.active_rate.rate_percent, "2.500001");
    assert.equal(configured.body.data.active_rate.contract_approval_present, true);
    assert.equal(configured.body.data.credential, null);
    assert.equal((await h.request(role, `${settings}/test-connection`, "POST")).body.error?.reason, "vehicle_connect_held");
  } finally {
    await h.close();
  }
});

test("T-F3-DB-01 em memória: leitura não autoriza criar ou ativar regra de repasse", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    const effectiveFrom = "2024-01-01T00:00:00.000Z";
    const recipient = await h.request("finance", `${root}/recipients`, "POST", {
      displayName: "Recebedor sintético", paymentAccountRef: "conta-sintetica", effectiveFrom,
    });
    assert.equal(recipient.status, 201, JSON.stringify(recipient.body));
    const confirmed = await h.request("finance", `${root}/recipients/${recipient.body.id}/confirm-account`, "POST", {});
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

    const input = { scope: "YARD", recipientId: recipient.body.id, percentage: "12.5", effectiveFrom, reason: "Regra sintética" };
    const initialDraft = await h.request("finance", `${root}/rules`, "POST", { ...input, percentage: "10" });
    assert.equal(initialDraft.status, 201, JSON.stringify(initialDraft.body));
    const initial = await h.request("finance", `${root}/rules/${initialDraft.body.id}/activate`, "POST", { reason: input.reason, expectedActiveRuleId: null });
    assert.equal(initial.status, 200, JSON.stringify(initial.body));

    const draft = await h.request("finance", `${root}/rules`, "POST", input);
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const activationPath = `${root}/rules/${draft.body.id}/activate`;
    const activation = { expectedActiveRuleId: initial.body.id, reason: input.reason };

    const rule = await h.request("manager", `${root}/rules?scope=YARD`);
    assert.equal(rule.status, 200, JSON.stringify(rule.body));
    assert.equal(rule.body.id, initial.body.id);

    const creationDenied = await h.request("manager", `${root}/rules`, "POST", input);
    assert.deepEqual([creationDenied.status, creationDenied.body.error?.reason], [403, "permission_required"]);
    const activationDenied = await h.request("manager", activationPath, "POST", activation);
    assert.deepEqual([activationDenied.status, activationDenied.body.error?.reason], [403, "permission_required"]);
    assert.deepEqual(await h.request("manager", `${root}/rules?scope=YARD`), rule);

    const activated = await h.request("finance", activationPath, "POST", activation);
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    assert.deepEqual([activated.body.status, activated.body.version, activated.body.percentage], ["ACTIVE", 2, "12.500000"]);
  } finally {
    await h.close();
  }
});

test("F3: relógio regressivo recusa a troca sem alterar a vigência ou consumir o rascunho", async () => {
  const start = "2026-12-29T12:00:00.000Z";
  let now = new Date(start);
  const h = await setup(false, () => now);
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    const effectiveFrom = "2026-01-01T00:00:00.000Z";
    const recipient = await h.request("finance", `${root}/recipients`, "POST", {
      displayName: "Recebedor sintético", paymentAccountRef: "conta-sintetica", effectiveFrom,
    });
    assert.equal(recipient.status, 201, JSON.stringify(recipient.body));
    const account = await h.request("finance", `${root}/recipients/${recipient.body.id}/confirm-account`, "POST", {});
    assert.equal(account.status, 200, JSON.stringify(account.body));

    const reason = "Troca sintética";
    const input = { scope: "YARD", recipientId: recipient.body.id, percentage: "10", effectiveFrom, reason };
    const first = await h.request("finance", `${root}/rules`, "POST", input);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const active = await h.request("finance", `${root}/rules/${first.body.id}/activate`, "POST", {
      expectedActiveRuleId: null, reason,
    });
    assert.equal(active.status, 200, JSON.stringify(active.body));
    assert.equal(active.body.effectiveFrom, start);

    const next = await h.request("finance", `${root}/rules`, "POST", { ...input, percentage: "12.5" });
    assert.equal(next.status, 201, JSON.stringify(next.body));
    const path = `${root}/rules/${next.body.id}/activate`;
    const replacement = { expectedActiveRuleId: active.body.id, reason };
    const historyPath = `${root}/rules/history`;
    const before = await h.request("finance", historyPath);
    assert.equal(before.status, 200, JSON.stringify(before.body));

    now = new Date(Date.parse(start) - 1);
    const rejected = await h.request("finance", path, "POST", replacement);
    assert.deepEqual([rejected.status, rejected.body.error?.reason], [409, "payout_rule_vigency_conflict"], JSON.stringify(rejected.body));
    assert.deepEqual(await h.request("finance", historyPath), before);

    now = new Date(Date.parse(start) + 1);
    const accepted = await h.request("finance", path, "POST", replacement);
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.deepEqual([accepted.body.version, accepted.body.percentage], [2, "12.500000"]);
    const after = await h.request("finance", historyPath);
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.deepEqual(after.body.items.map((item: Record<string, unknown>) =>
      [item.version, item.status, item.effectiveFrom, item.effectiveTo]), [
      [2, "ACTIVE", now.toISOString(), null],
      [1, "ARCHIVED", start, now.toISOString()],
    ]);
  } finally {
    await h.close();
  }
});
