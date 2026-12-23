import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { matchMunicipalityByNameAndUf } from "../src/modules/registry/geographic-codes/geographic-code.match.js";
import {
  toGeographicCodeDto,
  toGeographicCodeListDto,
} from "../src/modules/registry/geographic-codes/geographic-code.dto.js";
import type { GeographicCodeRepository } from "../src/modules/registry/geographic-codes/geographic-code.repository.js";
import {
  GeographicCodeService,
  createMemoryGeographicCodeService,
  resetGeographicCodeRuntimeForTests,
} from "../src/modules/registry/geographic-codes/geographic-code.service.js";
import {
  GeographicCodeError,
  type CreateGeographicCodeInput,
  type GeographicCode,
  type GeographicCodeActorContext,
  type ListGeographicCodeInput,
  type ListGeographicCodeResult,
  type UpdateGeographicCodeInput,
} from "../src/modules/registry/geographic-codes/geographic-code.types.js";

function actor(tenantId = randomUUID()): GeographicCodeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["geographic:read", "geographic:manage"] };
}

function platformActor(tenantId = randomUUID()): GeographicCodeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["platform_admin"], permissions: ["geographic:read", "geographic:manage"] };
}

function service() {
  resetGeographicCodeRuntimeForTests();
  return createMemoryGeographicCodeService();
}

const IBGE = [
  { code: "3550308", name: "São Paulo", uf: "SP" },
  { code: "3304557", name: "Rio de Janeiro", uf: "RJ" },
];

test("casamento nome+UF exato devolve o código IBGE", () => {
  assert.deepEqual(matchMunicipalityByNameAndUf("São Paulo", "SP", IBGE), {
    status: "exact",
    municipality: { code: "3550308", name: "São Paulo", uf: "SP" },
  });
});

test("casamento nome+UF é exato: grafia divergente vira sugestão (nunca código)", () => {
  const result = matchMunicipalityByNameAndUf("Sao Paulo", "SP", IBGE);
  assert.equal(result.status, "suggestion");
  assert.equal(result.suggestion?.code, "3550308");
});

test("casamento sem candidato na mesma UF devolve sugestão nula", () => {
  const result = matchMunicipalityByNameAndUf("Curitiba", "SP", IBGE);
  assert.equal(result.status, "suggestion");
  assert.equal(result.suggestion, null);
});

