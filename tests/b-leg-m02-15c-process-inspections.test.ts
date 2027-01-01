// B-LEG-M02-15c — memória (job backend): GET /api/v1/legacy-archive/processes/:processId/inspections.
// T-M02-HIST-GET (duas épocas, direção, itens S/N/A, km e chaves exatas da allowlist), T-M02-HIST-EMPTY
// (processo alcançável sem vínculo histórico → lista vazia), portões (read + read_yard + impound:read,
// parte de T-15c-P1), 404 uniforme do acervo e 503 dos leitores indisponíveis. A prova do SQL de vínculo e
// do recorte de pátio/organização roda no -db (b-leg-m02-15c-process-inspections-db.test.ts).

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type {
  PersistedUserAccessScope,
  UserAccessScopeReader,
  EffectiveUserAccessScope,
} from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { toLegacyM02InspectionDto } from "../src/modules/legacy-archive/legacy-archive.dto.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import type {
  LegacyM02ProcessInspectionRow,
  LegacyM02ProcessReadRepository,
} from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import type { YardProcessLocation } from "../src/modules/impound/impound.checklist-link.repository.js";
import { FakeLegacyArchiveRepository, memoryApprovalService } from "./legacy-archive-test-support.js";

const TENANT = "10000000-0000-4000-8000-000000000001";
const YARD_A1 = "11000000-0000-4000-8000-0000000000a1";
const YARD_A2 = "11000000-0000-4000-8000-0000000000a2";
const PROFILE_A = "12000000-0000-4000-8000-0000000000a1";
const PROCESS_OK = "50000000-0000-4000-8000-000000000001";
const PROCESS_OTHER_YARD = "50000000-0000-4000-8000-000000000002";
const PROCESS_EMPTY = "50000000-0000-4000-8000-000000000003";
const PROCESS_UNKNOWN = "50000000-0000-4000-8000-0000000000ff";
const MAP_1 = "60000000-0000-4000-8000-000000000001";
const RUN_1 = "70000000-0000-4000-8000-000000000001";
const MAP_2 = "60000000-0000-4000-8000-000000000002";
const RUN_2 = "70000000-0000-4000-8000-000000000002";

const INSPECTIONS_OK: readonly LegacyM02ProcessInspectionRow[] = [
  {
    id: MAP_1,
    run_id: RUN_1,
    epoch: "y2022",
    vehicle_kind: "CAR",
    direction: "E",
    role: "custody_yard",
    completed_at: new Date("2022-03-15T17:30:00.000Z"),
    business_date: new Date("2022-03-15T03:00:00.000Z"),
    items: [
      { component_id: "c-1", label: "Pneu dianteiro esquerdo", order_index: 0, value: "S" },
      { component_id: "c-2", label: "Pneu dianteiro direito", order_index: 1, value: "N" },
      { component_id: "c-3", label: "Estepe", order_index: 2, value: "A" },
      { component_id: "c-4", label: "Quilometragem", order_index: 3, value: "12345" },
    ],
  },
  {
    id: MAP_2,
    run_id: RUN_2,
    // P-M02-15A-EPOCA-2026: o mapa guarda `undetermined`; a leitura deriva `y2026` da data válida.
    epoch: "undetermined",
    vehicle_kind: "CAR",
    direction: "S",
    role: "custody_exit",
    completed_at: new Date("2026-03-10T17:30:00.000Z"),
    business_date: new Date("2026-03-10T03:00:00.000Z"),
    items: [{ component_id: "c-5", label: "Freios", order_index: 0, value: "S" }],
  },
];

class FakeM02ProcessReader implements LegacyM02ProcessReadRepository {
  calls: string[] = [];
  ownerTenantId: string | undefined;
  locations: Record<string, YardProcessLocation> = {
    [PROCESS_OK]: { yardId: YARD_A1, profileId: PROFILE_A },
    [PROCESS_OTHER_YARD]: { yardId: YARD_A2, profileId: PROFILE_A },
    [PROCESS_EMPTY]: { yardId: YARD_A1, profileId: PROFILE_A },
  };
  inspections: Record<string, readonly LegacyM02ProcessInspectionRow[]> = {
    [PROCESS_OK]: INSPECTIONS_OK,
  };

  async findProcessLocation(tenantId: string, processId: string): Promise<YardProcessLocation | null> {
    this.calls.push(`location:${tenantId}:${processId}`);
    return this.ownerTenantId && tenantId !== this.ownerTenantId ? null : this.locations[processId] ?? null;
  }

  async listInspectionsForProcess(tenantId: string, processId: string): Promise<readonly LegacyM02ProcessInspectionRow[]> {
    this.calls.push(`inspections:${tenantId}:${processId}`);
    return this.inspections[processId] ?? [];
  }
}

