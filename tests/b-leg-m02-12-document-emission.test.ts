import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

// B-LEG-M02-12a — fundação versionada e autorização (T-12A-01..06). Contrato em memória da nova rota de
// emissão/reimpressão de termos (`POST .../documents/:documentType/issue-and-print`): catálogo e grants
// exatos por papel, os dois gates HTTP (chave de tela + porta de domínio), payload server-derived (nunca do
// corpo) e reimpressão pelo id do documento lendo a versão congelada (nunca o estado vivo).

const SCREEN_KEY = "screen:patios:termos:imprimir";
const DEFAULT_PARTY_ID = "00000000-0000-4000-8000-0000000000f1";

const DOCUMENT_TYPE_LABELS: Record<string, string> = {
  RELEASE_RECEIPT: "Termo de liberação",
  AUCTION_COMMITMENT_TERM: "Termo de compromisso do arrematante",
  REPAIR_PRESENTATION_TERM: "Termo de reapresentação após reparo",
  JUDICIAL_RELEASE_TERM: "Termo de liberação judicial",
};

test("T-12A-01: catálogo inclui a chave de impressão de termos com grants e âncoras exatos", () => {
  const grantedRoles = [
    "super_admin",
    "platform_admin",
    "tenant_admin",
    "manager",
    "legacy_yard_operator",
    "legacy_release_operator",
    "legacy_yard_supervisor",
    "legacy_unit_manager",
    "legacy_unit_authority_manager",
  ] as const;

  assert.ok(PERMISSION_CATALOG.includes(SCREEN_KEY), "chave ausente do catálogo");

  for (const role of grantedRoles) {
    assert.ok(ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS].includes(SCREEN_KEY), role);
  }
  for (const role of ["finance", "legacy_finance", "inventory", "field_technician", "support", "operator", "auditor"] as const) {
    assert.ok(!ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS].includes(SCREEN_KEY), role);
  }

  const fixturePath = "tests/fixtures/census-contracts/rbac/changes/b-leg-m14-09z-m02-12-terms-print-rbac.json";
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    operations: { kind: string; role: string; permission: string; after?: string }[];
  };

  const expectedAfter: Record<string, string> = {
    super_admin: "parties:update_address",
    platform_admin: "parties:update_address",
    tenant_admin: "parties:update_address",
    manager: "screen:patios.presentations",
    legacy_yard_operator: "screen:patios.presentations",
    legacy_release_operator: "screen:patios.presentations",
    legacy_yard_supervisor: "presentation:manage",
    legacy_unit_manager: "presentation:void",
    legacy_unit_authority_manager: "presentation:void",
  };

  for (const role of grantedRoles) {
    const grants = fixture.operations.filter((operation) => operation.kind === "grant" && operation.role === role && operation.permission === SCREEN_KEY);
    assert.equal(grants.length, 1, role);
    assert.equal(grants[0]?.after, expectedAfter[role], role);
  }

  const fixtureGrantedRoles = new Set(
    fixture.operations.filter((operation) => operation.kind === "grant" && operation.permission === SCREEN_KEY).map((operation) => operation.role),
  );
  assert.deepEqual([...fixtureGrantedRoles].sort(), [...grantedRoles].sort());
});

test("T-12A-02: rota de emissão exige chave de tela e porta de domínio (cada falta dá 403)", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease }) => {
    const processId = randomUUID();
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);

    const url = `/api/v1/impound-processes/${processId}/documents/RELEASE_RECEIPT/issue-and-print`;

    const semChaveDeTela = await requestJson(baseUrl, url, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process"]),
      body: {},
    });
    assert.equal(semChaveDeTela.status, 403);
    assert.equal(semChaveDeTela.body.error.reason, "permission_required");

    const semPortaDeDominio = await requestJson(baseUrl, url, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", [SCREEN_KEY]),
      body: {},
    });
    assert.equal(semPortaDeDominio.status, 403);
    assert.equal(semPortaDeDominio.body.error.reason, "permission_required");
  });
});

test("T-12A-03: papel sem a chave de tela não emite mesmo com permissão de domínio", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, counts }) => {
    const processId = randomUUID();
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);

    const url = `/api/v1/impound-processes/${processId}/documents/RELEASE_RECEIPT/issue-and-print`;

    const resposta = await requestJson(baseUrl, url, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process", "impound:read"]),
      body: {},
    });
    assert.equal(resposta.status, 403);
    assert.equal(resposta.body.error.reason, "permission_required");
    assert.equal(counts.versions(), 0);
    assert.equal(counts.prints(), 0);
    assert.equal(counts.logs(), 0);
  });
});

test("T-12A-04: papel com a chave de tela mas sem domínio não emite", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, counts }) => {
    const processId = randomUUID();
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId);

    const url = `/api/v1/impound-processes/${processId}/documents/RELEASE_RECEIPT/issue-and-print`;

    const resposta = await requestJson(baseUrl, url, {
      method: "POST",
      headers: authHeaders(seed.tenantA, seed.adminA, "tenant_admin", [SCREEN_KEY]),
      body: {},
    });
    assert.equal(resposta.status, 403);
    assert.equal(resposta.body.error.reason, "permission_required");
    assert.equal(counts.versions(), 0);
    assert.equal(counts.prints(), 0);
    assert.equal(counts.logs(), 0);
  });
});

