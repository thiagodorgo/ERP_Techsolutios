// B-NFSE-TELA · F1 (memória) — lista global paginada de documentos fiscais (GET /fiscal/documents).
// O produto exercitado é o serviço em memória com autorizador de escopo injetável: T-01 isola pátio e
// falha fechado no escopo vazio (mutação M-01 remove o filtro de escopo); T-02 exige paginação, filtros,
// Decimal canônico ("150.00", nunca Number) e STUCK derivado no servidor (threshold de 2 dias, mutação
// M-06 derruba o threshold); T-04 exige a allowlist do item listado e a validação da query (mutação M-04
// injeta campo proibido — nada de CPF/CNPJ, snapshot, segredo ou tenant_id).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const {
  AllowMemoryFiscalYardAuthorizer,
  createMemoryFiscalDocumentService,
  FiscalDocumentService,
  getMemoryFiscalDocumentRepositoryForTests,
  resetFiscalDocumentRuntimeForTests,
} = await import("../src/modules/fiscal/fiscal-document.service.js");
const { createMemoryFiscalService, resetFiscalRuntimeForTests } = await import("../src/modules/fiscal/fiscal.service.js");
const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../src/modules/parties/process-party.service.js");
const { toFiscalDocumentPageItemDto, toFiscalDocumentReadDto, toFiscalDocumentDto } = await import("../src/modules/fiscal/fiscal.dto.js");
const { resolveUserAccessScope } = await import("../src/modules/core-saas/access-scope/user-access-scope.js");
const { FiscalDocumentController } = await import("../src/modules/fiscal/fiscal-document.controller.js");

const DAY_MS = 24 * 60 * 60 * 1000;

function actor(tenantId: string) {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["fiscal_documents:read"],
  };
}

function seedDoc(tenantId: string, fields: {
  yardId: string; status: string; totalAmount: string;
  issuedAt?: Date | null; createdAt?: Date; number?: string | null;
  externalId?: string | null; failureCode?: string | null;
}) {
  return {
    id: randomUUID(),
    tenantId,
    processId: randomUUID(),
    chargeId: randomUUID(),
    yardId: fields.yardId,
    documentType: "NFSE",
    status: fields.status,
    number: fields.number ?? null,
    accessKey: "ACESSO-SEGREDO",
    totalAmount: fields.totalAmount,
    currency: "BRL",
    recipientRole: "OWNER",
    recipientSnapshot: { partyId: randomUUID(), displayName: "Tomador", documentType: "CPF", documentKey: "39053344705" },
    classificationId: randomUUID(),
    taxRuleId: randomUUID(),
    issuerSettingId: randomUUID(),
    serviceSnapshot: { serviceCode: "06.04", description: "Estadia" },
    actorId: randomUUID(),
    clientActionId: `ca-${randomUUID()}`,
    payloadDigest: "digest-segredo",
    dispatchState: "DONE",
    externalId: fields.externalId ?? null,
    issuedAt: fields.issuedAt ?? null,
    failureCode: fields.failureCode ?? null,
    createdAt: fields.createdAt ?? new Date(),
    updatedAt: new Date(),
  };
}

class ScopedFiscalYardAuthorizer {
  constructor(private readonly options: { organizationWide?: boolean; yardIds?: readonly string[] }) {}
  async assertAccess(): Promise<void> {
    throw new Error("assertAccess não é usado no caminho de lista");
  }
  async resolveAccessScope() {
    return resolveUserAccessScope([
      ...(this.options.organizationWide ? [{ type: "ORGANIZATION", resourceId: null }] : []),
      ...(this.options.yardIds ?? []).map((yardId) => ({ type: "YARD", resourceId: yardId })),
    ] as const);
  }
}

function serviceScoped(yardIds: readonly string[], organizationWide = false) {
  return new FiscalDocumentService(
    getMemoryFiscalDocumentRepositoryForTests(),
    createMemoryFiscalService(),
    getMemoryProcessPartyRoleRepositoryForTests(),
    new ScopedFiscalYardAuthorizer({ yardIds, organizationWide }) as never,
  );
}