test("cria código geográfico da organização (cidade atendida)", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.create(ctx, { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025" });
  assert.equal(item.tenantId, ctx.tenantId);
  assert.equal(item.isAttended, true);
  assert.equal(item.kind, "MUNICIPIO");
  assert.ok(item.createdAt instanceof Date);
});

test("tenant_id forjado no body é IGNORADO; vale o do ator", async () => {
  const svc = service();
  const ctx = actor();
  const forged = randomUUID();
  const item = await svc.create(ctx, { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025", tenant_id: forged, tenantId: forged });
  assert.equal(item.tenantId, ctx.tenantId);
});

test("kind inválido → 400; code inválido → 400; version vazia → 400", async () => {
  const svc = service();
  await assert.rejects(() => svc.create(actor(), { kind: "DISTRITO", code: "1", name: "X", version: "2025" }), (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 400 && e.reason === "invalid_kind");
  await assert.rejects(() => svc.create(actor(), { kind: "UF", code: "SP", name: "São Paulo", version: "2025" }), (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 400 && e.reason === "invalid_code");
  await assert.rejects(() => svc.create(actor(), { kind: "UF", code: "35", name: "São Paulo", version: "" }), (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 400 && e.reason === "required_field");
});

test("código IBGE respeita o tipo: município tem 7 dígitos e UF tem 2", async () => {
  const svc = service();
  await assert.rejects(
    () => svc.create(actor(), { kind: "MUNICIPIO", code: "35", name: "Inválido", uf: "SP", version: "2025" }),
    (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 400 && e.reason === "invalid_code",
  );
  await assert.rejects(
    () => svc.create(actor(), { kind: "UF", code: "3550308", name: "Inválido", uf: "SP", version: "2025" }),
    (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 400 && e.reason === "invalid_code",
  );
});

test("isolamento: get/update de outro tenant → 404", async () => {
  const svc = service();
  const owner = actor();
  const item = await svc.create(owner, { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025" });
  await assert.rejects(() => svc.get(actor(), item.id), (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 404);
  await assert.rejects(() => svc.update(actor(), item.id, { name: "X" }), (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 404);
});

test("list filtra por kind/uf/attendedOnly e devolve só o próprio tenant", async () => {
  const svc = service();
  const a = actor();
  const b = actor();
  await svc.create(a, { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025" });
  await svc.create(a, { kind: "MUNICIPIO", code: "3304557", name: "Rio de Janeiro", uf: "RJ", version: "2025" });
  await svc.create(b, { kind: "MUNICIPIO", code: "4106902", name: "Curitiba", uf: "PR", version: "2025" });

  const all = await svc.list(a, {});
  assert.equal(all.total, 2);

  const sp = await svc.list(a, { uf: "SP" });
  assert.equal(sp.total, 1);
  assert.equal(sp.items[0]!.name, "São Paulo");

  const attended = await svc.list(a, { attendedOnly: true });
  assert.equal(attended.total, 2);
});

test("update altera nome/uf/isAttended e conserva kind/code/version", async () => {
  const svc = service();
  const ctx = actor();
  const item = await svc.create(ctx, { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025" });
  const updated = await svc.update(ctx, item.id, { name: "São Paulo (Capital)", isAttended: false });
  assert.equal(updated.name, "São Paulo (Capital)");
  assert.equal(updated.isAttended, false);
  assert.equal(updated.kind, "MUNICIPIO");
  assert.equal(updated.code, "3550308");
  assert.equal(updated.version, "2025");
});
test("unicidade composta: duplicado no mesmo tenant → 409; mesmo código em outro tenant → sucesso", async () => {
  const svc = service();
  const a = actor();
  const b = actor();
  await svc.create(a, { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025" });
  await assert.rejects(
    () => svc.create(a, { kind: "MUNICIPIO", code: "3550308", name: "São Paulo (duplicado)", uf: "SP", version: "2025" }),
    (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 409 && e.code === "GEO_CONFLICT",
  );
  const other = await svc.create(b, { kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "2025" });
  assert.equal(other.tenantId, b.tenantId);
});
test("importCatalog persiste linhas globais (tenant_id NULL) e atendidas da organização", async () => {
  const svc = service();
  const ctx = platformActor();
  const result = await svc.importCatalog(ctx, {
    municipalities: [
      { code: "3550308", name: "São Paulo", uf: "SP" },
      { code: "3304557", name: "Rio de Janeiro", uf: "RJ" },
    ],
    ufs: [
      { code: "35", name: "São Paulo", uf: "SP" },
      { code: "33", name: "Rio de Janeiro", uf: "RJ" },
    ],
    attendedCities: [{ name: "São Paulo", uf: "SP", cidCod: "" }],
    attendedUfs: [],
    version: "2026",
  });
  assert.equal(result.globalCreated, 4);
  assert.equal(result.attendedCreated, 1);
  assert.equal(result.held.length, 0);
  const listed = await svc.list(ctx, {});
  assert.equal(listed.total, 5);
  assert.ok(listed.items.every((item) => item.tenantId === null || item.tenantId === ctx.tenantId));
  assert.ok(listed.items.some((item) => item.tenantId === null)); // a linha global ficou global, não virou linha do ator
});

test("importCatalog recusa papel de organização mesmo com geographic:manage", async () => {
  const svc = service();
  await assert.rejects(
    () =>
      svc.importCatalog(actor(), {
        municipalities: [{ code: "3550308", name: "São Paulo", uf: "SP" }],
        ufs: [{ code: "35", name: "São Paulo", uf: "SP" }],
        attendedCities: [],
        attendedUfs: [],
        version: "2026",
      }),
    (e: unknown) => e instanceof GeographicCodeError && e.statusCode === 403 && e.reason === "platform_role_required",
  );
});

test("importCatalog é atômico: falha intermediária não deixa prefixo gravado", async () => {
  const repository = new FailingSecondCreateRepository();
  const svc = new GeographicCodeService(repository);

  await assert.rejects(() =>
    svc.importCatalog(platformActor(), {
      municipalities: [
        { code: "3550308", name: "São Paulo", uf: "SP" },
        { code: "3304557", name: "Rio de Janeiro", uf: "RJ" },
      ],
      ufs: [],
      attendedCities: [],
      attendedUfs: [],
      version: "2026",
    }),
  );

  assert.equal(repository.persisted.length, 0);
});

test("DTO de código geográfico não expõe tenantId", () => {
  const code = geographicCodeFixture();
  assert.equal(Object.hasOwn(toGeographicCodeDto(code), "tenantId"), false);
});

test("DTO de lista geográfica não expõe tenantId", () => {
  const code = geographicCodeFixture();
  const dto = toGeographicCodeListDto({ items: [code], total: 1, limit: 20, offset: 0 });
  assert.equal(Object.hasOwn(dto.items[0]!, "tenantId"), false);
});

class FailingSecondCreateRepository implements GeographicCodeRepository {
  readonly persisted: CreateGeographicCodeInput[] = [];
  private attempts = 0;

  async create(input: CreateGeographicCodeInput): Promise<GeographicCode> {
    this.attempts += 1;
    if (this.attempts === 2) throw new Error("injected second write failure");
    this.persisted.push(input);
    return geographicCodeFixture(input);
  }

  async createBatch(inputs: readonly CreateGeographicCodeInput[]): Promise<readonly GeographicCode[]> {
    const staged = inputs.map((input, index) => {
      if (index === 1) throw new Error("injected second write failure");
      return geographicCodeFixture(input);
    });
    this.persisted.push(...inputs);
    return staged;
  }

  async list(input: ListGeographicCodeInput): Promise<ListGeographicCodeResult> {
    return { items: [], total: 0, limit: input.limit, offset: input.offset };
  }

  async findById(): Promise<GeographicCode | undefined> {
    return undefined;
  }

  async update(_input: UpdateGeographicCodeInput): Promise<GeographicCode | undefined> {
    return undefined;
  }
}

function geographicCodeFixture(input?: CreateGeographicCodeInput): GeographicCode {
  const now = new Date("2026-12-01T00:00:00.000Z");
  return {
    id: randomUUID(),
    tenantId: input?.tenantId ?? randomUUID(),
    kind: input?.kind ?? "MUNICIPIO",
    code: input?.code ?? "3550308",
    name: input?.name ?? "São Paulo",
    uf: input?.uf ?? "SP",
    version: input?.version ?? "2026",
    isAttended: input?.isAttended ?? true,
    createdAt: now,
    updatedAt: now,
  };
}