test("T-12A-05: emissão deriva payload no servidor e ignora conteúdo do cliente (4 tipos)", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, registerSale, registerPresentation, registerJudicial }) => {
    const processId = randomUUID();
    const releasePartyId = randomUUID();
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId, {
      recipientName: "MARIA SOUZA",
      releasedAt: new Date("2026-11-29T10:00:00.000Z"),
      settledTotal: "120.50",
      recipientPartyId: releasePartyId,
    });
    registerSale(seed.tenantA.id, processId, { winnerRef: "ARREMATANTE-001", soldAmount: "5000.00", roundNumber: 3, saleNoteReference: "NF-2026-0123" });
    registerPresentation(seed.tenantA.id, processId, {
      dueAt: new Date("2026-12-10T10:00:00.000Z"),
      presentedAt: new Date("2026-12-12T14:30:00.000Z"),
    });
    registerJudicial(seed.tenantA.id, processId, {
      yardName: "Pátio Central",
      courtCaseNumber: "0001111-22.2026.8.26.0000",
      courtName: "3ª Vara Cível",
      officerName: "Oficial de Justiça",
      orderReference: "Ofício 123/2026",
      exitAt: new Date("2026-12-01T09:00:00.000Z"),
      debtOpenAmount: "120.50",
    });

    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process", SCREEN_KEY]);
    // Corpo hostil: conteúdo/title/tenant_id do cliente devem ser IGNORADOS — a autoridade é o servidor.
    const hostileBody = { title: "TITULO INJETADO", payload: { recipientName: "INJETADO", tenant_id: "vazou" }, tenant_id: "vazou" };

    const cases = [
      { type: "RELEASE_RECEIPT", asserts(d: Record<string, any>, p: Record<string, any>) {
        assert.equal(d.payload.recipientName, "MARIA SOUZA");
        assert.equal(d.payload.settledTotal, "120.50");
        assert.equal(p.withPersonalData, true);
        assert.equal(p.partyId, releasePartyId);
      } },
      { type: "AUCTION_COMMITMENT_TERM", asserts(d: Record<string, any>, p: Record<string, any>) {
        assert.equal(d.payload.winnerRef, "ARREMATANTE-001");
        assert.equal(d.payload.soldAmount, "5000.00");
        assert.equal(p.withPersonalData, false);
        assert.equal(p.partyId, null);
      } },
      { type: "REPAIR_PRESENTATION_TERM", asserts(d: Record<string, any>, p: Record<string, any>) {
        assert.equal(d.payload.dueAt, "2026-12-10T10:00:00.000Z");
        assert.equal(p.withPersonalData, false);
        assert.equal(p.partyId, null);
      } },
      { type: "JUDICIAL_RELEASE_TERM", asserts(d: Record<string, any>, p: Record<string, any>) {
        assert.equal(d.payload.courtCaseNumber, "0001111-22.2026.8.26.0000");
        assert.equal(d.payload.exitAt, "2026-12-01T09:00:00.000Z");
        assert.equal(p.withPersonalData, false);
        assert.equal(p.partyId, null);
      } },
    ];

    for (const { type, asserts } of cases) {
      const url = `/api/v1/impound-processes/${processId}/documents/${type}/issue-and-print`;
      const resposta = await requestJson(baseUrl, url, { method: "POST", headers, body: hostileBody });
      assert.equal(resposta.status, 201, type);
      const document = resposta.body.data.document as Record<string, any>;
      const print = resposta.body.data.print as Record<string, any>;
      assert.equal(document.documentType, type);
      assert.equal(document.version, 1);
      assert.equal(document.title, DOCUMENT_TYPE_LABELS[type]);
      assert.notEqual(document.title, "TITULO INJETADO");
      assert.equal(document.payload.recipientName, undefined, "payload do cliente deve ser ignorado");
      assert.equal(print.documentType, type);
      assert.equal(print.documentTypeLabel, DOCUMENT_TYPE_LABELS[type]);
      asserts(document, print);
    }
  });
});