test("T-01 memória: lista e resumo respeitam o escopo de pátio; escopo vazio falha fechado (M-01)", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  const yardA = randomUUID();
  const yardB = randomUUID();
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardA, status: "DRAFT", totalAmount: "10.00" }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardB, status: "CONFIRMED", totalAmount: "99.90" }) as never);
  const who = actor(tenantId);

  const result = await serviceScoped([yardA]).listFiscalDocuments(who, {});
  assert.equal(result.pagination.totalItems, 1, "só o pátio concedido fica visível");
  assert.equal(result.items[0]!.yardId, yardA);
  assert.equal(result.summary.total, 1, "o resumo conta o mesmo universo do item");
  assert.equal(result.summary.totalAmount, "10.00");
  assert.equal(result.summary.byStatus.CONFIRMED, 0, "pátio B fica fora até do resumo");

  const closed = await serviceScoped([]).listFiscalDocuments(who, {});
  assert.deepEqual(closed.items, [], "escopo vazio não vaza linha");
  assert.equal(closed.pagination.totalItems, 0);
  assert.equal(closed.summary.total, 0);
  assert.equal(closed.summary.totalAmount, "0.00");

  const organizationWide = await serviceScoped([], true).listFiscalDocuments(who, {});
  assert.equal(organizationWide.pagination.totalItems, 2, "ORGANIZATION enxerga todos os pátios");
});

test("T-02 memória: paginação, filtros, Decimal canônico e summary sob o universo; STUCK derivado no servidor (M-02/M-06)", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const now = Date.now();
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardA, status: "PROCESSING", totalAmount: "150.00", issuedAt: new Date(now - 3 * DAY_MS), createdAt: new Date(now - 1000) }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardA, status: "PROCESSING", totalAmount: "50.00", issuedAt: new Date(now - 1 * DAY_MS), createdAt: new Date(now - 2000) }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardA, status: "DRAFT", totalAmount: "10.00", createdAt: new Date(now - 3000) }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardB, status: "REJECTED", totalAmount: "20.00", issuedAt: new Date(now - 5 * DAY_MS), createdAt: new Date(now - 4000) }) as never);
  const service = createMemoryFiscalDocumentService();
  const who = actor(tenantId);

  const page1 = await service.listFiscalDocuments(who, { pageSize: "2" });
  assert.equal(page1.pagination.page, 1);
  assert.equal(page1.pagination.pageSize, 2);
  assert.equal(page1.pagination.totalItems, 4, "totalItems conta o universo filtrado por escopo/status/pátio");
  assert.equal(page1.pagination.totalPages, 2);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.items[0]!.totalAmount, "50.00", "ordem issuedAt desc, id desc");
  assert.equal(page1.items[1]!.totalAmount, "150.00");

  const page2 = await service.listFiscalDocuments(who, { page: "2", pageSize: "2" });
  assert.deepEqual(page2.items.map((item) => item.totalAmount), ["20.00", "10.00"]);

  assert.equal(page1.summary.total, 4, "summary conta o universo do escopo, não a página");
  assert.equal(page1.summary.totalAmount, "230.00", "soma canônica com 2 casas, nunca Number");
  assert.equal(page1.summary.stuck, 1, "só PROCESSING emitida há >= 2 dias");
  assert.deepEqual(page1.summary.byStatus, {
    DRAFT: 0, PROCESSING: 3, UNKNOWN: 0, CONFIRMED: 0, REJECTED: 1, CANCELLING: 0, CANCELLED: 0,
  });

  const processing = await service.listFiscalDocuments(who, { status: "PROCESSING" });
  assert.equal(processing.pagination.totalItems, 3);
  assert.ok(processing.items.every((item) => item.status === "PROCESSING"));
  const recent = processing.items.find((item) => item.totalAmount === "50.00")!;
  const old = processing.items.find((item) => item.totalAmount === "150.00")!;
  assert.equal(recent.isStuck, false, "emitida há 1 dia NÃO está presa (threshold no servidor, não no relógio do navegador)");
  assert.equal(old.isStuck, true, "emitida há 3 dias está presa");
  assert.equal(typeof processing.items[0]!.totalAmount, "string", "totalAmount é string decimal, nunca Number");

  const yardBOnly = await service.listFiscalDocuments(who, { yardId: yardB });
  assert.equal(yardBOnly.pagination.totalItems, 1);
  assert.equal(yardBOnly.items[0]!.totalAmount, "20.00");

  const dto = toFiscalDocumentPageItemDto(processing.items[0]!);
  assert.deepEqual(Object.keys(dto).sort(), [
    "chargeId", "currency", "documentType", "id", "isStuck", "issuedAt", "number", "processId",
    "recipientRole", "status", "totalAmount", "yardId", "plate", "partyName",
  ].sort());
});