class FakeScopeReader implements UserAccessScopeReader {
  constructor(private readonly rows: Record<string, readonly PersistedUserAccessScope[]>, private readonly admins: readonly string[] = []) {}
  async readEffectiveReachForTenant(userId: string): Promise<EffectiveUserAccessScope> {
    const { scopeFromPersistedRows } = await import("../src/modules/core-saas/access-scope/user-access-scope.js");
    return scopeFromPersistedRows(this.admins.includes(userId) ? [{ scope_type: "ORGANIZATION" }] : this.rows[userId] ?? []);
  }
  async listByUserForTenant(userId: string): Promise<readonly PersistedUserAccessScope[]> {
    return this.rows[userId] ?? [];
  }
}

type Harness = {
  readonly baseUrl: string;
  readonly reader: FakeM02ProcessReader;
  readonly userOrg: string;
  readonly userYardA1: string;
  readonly userNoScope: string;
  readonly otherAdminHeaders: Record<string, string>;
  readonly headers: Record<string, string>;
  readonly headersFor: (userId: string) => Record<string, string>;
  readonly close: () => Promise<void>;
};

async function harness(options: { readonly withM02Reader?: boolean; readonly withScopeReader?: boolean } = {}): Promise<Harness> {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const userOrg = core.createUser({ tenantId: tenant.id, name: "Ator organização", email: "org@example.invalid", roles: ["tenant_admin"] });
  const userYard = core.createUser({ tenantId: tenant.id, name: "Ator pátio A1", email: "yard@example.invalid", roles: ["manager"] });
  const noScope = core.createUser({ tenantId: tenant.id, name: "Operador sem alcance", email: "no-scope@example.invalid", roles: ["manager"] });
  const otherTenant = core.createTenant({ name: "Outra organização sintética", modules: [] });
  const otherAdmin = core.createUser({ tenantId: otherTenant.id, name: "Outro administrador", email: "other@example.invalid", roles: ["tenant_admin"] });
  const reader = new FakeM02ProcessReader();
  reader.ownerTenantId = tenant.id;
  const scopeReader = new FakeScopeReader({
    [userYard.id]: [{ scope_type: "YARD", yard_id: YARD_A1 }],
  }, [userOrg.id, otherAdmin.id]);
  const service = new LegacyArchiveService(
    new FakeLegacyArchiveRepository(),
    async () => memoryApprovalService(),
    undefined,
    undefined,
    options.withScopeReader === false ? undefined : scopeReader,
    options.withM02Reader === false ? undefined : reader,
  );
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyArchiveService: async () => service });
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headersFor = (userId: string) => ({ "x-tenant-id": tenant.id, "x-user-id": userId });
  return {
    baseUrl,
    reader,
    userOrg: userOrg.id,
    userYardA1: userYard.id,
    userNoScope: noScope.id,
    otherAdminHeaders: { "x-tenant-id": otherTenant.id, "x-user-id": otherAdmin.id, "x-role": "tenant_admin" },
    headers: { ...headersFor(userOrg.id), "x-role": "tenant_admin" },
    headersFor,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

const endpointFor = (baseUrl: string, processId: string) =>
  `${baseUrl}/api/v1/legacy-archive/processes/${processId}/inspections`;

type InspectionsBody = {
  data?: {
    inspections?: Array<Record<string, unknown> & { items?: Array<Record<string, unknown>> }>;
  };
  error?: { code?: string; reason?: string };
};

test("B-LEG-M02-15c civil date preserves the inspection epoch year", () => {
  const source = INSPECTIONS_OK[1]!;
  const cases = [
    { date: new Date("2026-01-01T00:00:00.000Z"), epoch: "undetermined", expected: "y2026" },
    { date: new Date("2027-01-01T00:00:00.000Z"), epoch: "undetermined", expected: "y2027" },
    { date: new Date("2026-12-31T00:00:00.000Z"), epoch: "undetermined", expected: "y2026" },
    { date: new Date("2025-12-31T00:00:00.000Z"), epoch: "undetermined", expected: "undetermined" },
    { date: null, epoch: "undetermined", expected: "undetermined" },
    { date: new Date("2026-01-01T00:00:00.000Z"), epoch: "y2022", expected: "y2022" },
  ];
  for (const { date, epoch, expected } of cases) {
    const dto = toLegacyM02InspectionDto({ ...source, business_date: date, epoch });
    assert.equal(dto.epoch, expected, `${epoch} / ${date?.toISOString() ?? "null"}`);
    assert.equal(dto.completed_at, source.completed_at?.toISOString());
  }
});

test("B-LEG-M02-15c T-M02-HIST-GET: route answers two epochs with direction, S/N/A items, km and the exact allowlist keys", async () => {
  const context = await harness();
  try {
    const response = await fetch(endpointFor(context.baseUrl, PROCESS_OK), { headers: context.headers });
    assert.equal(response.status, 200, "organização lê as vistorias do próprio processo");
    const body = await response.json() as InspectionsBody;
    assert.deepEqual(Object.keys(body.data ?? {}), ["inspections"], "data traz exclusivamente `inspections`");
    const inspections = body.data?.inspections ?? [];
    assert.equal(inspections.length, 2, "duas épocas ligadas ao processo");
    for (const inspection of inspections) {
      assert.deepEqual(
        Object.keys(inspection),
        ["id", "run_id", "epoch", "vehicle_kind", "direction", "role", "completed_at", "items"],
        "chaves exatas da allowlist :1429",
      );
      for (const item of inspection.items ?? []) {
        assert.deepEqual(Object.keys(item), ["label", "value"], "item traz só rótulo e valor");
      }
    }
    assert.deepEqual(inspections[0], {
      id: MAP_1,
      run_id: RUN_1,
      epoch: "y2022",
      vehicle_kind: "CAR",
      direction: "E",
      role: "custody_yard",
      completed_at: "2022-03-15T17:30:00.000Z",
      items: [
        { label: "Pneu dianteiro esquerdo", value: "S" },
        { label: "Pneu dianteiro direito", value: "N" },
        { label: "Estepe", value: "A" },
        { label: "Quilometragem", value: "12345" },
      ],
    }, "primeira época com direção, itens S/N/A e km");
    assert.equal(inspections[1]?.epoch, "y2026", "época de 2026 derivada da data válida (P-M02-15A-EPOCA-2026)");
    assert.equal(inspections[1]?.direction, "S", "direção de saída");
    const raw = JSON.stringify(body);
    for (const forbidden of ["manifest_ref", "source_key", "storage", "sha", "tenant", "payload", "order_index", "component_id", "business_date"]) {
      assert.equal(raw.includes(forbidden), false, `chave proibida ausente: ${forbidden}`);
    }
  } finally {
    await context.close();
  }
});

test("B-LEG-M02-15c T-M02-HIST-GET (acessos): gates read+read_yard+impound:read refuse without reading, part of T-15c-P1", async () => {
  const context = await harness();
  try {
    const endpoint = endpointFor(context.baseUrl, PROCESS_OK);

    // D-DONO-0101: Financeiro passou a ler; a interseção da fixture retira só a leitura do processo.
    const finance = await fetch(endpoint, { headers: { ...context.headersFor(context.userOrg), "x-role": "finance", "x-permissions": "legacy_archive:read,legacy_archive:read_yard" } });
    assert.equal(finance.status, 403, "Financeiro com impound:read retirado na fixture");

    // Sem `legacy_archive:read_yard` → 403, mesmo com as outras duas.
    const noYard = await fetch(endpoint, {
      headers: { ...context.headersFor(context.userOrg), "x-role": "operator", "x-permissions": "legacy_archive:read,impound:read" },
    });
    assert.equal(noYard.status, 403, "operador sem read_yard");

    // Sem `legacy_archive:read` → 403, mesmo com pátio e processo.
    const noRead = await fetch(endpoint, {
      headers: { ...context.headersFor(context.userOrg), "x-role": "operator", "x-permissions": "legacy_archive:read_yard,impound:read" },
    });
    assert.equal(noRead.status, 403, "operador sem read");

    // Sem `impound:read` via interseção → 403.
    const noImpound = await fetch(endpoint, {
      headers: { ...context.headersFor(context.userOrg), "x-role": "operator", "x-permissions": "legacy_archive:read,legacy_archive:read_yard" },
    });
    assert.equal(noImpound.status, 403, "operador sem impound:read");

    // Papéis sem chave de acervo não passam do primeiro portão.
    for (const role of ["support", "inventory", "field_technician"]) {
      const denied = await fetch(endpoint, { headers: { ...context.headersFor(context.userOrg), "x-role": role } });
      assert.equal(denied.status, 403, `papel ${role}`);
    }

    // Identidade de plataforma: o serviço recusa antes de qualquer leitura, mesmo com o catálogo inteiro.
    for (const role of ["platform_admin", "super_admin"]) {
      const denied = await fetch(endpoint, { headers: { ...context.headersFor(context.userOrg), "x-role": role } });
      assert.equal(denied.status, 403, `identidade ${role}`);
      const body = await denied.json() as InspectionsBody;
      assert.equal(body.error?.reason, "platform_identity_forbidden", `${role} → platform_identity_forbidden`);
    }

    // Nenhuma recusa consultou o leitor do processo.
    assert.deepEqual(context.reader.calls, [], "recusas não leem localização nem mapa");
  } finally {
    await context.close();
  }
});

test("B-LEG-M02-15c T-M02-HIST-EMPTY: reachable process without historical link answers an empty list", async () => {
  const context = await harness();
  try {
    const response = await fetch(endpointFor(context.baseUrl, PROCESS_EMPTY), { headers: context.headers });
    assert.equal(response.status, 200, "processo conhecido sem vistoria histórica");
    const body = await response.json() as InspectionsBody;
    assert.deepEqual(body.data, { inspections: [] }, "lista vazia, não 404");
  } finally {
    await context.close();
  }
});

test("B-LEG-M02-15c: unknown, malformed and out-of-yard process answer the identical archive 404", async () => {
  const context = await harness();
  try {
    const read = async (processId: string, userId: string) => {
      const response = await fetch(endpointFor(context.baseUrl, processId), {
        headers: { ...context.headersFor(userId), "x-role": "tenant_admin" },
      });
      return { status: response.status, body: await response.json() as InspectionsBody };
    };

    const unknown = await read(PROCESS_UNKNOWN, context.userOrg);
    assert.equal(unknown.status, 404, "processo inexistente");
    assert.equal(unknown.body.error?.code, "LEGACY_ARCHIVE_NOT_FOUND", "código do acervo");
    assert.equal(unknown.body.error?.reason, "not_found", "razão do acervo");

    // Pátio alheio com ator de escopo YARD A1: o MESMO corpo do inexistente.
    const otherYard = await read(PROCESS_OTHER_YARD, context.userYardA1);
    assert.equal(otherYard.status, 404, "processo de outro pátio");
    assert.deepEqual(otherYard.body, unknown.body, "404 idêntico ao de inexistente");

    // Id malformado: 404 idêntico, sem consultar o leitor.
    const malformed = await read("nao-e-uuid", context.userOrg);
    assert.equal(malformed.status, 404, "id malformado");
    assert.deepEqual(malformed.body, unknown.body, "404 idêntico para id malformado");
    assert.equal(
      context.reader.calls.some((call) => call.includes("nao-e-uuid")),
      false,
      "id malformado não chega ao banco",
    );

    // O mesmo processo, para o ator de organização inteira, responde 200: o 404 acima é de recorte, não de existência.
    const orgSeesOtherYard = await fetch(endpointFor(context.baseUrl, PROCESS_OTHER_YARD), { headers: context.headers });
    assert.equal(orgSeesOtherYard.status, 200, "organização inteira alcança qualquer pátio próprio");
  } finally {
    await context.close();
  }
});

test("B-LEG-M02-15c: unavailable readers fail closed with the archive 503 codes", async () => {
  const withoutM02 = await harness({ withM02Reader: false });
  try {
    const response = await fetch(endpointFor(withoutM02.baseUrl, PROCESS_OK), { headers: withoutM02.headers });
    assert.equal(response.status, 503, "sem leitor M02 → 503");
    const body = await response.json() as InspectionsBody;
    assert.equal(body.error?.reason, "m02_reader_unavailable", "razão m02_reader_unavailable");
  } finally {
    await withoutM02.close();
  }

  const withoutScope = await harness({ withScopeReader: false });
  try {
    const response = await fetch(endpointFor(withoutScope.baseUrl, PROCESS_OK), { headers: withoutScope.headers });
    assert.equal(response.status, 503, "sem leitor de escopo → 503, nunca vaza para organização inteira");
    const body = await response.json() as InspectionsBody;
    assert.equal(body.error?.reason, "scope_reader_unavailable", "razão scope_reader_unavailable");
  } finally {
    await withoutScope.close();
  }
});


test("G1: administrador sem grant alcança processo próprio, operador sem grant e administrador de outra organização não", async () => {
  const context = await harness();
  try {
    const endpoint = endpointFor(context.baseUrl, PROCESS_OK);
    const admin = await fetch(endpoint, { headers: context.headers });
    assert.equal(admin.status, 200, "administrador sem alcance persistido lê o processo próprio");
    const operator = await fetch(endpoint, { headers: { ...context.headersFor(context.userNoScope), "x-role": "manager" } });
    assert.equal(operator.status, 404, "operador sem alcance não lê o processo");
    const other = await fetch(endpoint, { headers: context.otherAdminHeaders });
    assert.equal(other.status, 404, "administrador de outra organização não lê o processo");
  } finally {
    await context.close();
  }
});