test("T-12A-06: reimpressão lê a versão congelada e não deriva do estado vivo", async () => {
  await withEmissionApi(async ({ baseUrl, seed, registerProcess, registerRelease, counts }) => {
    const processId = randomUUID();
    registerProcess(seed.tenantA.id, processId);
    registerRelease(seed.tenantA.id, processId, {
      recipientName: "MARIA SOUZA",
      releasedAt: new Date("2026-11-29T10:00:00.000Z"),
      settledTotal: "120.50",
      recipientPartyId: randomUUID(),
    });

    const url = `/api/v1/impound-processes/${processId}/documents/RELEASE_RECEIPT/issue-and-print`;
    const headers = authHeaders(seed.tenantA, seed.adminA, "tenant_admin", ["release:process", SCREEN_KEY]);

    const primeira = await requestJson(baseUrl, url, { method: "POST", headers, body: {} });
    assert.equal(primeira.status, 201);
    const documentId = primeira.body.data.document.documentId as string;
    assert.equal(primeira.body.data.document.version, 1);
    assert.equal(primeira.body.data.document.payload.recipientName, "MARIA SOUZA");
    assert.equal(counts.versions(), 1);
    assert.equal(counts.prints(), 1);

    // O estado vivo muda; a reimpressão NÃO pode recomputar — lê a versão congelada.
    registerRelease(seed.tenantA.id, processId, {
      recipientName: "OUTRA PESSOA",
      releasedAt: new Date("2026-12-01T09:00:00.000Z"),
      settledTotal: "999.99",
      recipientPartyId: DEFAULT_PARTY_ID,
    });

    const reimpressao = await requestJson(baseUrl, url, { method: "POST", headers, body: { documentId } });
    assert.equal(reimpressao.status, 201);
    assert.equal(reimpressao.body.data.document.documentId, documentId);
    assert.equal(reimpressao.body.data.document.version, 1);
    assert.equal(reimpressao.body.data.document.payload.recipientName, "MARIA SOUZA");
    assert.equal(reimpressao.body.data.document.payload.settledTotal, "120.50");
    assert.equal(counts.versions(), 1);
    assert.equal(counts.prints(), 2);
  });
});

// ── Harness em memória ─────────────────────────────────────────────────────────────────────────────────

type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly adminB: User;
};

type EmissionApiContext = {
  readonly baseUrl: string;
  readonly seed: SeedData;
  readonly registerProcess: (tenantId: string, processId: string) => void;
  readonly registerRelease: (tenantId: string, processId: string, subject?: ReleaseSubject) => void;
  readonly registerSale: (tenantId: string, processId: string, subject: SaleSubject) => void;
  readonly registerPresentation: (tenantId: string, processId: string, subject: PresentationSubject) => void;
  readonly registerJudicial: (tenantId: string, processId: string, subject: JudicialSubject) => void;
  readonly counts: { versions: () => number; prints: () => number; logs: () => number };
};

type ReleaseSubject = { recipientName: string; releasedAt: Date; settledTotal: string; recipientPartyId?: string };
type SaleSubject = { winnerRef: string; soldAmount: string; roundNumber: number; saleNoteReference?: string };
type PresentationSubject = { dueAt: Date; presentedAt?: Date };
type JudicialSubject = {
  yardName?: string;
  courtCaseNumber: string;
  courtName: string;
  officerName: string;
  orderReference: string;
  exitAt: Date;
  debtOpenAmount: string;
};

async function withEmissionApi(callback: (context: EmissionApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;

  const [
    { createApp },
    { getMemoryImpoundDocumentRepositoryForTests, resetImpoundDocumentRuntimeForTests },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/impound/impound.document.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  resetImpoundDocumentRuntimeForTests();
  const repository = getMemoryImpoundDocumentRepositoryForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const seed = seedCoreSaas(core);
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);

  try {
    await callback({
      baseUrl,
      seed,
      registerProcess: (tenantId, processId) => repository.registerProcessForTests(tenantId, processId),
      registerRelease: (tenantId, processId, subject) =>
        repository.registerCompletedReleaseForTests(tenantId, processId, subject ?? {
          recipientName: "MARIA SOUZA",
          releasedAt: new Date("2026-11-29T10:00:00.000Z"),
          settledTotal: "120.50",
          recipientPartyId: DEFAULT_PARTY_ID,
        }),
      registerSale: (tenantId, processId, subject) => repository.registerEffectiveSaleForTests(tenantId, processId, subject),
      registerPresentation: (tenantId, processId, subject) => repository.registerRepairPresentationForTests(tenantId, processId, subject),
      registerJudicial: (tenantId, processId, subject) => repository.registerJudicialReleaseForTests(tenantId, processId, subject),
      counts: {
        versions: () => repository.countDocumentVersionsForTests(),
        prints: () => repository.countPrintsForTests(),
        logs: () => repository.countDataAccessLogsForTests(),
      },
    });
  } finally {
    await closeServer(server);
    resetImpoundDocumentRuntimeForTests();
  }
}

function seedCoreSaas(service: {
  createTenant(input: { readonly name: string }): Tenant;
  createUser(input: { readonly tenantId: string; readonly name: string; readonly email: string; readonly roles: readonly string[] }): User;
}): SeedData {
  const tenantA = service.createTenant({ name: "Tenant Emission A" });
  const tenantB = service.createTenant({ name: "Tenant Emission B" });
  const adminA = service.createUser({ tenantId: tenantA.id, name: "Admin A", email: "emission-admin-a@example.com", roles: ["tenant_admin"] });
  const adminB = service.createUser({ tenantId: tenantB.id, name: "Admin B", email: "emission-admin-b@example.com", roles: ["tenant_admin"] });

  return { tenantA, tenantB, adminA, adminB };
}

function authHeaders(tenant: Tenant, user: User, role = "tenant_admin", permissions?: readonly string[]): Record<string, string> {
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": role,
    ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
  };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}