test("T-04 memória: item listado usa allowlist e query inválida é recusada (M-04)", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  repo.seedDocumentForTests(seedDoc(tenantId, {
    yardId: randomUUID(), status: "PROCESSING", totalAmount: "150.00", issuedAt: new Date(),
  }) as never);
  const service = createMemoryFiscalDocumentService();
  const who = actor(tenantId);

  const result = await service.listFiscalDocuments(who, {});
  const dto = toFiscalDocumentPageItemDto(result.items[0]!);
  const allowed = ["id", "processId", "chargeId", "yardId", "documentType", "status", "isStuck", "totalAmount", "currency", "recipientRole", "number", "issuedAt", "plate", "partyName"];
  assert.deepEqual(Object.keys(dto).sort(), [...allowed].sort(), "allowlist estrita do item");
  const serialized = JSON.stringify(dto);
  for (const forbidden of ["tenantId", "recipientSnapshot", "serviceSnapshot", "accessKey", "externalId", "clientActionId", "payloadDigest", "classificationId", "taxRuleId", "issuerSettingId", "actorId", "dispatchState"]) {
    assert.equal(serialized.includes(forbidden), false, `campo proibido vaza no DTO: ${forbidden}`);
  }

  for (const query of [{ status: "BOGUS" }, { yardId: "não-é-uuid" }, { page: "0" }, { pageSize: "101" }, { pageSize: "0" }]) {
    await assert.rejects(service.listFiscalDocuments(who, query), (error: { reason?: string }) => error.reason === "list_query_invalid");
  }
});

test("T-05 memória: DTO do read model devolve totalAmount como string decimal exata (M-02-DTO)", () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const doc = seedDoc(tenantId, {
    yardId: randomUUID(), status: "PROCESSING", totalAmount: "150.00", issuedAt: new Date(),
  }) as never;

  const readDto = toFiscalDocumentReadDto(doc);
  assert.equal(typeof readDto.totalAmount, "string", "totalAmount no read DTO é string decimal, nunca Number");
  assert.equal(readDto.totalAmount, "150.00", "o read DTO preserva as duas casas decimais exatas");

  const statusDto = toFiscalDocumentDto(doc);
  assert.equal(typeof statusDto.totalAmount, "string", "totalAmount no DTO de status é string decimal, nunca Number");
  assert.equal(statusDto.totalAmount, "150.00", "o DTO de status preserva as duas casas decimais exatas");
});
test("T-01/T-02 M07-07: total em centavos cobre o conjunto filtrado inteiro", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (let i = 0; i < 25; i++) repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", totalAmount: "0.11" }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "REJECTED", totalAmount: "99.00" }) as never);
  repo.seedDocumentForTests(seedDoc(randomUUID(), { yardId, status: "CONFIRMED", totalAmount: "50.00" }) as never);
  const page = await serviceScoped([yardId]).listFiscalDocuments(actor(tenantId), { status: "CONFIRMED", pageSize: "12", page: "2" });
  assert.equal(page.items.length, 12);
  assert.equal(page.pagination.totalItems, 25);
  assert.equal(page.totalAmountCents, 275);
  const controller = new FiscalDocumentController(async () => serviceScoped([yardId]));
  const response = await controller.list({ tenantContext: actor(tenantId), query: { status: "CONFIRMED", pageSize: "12", page: "2" } } as never);
  assert.equal(response.data.total_amount_cents, 275, "a resposta HTTP publica o total do conjunto, não da página");
})

test("T-02 M07-07: periodo incompleto deve ser recusado", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  await assert.rejects(createMemoryFiscalDocumentService().listFiscalDocuments(actor(randomUUID()), { issued_from: "2026-01-01T00:00:00.000Z" }));
})

test("T-02 M07-07: período completo filtra limites e rejeita data inexistente", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (const [date, amount] of [["2026-02-01T00:00:00.000Z", "1.00"], ["2026-02-28T23:59:59.000Z", "2.00"], ["2026-03-01T00:00:00.000Z", "4.00"]]) {
    repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", totalAmount: amount!, issuedAt: new Date(date!) }) as never);
  }
  const service = serviceScoped([yardId]);
  const who = actor(tenantId);
  const result = await service.listFiscalDocuments(who, { issued_from: "2026-02-01T00:00:00.000Z", issued_to: "2026-02-28T23:59:59.000Z" });
  assert.equal(result.pagination.totalItems, 2);
  assert.equal(result.totalAmountCents, 300);
  await assert.rejects(service.listFiscalDocuments(who, { issued_from: "2026-02-30T00:00:00.000Z", issued_to: "2026-03-05T00:00:00.000Z" }));
});

test("T-04f M07-07: rascunho e estado desconhecido contam como processamento", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (const status of ["DRAFT", "UNKNOWN", "PROCESSING", "CONFIRMED"]) {
    repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status, totalAmount: "1.00" }) as never);
  }
  const service = serviceScoped([yardId]);
  const all = await service.listFiscalDocuments(actor(tenantId), {});
  assert.equal(all.pagination.totalItems, 4);
  assert.equal(all.summary.byStatus.PROCESSING, 3);
  const processing = await service.listFiscalDocuments(actor(tenantId), { status: "PROCESSING" });
  assert.equal(processing.pagination.totalItems, 3);
  assert.ok(processing.items.every((item) => item.status === "PROCESSING"));
});

test("T-03 M07-07: relatório compartilha filtros e não trunca", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (let i = 0; i < 13; i++) repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", totalAmount: "1.00" }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "REJECTED", totalAmount: "99.00" }) as never);
  const service = serviceScoped([yardId]);
  const report = await service.reportFiscalDocuments(actor(tenantId), { status: "CONFIRMED" });
  assert.equal(report.items.length, 13);
  assert.equal(report.totalAmountCents, 1300);
});

test("T-03 M07-07: relatório recusa conjunto acima do limite", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (let i = 0; i < 101; i++) repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", totalAmount: "1.00" }) as never);
  await assert.rejects(serviceScoped([yardId]).reportFiscalDocuments(actor(tenantId), {}), (error: { reason?: string }) => error.reason === "report_limit_exceeded");
});

test("T-03 M07-07: relatório rejeita busca inválida", async () => {
  const service = createMemoryFiscalDocumentService();
  await assert.rejects(service.reportFiscalDocuments(actor(randomUUID()), { q: ["invalida", "duplicada"] }));
});


test("T-02 M07-07: busca por número literal e ordenação por emissão iguais no relatório", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (const [number, date, amount] of [["NF-abc-1", "2026-02-01T00:00:00Z", "1.00"], ["nf-ABC-2", "2026-02-03T00:00:00Z", "2.00"], ["NF-xyz-3", "2026-02-02T00:00:00Z", "4.00"]]) {
    repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", number, totalAmount: amount!, issuedAt: new Date(date!) }) as never);
  }
  const service = serviceScoped([yardId]);
  const who = actor(tenantId);
  const query = { q: "AbC", sort: "issued_at:asc", status: "CONFIRMED" };
  const list = await service.listFiscalDocuments(who, query);
  const report = await service.reportFiscalDocuments(who, query);
  assert.deepEqual(list.items.map((item) => item.number), ["NF-abc-1", "nf-ABC-2"]);
  assert.deepEqual(report.items.map((item) => item.id), list.items.map((item) => item.id));
  assert.equal(list.totalAmountCents, 300);
  assert.equal(report.totalAmountCents, 300);
  assert.equal((await service.listFiscalDocuments(who, { q: "%" })).pagination.totalItems, 0);
  await assert.rejects(service.listFiscalDocuments(who, { sort: "issued_at:sideways" }), (e: {reason?: string}) => e.reason === "list_query_invalid");
});

test("T-01 M07-07: padrão emite 12 por página em ordem de emissão decrescente", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (let i = 1; i <= 13; i++) {
    repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", number: String(i), totalAmount: "1.00", issuedAt: new Date(Date.UTC(2026, 0, i)), createdAt: new Date(Date.UTC(2026, 0, 14 - i)) }) as never);
  }
  const service = serviceScoped([yardId]);
  const first = await service.listFiscalDocuments(actor(tenantId), {});
  const second = await service.listFiscalDocuments(actor(tenantId), { page: "2" });
  assert.equal(first.pagination.pageSize, 12);
  assert.equal(first.items.length, 12);
  assert.deepEqual(first.items.map((item) => item.number), Array.from({ length: 12 }, (_, i) => String(13 - i)));
  assert.deepEqual(second.items.map((item) => item.number), ["1"]);
  assert.equal(first.totalAmountCents, 1300);
});

test("T-02 M07-07: yard_id e page_size aplicam restrições, filtros inválidos falham fechados", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (let i = 0; i < 3; i++) repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardA, status: "CONFIRMED", totalAmount: "1.00" }) as never);
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId: yardB, status: "CONFIRMED", totalAmount: "100.00" }) as never);
  const service = serviceScoped([], true);
  const who = actor(tenantId);
  const query = { yard_id: yardA, page_size: "2" };
  const page = await service.listFiscalDocuments(who, query);
  const report = await service.reportFiscalDocuments(who, query);
  assert.equal(page.items.length, 2);
  assert.equal(page.pagination.totalItems, 3);
  assert.equal(page.totalAmountCents, 300);
  assert.equal(report.items.length, 3);
  assert.equal(report.totalAmountCents, 300);
  for (const bad of [{ yard_id: yardA, yardId: yardB }, { page_size: "2", pageSize: "3" }, { branch_id: "invalido" }, { jurisdiction_profile_id: "invalido" }]) {
    await assert.rejects(service.listFiscalDocuments(who, bad), (e: {reason?: string}) => e.reason === "list_query_invalid");
    await assert.rejects(service.reportFiscalDocuments(who, bad), (e: {reason?: string}) => e.reason === "list_query_invalid");
  }
});

test("T-02 M07-07: busca por tomador exige leitura pessoal na lista e no relatório", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  repo.seedDocumentForTests(seedDoc(tenantId, { yardId, status: "CONFIRMED", number: "NF-77", totalAmount: "7.00" }) as never);
  const service = serviceScoped([yardId]);
  const ordinary = actor(tenantId);
  const personal = { ...ordinary, permissions: [...ordinary.permissions, "parties:read_personal"] };
  const query = { q: "tomador" };
  for (const result of [await service.listFiscalDocuments(ordinary, query), await service.reportFiscalDocuments(ordinary, query)]) {
    assert.equal(result.pagination.totalItems, 0);
    assert.equal(result.totalAmountCents, 0);
  }
  for (const result of [await service.listFiscalDocuments(personal, query), await service.reportFiscalDocuments(personal, query)]) {
    assert.equal(result.pagination.totalItems, 1);
    assert.equal(result.totalAmountCents, 700);
    assert.equal(JSON.stringify(result.items.map((item) => toFiscalDocumentPageItemDto(item))).includes("Tomador"), false, "o retrato pessoal não entra no DTO de lista");
  }
});

test("T-02 M07-07: ordenação de número, valor e situação é igual no relatório", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (const [number, status, totalAmount] of [["B", "CONFIRMED", "20.00"], ["A", "UNKNOWN", "1.00"], ["C", "REJECTED", "3.00"]]) {
    repo.seedDocumentForTests(seedDoc(tenantId, { yardId, number, status: status!, totalAmount: totalAmount! }) as never);
  }
  const service = serviceScoped([yardId]);
  const who = actor(tenantId);
  for (const [sort, expected] of [
    ["number:asc", ["A", "B", "C"]], ["number:desc", ["C", "B", "A"]],
    ["amount_cents:asc", ["A", "C", "B"]], ["amount_cents:desc", ["B", "C", "A"]],
    ["status:asc", ["B", "A", "C"]], ["status:desc", ["C", "A", "B"]],
  ] as const) {
    const list = await service.listFiscalDocuments(who, { sort });
    const report = await service.reportFiscalDocuments(who, { sort });
    assert.deepEqual(list.items.map((item) => item.number), expected, sort);
    assert.deepEqual(report.items.map((item) => item.number), expected, sort);
    assert.equal(list.totalAmountCents, 2400);
    assert.equal(report.totalAmountCents, 2400);
  }
});

test("T-02 M07-07: filtros de filial e perfil estreitam lista e relatório sob o pátio", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const { getMemoryImpoundRepositoryForTests } = await import("../src/modules/impound/impound.service.js");
  const tenantId = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const branchA = randomUUID();
  const branchB = randomUUID();
  const profileA = randomUUID();
  const profileB = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  for (const [yardId, branchId, profileId, totalAmount] of [[yardA, branchA, profileA, "1.00"], [yardA, branchB, profileA, "2.00"], [yardA, branchA, profileB, "4.00"], [yardB, branchA, profileA, "8.00"]]) {
    const doc = seedDoc(tenantId, { yardId: yardId!, status: "CONFIRMED", totalAmount: totalAmount! });
    getMemoryImpoundRepositoryForTests().seedProcessForTests({ id: doc.processId, tenantId, yardId, branchId, profileId } as never);
    repo.seedDocumentForTests(doc as never);
  }
  const service = serviceScoped([yardA]);
  const who = actor(tenantId);
  const query = { branch_id: branchA, jurisdiction_profile_id: profileA, tenant_id: randomUUID() };
  for (const result of [await service.listFiscalDocuments(who, query), await service.reportFiscalDocuments(who, query)]) {
    assert.equal(result.pagination.totalItems, 1);
    assert.equal(result.totalAmountCents, 100);
    assert.equal(result.items[0]!.yardId, yardA);
  }
  const none = await service.listFiscalDocuments(who, { branch_id: branchB, jurisdiction_profile_id: profileB });
  assert.equal(none.pagination.totalItems, 0);
  assert.equal(none.totalAmountCents, 0);
});

test("T-01 M07-07: empate por ID e emissão nula são estáveis entre páginas e relatório", async () => {
  resetFiscalRuntimeForTests();
  resetFiscalDocumentRuntimeForTests();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const repo = getMemoryFiscalDocumentRepositoryForTests();
  const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003", "00000000-0000-4000-8000-000000000004"];
  const dates = ["2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", null];
  for (let i = 0; i < ids.length; i++) {
    const doc = seedDoc(tenantId, { yardId, status: "CONFIRMED", totalAmount: "1.00", issuedAt: dates[i] ? new Date(dates[i]!) : null });
    repo.seedDocumentForTests({ ...doc, id: ids[i] } as never);
  }
  const service = serviceScoped([yardId]);
  const who = actor(tenantId);
  for (const [sort, expected] of [
    ["issued_at:asc", [ids[1], ids[0], ids[2], ids[3]]],
    ["issued_at:desc", [ids[2], ids[1], ids[0], ids[3]]],
  ] as const) {
    const pages = await Promise.all([1, 2].map((page) => service.listFiscalDocuments(who, { sort, page: String(page), page_size: "2" })));
    const report = await service.reportFiscalDocuments(who, { sort });
    assert.deepEqual(pages.flatMap((page) => page.items.map((item) => item.id)), expected);
    assert.deepEqual(report.items.map((item) => item.id), expected);
    assert.ok(pages.every((page) => page.pagination.totalItems === 4 && page.totalAmountCents === 400));
  }
});
