import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { LegacyPayoutCandidate, LegacyPayoutFilter, LegacyPayoutHistoryReader, LegacyPayoutPartRow, LegacyPayoutScopeRestriction } from "../src/modules/legacy-archive/legacy-payout-history.types.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

// B-LEG-M05-04a — a leitura do repasse antigo pela rota, com sessão JWT e o recorte de alcance de verdade. Só o arquivo é sintético.

const READ: Permission = "legacy_archive:read";
const YARD: Permission = "legacy_archive:read_yard";
const FINANCIAL: Permission = "legacy_archive:read_financial";
const WARNING = "Valor histórico; o sistema antigo usava percentual fixo.";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Scope = { scopeType: "ORGANIZATION" } | { scopeType: "YARD"; resourceId: string };
type Seed = { readonly candidate: LegacyPayoutCandidate; readonly parts: readonly LegacyPayoutPartRow["payload"][] };

/** Cobrança de R$ 100,00 como o sistema antigo gravou: valor, tarifa e impostos repetidos nas duas linhas. */
const stored = (role: string, balance: string | null, extra: Record<string, string | null> = {}) => ({
  cc_id: role === "Gestor" ? "902" : "901", cc_tipo_pessoa: role, cc_status_nome: "Quitado", cc_valor: "100.00", cc_saldo: balance, cc_plataforma: "1.99",
  cc_impostos: "14.52", cc_municipio: "5.00", cc_emissao: "2025-03-01 10:00:00", cc_vencto: "2025-03-05", cc_pagto: "2025-03-04 09:30:00", ...extra,
});
const PAIR = [stored("Pátio", "62.38"), stored("Gestor", "21.11")];

function seed(n: number, overrides: Partial<LegacyPayoutCandidate> = {}, parts: Seed["parts"] = PAIR): Seed {
  return { candidate: { groupKey: `legacy:t:${n}`, id: uuid(n), date: "2025-03-04", processId: null, branchId: null, yardId: null, ...overrides }, parts };
}

/** Espelha o keyset do repositório: data mais nova primeiro, sem data no fim, id desempata. */
function comesAfter(candidate: LegacyPayoutCandidate, cursor: { date: string | null; id: string }): boolean {
  if (candidate.date === cursor.date) return candidate.id > cursor.id;
  if (cursor.date === null) return false;
  return candidate.date === null || candidate.date < cursor.date;
}

async function setup(seeds: readonly Seed[], scopes: Scope[] = [{ scopeType: "ORGANIZATION" }]) {
  const [{ default: express }, { createLegacyArchiveRouter, LegacyPayoutHistoryService }, access, { attachAuthenticatedActor }, { signAccessToken }] = await Promise.all([
    import("express"), import("../src/modules/legacy-archive/index.js"), import("../src/modules/core-saas/services/user-access-scope.service.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"), import("../src/modules/auth/services/jwt.service.js"),
  ]);
  const tenantId = randomUUID(), userId = randomUUID();
  const store = access.getMemoryUserAccessScopeStoreForTests();
  if (scopes.length > 0) await store.replace({ tenantId, userId, actorUserId: userId, scopes: scopes as never });
  const reads: { tenantId: string; filter?: LegacyPayoutFilter; groupKeys?: readonly string[] }[] = [];
  const scopeAllows = (scope: LegacyPayoutScopeRestriction, candidate: LegacyPayoutCandidate) =>
    scope.organizationWide || !!candidate.yardId && scope.yardIds.has(candidate.yardId) || !!candidate.branchId && scope.branchIds.has(candidate.branchId);
  const allowed = (scope: LegacyPayoutScopeRestriction, filter: LegacyPayoutFilter) =>
    seeds.map(({ candidate }) => candidate).filter(({ processId }) => !filter.processId || processId === filter.processId).filter((candidate) => scopeAllows(scope, candidate));
  const reader: LegacyPayoutHistoryReader = {
    listCandidates: async (tenant, scope, filter, page) => {
      reads.push({ tenantId: tenant, filter });
      const list = allowed(scope, filter);
      const start = page.cursor ? list.findIndex((candidate) => comesAfter(candidate, page.cursor!)) : 0;
      const candidates = start < 0 ? [] : list.slice(start, start + page.limit);
      return { candidates, hasMore: start >= 0 && list.length > start + page.limit };
    },
    countCandidates: async (tenant, scope, filter) => { reads.push({ tenantId: tenant, filter }); return allowed(scope, filter).length; },
    findCandidate: async (tenant, id) => { reads.push({ tenantId: tenant }); return seeds.find(({ candidate }) => candidate.id === id)?.candidate ?? null; },
    listPartsForGroups: async (tenant, groupKeys) => {
      reads.push({ tenantId: tenant, groupKeys });
      return seeds.filter(({ candidate }) => groupKeys.includes(candidate.groupKey)).flatMap(({ candidate, parts }) =>
        parts.map((payload, index) => ({ recordId: `${candidate.id}-${index}`, groupKey: candidate.groupKey, payload })));
    },
  };
  const session: { role: Role; permissions: Permission[]; deniedPermissions: Permission[] } = {
    role: "finance",
    permissions: [READ, YARD, FINANCIAL, "screen:finance.payouts", "screen:patios.processDetail", "impound:read"],
    deniedPermissions: [],
  };
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createLegacyArchiveRouter(undefined, undefined, async () => new LegacyPayoutHistoryService(reader, store),
    async () => ({ source: "persistent_rbac", roles: [session.role], permissions: session.permissions, deniedPermissions: session.deniedPermissions })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/legacy-archive/payouts`;
  const call = async (path = "", init: RequestInit = {}) => {
    const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: "historico@example.invalid", roles: [session.role] });
    const response = await fetch(`${url}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
    const text = await response.text();
    return { status: response.status, text, body: (text.startsWith("{") ? JSON.parse(text) : {}) as Record<string, any> };
  };
  return { tenantId, reads, session, call, close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

async function withArchive(seeds: readonly Seed[], run: (h: Awaited<ReturnType<typeof setup>>) => Promise<void>, scopes?: Scope[]) {
  const h = await setup(seeds, scopes);
  try { await run(h); } finally { await h.close(); }
}

test("T-01/T-02: o par sai exatamente como foi gravado, e valor e impostos repetidos contam uma vez", async () => {
  await withArchive([seed(1, { processId: uuid(70) })], async (h) => {
    const { status, body } = await h.call(`/${uuid(1)}`);
    assert.equal(status, 200);
    const common = { status: "Quitado", amountCents: 10_000, feeCents: 199, taxCents: 1_452, municipalTaxCents: 500, issuedAt: "2025-03-01", dueAt: "2025-03-05", paidAt: "2025-03-04" };
    assert.deepEqual(body.data, {
      id: uuid(1), processId: uuid(70), legacyChargeLabel: "Cobrança 901 / 902", date: "2025-03-04", status: "Quitado", amountCents: 10_000, taxCents: 1_452,
      municipalTaxCents: 500, incomplete: false, warning: WARNING,
      parts: [{ role: "yard", balanceCents: 6_238, ...common }, { role: "manager", balanceCents: 2_111, ...common }],
    });
    const list = await h.call();
    assert.deepEqual(list.body, { data: [body.data], meta: { nextCursor: null, total: 1 } });
  });
});

test("T-03: a tarifa antiga aparece como foi gravada, sem recálculo, com o aviso do percentual fixo", async () => {
  await withArchive([seed(1, {}, [stored("Pátio", "10.00", { cc_plataforma: "7.77" }), stored("Gestor", "5.00", { cc_plataforma: "0.00" })])], async (h) => {
    const { data } = (await h.call(`/${uuid(1)}`)).body;
    assert.deepEqual(data.parts.map((part: { feeCents: number }) => part.feeCents), [777, 0]);
    assert.equal(data.warning, WARNING);
  });
});

test("T-04: linha faltando, papel desconhecido, valor ilegível ou divergente deixam o grupo incompleto ou vazio, nunca zero", async () => {
  const cases: [string, Seed["parts"], Record<string, unknown>][] = [
    ["só o pátio", [PAIR[0]!], { incomplete: true, taxCents: 1_452 }],
    ["três linhas", [...PAIR, stored("Gestor", "1.00")], { incomplete: true }],
    ["dois pátios", [PAIR[0]!, PAIR[0]!], { incomplete: true }],
    ["papel desconhecido", [PAIR[0]!, stored("Outro", "21.11")], { incomplete: true }],
    ["saldo ilegível", [PAIR[0]!, stored("Gestor", "abc")], { incomplete: true }],
    ["saldo ausente", [PAIR[0]!, stored("Gestor", null)], { incomplete: true }],
    ["impostos divergentes", [PAIR[0]!, stored("Gestor", "21.11", { cc_impostos: "9.00" })], { incomplete: false, taxCents: null, amountCents: 10_000 }],
    ["valor divergente", [PAIR[0]!, stored("Gestor", "21.11", { cc_valor: "90.00" })], { incomplete: false, amountCents: null, taxCents: 1_452 }],
    ["situação divergente", [PAIR[0]!, stored("Gestor", "21.11", { cc_status_nome: "Pendente" })], { status: null }],
    ["data vazia do sistema antigo", [stored("Pátio", "62.38", { cc_pagto: "0000-00-00 00:00:00" }), PAIR[1]!], { incomplete: false }],
  ];
  await withArchive(cases.map(([, parts], index) => seed(index + 1, {}, parts)), async (h) => {
    for (const [index, [label, , expected]] of cases.entries()) {
      const { data } = (await h.call(`/${uuid(index + 1)}`)).body;
      for (const [field, value] of Object.entries(expected)) assert.equal(data[field], value, `${label}: ${field}`);
      if (label.startsWith("saldo")) assert.equal(data.parts[1].balanceCents, null, label);
      if (label.startsWith("data vazia")) assert.equal(data.parts[0].paidAt, null, label);
    }
  });
});

test("T-05: a página conta cobranças, mantém o par junto e não repete nem pula, com data igual ou ausente", async () => {
  const seeds = [seed(1, { date: "2025-05-01" }), seed(2), seed(3), seed(4), seed(5, { date: null }), seed(6, { date: null })];
  await withArchive(seeds, async (h) => {
    const seen: string[] = [];
    let path = "?limit=2", pages = 0;
    for (;;) {
      const { status, body } = await h.call(path);
      assert.equal(status, 200);
      assert.equal(body.meta.total, 6);
      for (const group of body.data) { assert.equal(group.parts.length, 2); seen.push(group.id); }
      pages += 1;
      if (!body.meta.nextCursor) break;
      path = `?limit=2&cursor=${body.meta.nextCursor}`;
    }
    assert.deepEqual([pages, seen], [3, seeds.map(({ candidate }) => candidate.id)]);
    // Só a página pedida é lida com valores.
    assert.ok(h.reads.filter(({ groupKeys }) => groupKeys).every(({ groupKeys }) => groupKeys!.length === 2));
  });
});

test("T-06/T-09: filtro inválido, campo desconhecido e organização mandada pelo cliente são recusados antes de ler", async () => {
  await withArchive([seed(1)], async (h) => {
    const cursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const [query, reason] of [
      ["processId=1", "processId_invalid"], ["from=2025-02-30", "from_invalid"], ["to=ontem", "to_invalid"], ["from=2025-03-02&to=2025-03-01", "period_invalid"],
      ["status=", "status_invalid"], ["limit=0", "limit_invalid"], ["limit=201", "limit_invalid"], ["limit=1e2", "limit_invalid"], ["limit=1&limit=2", "limit_invalid"],
      ["cursor=x", "cursor_invalid"], [`cursor=${cursor([2, null, uuid(1)])}`, "cursor_invalid"], [`cursor=${cursor([1, "x", uuid(1)])}`, "cursor_invalid"],
      [`tenantId=${randomUUID()}`, "filter_unknown"], [`tenant_id=${randomUUID()}`, "filter_unknown"], ["record_class=test", "filter_unknown"],
    ]) {
      const { status, text } = await h.call(`?${query}`);
      assert.equal(status, 400, query);
      assert.ok(text.includes(reason!), `${query}: ${text}`);
    }
    assert.equal((await h.call("/nao-e-um-id")).status, 400);
    assert.equal((await h.call(`/${uuid(1)}?tenantId=${randomUUID()}`)).status, 400);
    assert.equal(h.reads.length, 0);
    // Cabeçalho de outra organização não troca a da sessão.
    await h.call("", { headers: { "x-tenant-id": randomUUID() } });
    assert.ok(h.reads.every(({ tenantId }) => tenantId === h.tenantId));
  });
});

test("T-07: as duas rotas exigem as três chaves ao mesmo tempo e recusam antes de ler", async () => {
  await withArchive([seed(1)], async (h) => {
    const partial: Permission[][] = [[], [READ], [YARD], [FINANCIAL], [READ, YARD], [READ, FINANCIAL], [YARD, FINANCIAL], ["payouts:read"]];
    for (const path of ["", `/${uuid(1)}`]) {
      for (const permissions of partial) {
        h.session.permissions = permissions;
        assert.equal((await h.call(path)).status, 403, `${path} ${permissions.join("+")}`);
      }
    }
    assert.equal(h.reads.length, 0);
    h.session.permissions = [READ, YARD, FINANCIAL, "screen:finance.payouts"];
    for (const path of ["", `/${uuid(1)}`]) assert.equal((await h.call(path)).status, 200);
  });
});

test("T-08: identidade da plataforma é recusada mesmo com as três chaves", async () => {
  await withArchive([seed(1)], async (h) => {
    for (const role of ["super_admin", "platform_admin"] as const) {
      h.session.role = role;
      for (const path of ["", `/${uuid(1)}`]) {
        const { status, body } = await h.call(path);
        assert.deepEqual([status, body.error?.reason], [403, "platform_identity_forbidden"], `${role} ${path}`);
      }
    }
    assert.equal(h.reads.length, 0);
  });
});

test("T-10: a resposta só leva os campos declarados; coluna nova do arquivo não vaza", async () => {
  const leak = { cc_idtransaction: "tx-secreta", cc_cpf: "12345678900", cc_token: "segredo", cc_link: "https://interno.invalid" };
  await withArchive([seed(1, { groupKey: "legacy:t:tx-secreta" }, [stored("Pátio", "62.38", leak), stored("Gestor", "21.11", leak)])], async (h) => {
    for (const path of ["", `/${uuid(1)}`]) {
      const { status, text } = await h.call(path);
      assert.equal(status, 200);
      for (const secret of [...Object.values(leak), "groupKey", "branchId", "yardId", "recordId", h.tenantId]) assert.ok(!text.includes(secret), `${path}: ${secret}`);
    }
  });
});

test("T-11: a rota é só leitura", async () => {
  await withArchive([seed(1)], async (h) => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) for (const path of ["", `/${uuid(1)}`]) assert.equal((await h.call(path, { method })).status, 404, `${method} ${path}`);
    assert.equal(h.reads.length, 0);
  });
});

test("T-12: o filtro de processo traz só as cobranças daquele veículo", async () => {
  await withArchive([seed(1, { processId: uuid(70) }), seed(2, { processId: uuid(71) }), seed(3)], async (h) => {
    const { body } = await h.call(`?processId=${uuid(71)}&from=2025-01-01&to=2025-12-31&status=Quitado`);
    assert.deepEqual([body.data.map((group: { id: string }) => group.id), body.meta.total], [[uuid(2)], 1]);
    assert.deepEqual(h.reads[0], { tenantId: h.tenantId, filter: { processId: uuid(71), from: "2025-01-01", to: "2025-12-31", status: "Quitado" } });
  });
});

test("T-16: quem é de um pátio só vê esse pátio na lista, no total e no detalhe; registro sem pátio provado fica fora", async () => {
  const mine = randomUUID(), other = randomUUID();
  const seeds = [seed(1, { yardId: mine }), seed(2, { yardId: other, processId: uuid(70) }), seed(3)];
  await withArchive(seeds, async (h) => {
    const list = await h.call();
    assert.deepEqual([list.body.data.map((group: { id: string }) => group.id), list.body.meta.total], [[uuid(1)], 1]);
    assert.deepEqual((await h.call(`?processId=${uuid(70)}`)).body, { data: [], meta: { nextCursor: null, total: 0 } });
    assert.equal((await h.call(`/${uuid(1)}`)).status, 200);
    const [hidden, missing] = [await h.call(`/${uuid(2)}`), await h.call(`/${uuid(99)}`)];
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden.body, missing.body, "o de outro pátio responde igual ao que não existe");
    assert.equal((await h.call(`/${uuid(3)}`)).status, 404);
    assert.ok(h.reads.every(({ groupKeys }) => !groupKeys || groupKeys.every((key) => key === "legacy:t:1")), "valor de outro pátio nem é lido");
  }, [{ scopeType: "YARD", resourceId: mine }]);
  await withArchive(seeds, async (h) => assert.equal((await h.call()).body.meta.total, 0), []);
});

test("T-14: as três consultas recortam a organização e as linhas de teste em toda leitura do arquivo", async () => {
  const { RlsPrismaLegacyPayoutHistoryRepository } = await import("../src/modules/legacy-archive/legacy-payout-history.repository.js");
  const statements: { sql: string; values: readonly unknown[] }[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $executeRawUnsafe: async () => 1,
    $queryRaw: async (query: { sql: string; values: readonly unknown[] }) => { statements.push(query); return []; },
  };
  const client = { ...tx, $transaction: async (run: (value: typeof tx) => Promise<unknown>) => run(tx) };
  const repository = new RlsPrismaLegacyPayoutHistoryRepository(client as never);
  const tenantId = randomUUID();
  const orgWide = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>() };
  const filter = { processId: uuid(1), from: "2025-01-01", to: "2025-12-31", status: "Quitado" };
  await repository.listCandidates(tenantId, orgWide, filter, { limit: 50 });
  await repository.countCandidates(tenantId, orgWide, filter);
  await repository.findCandidate(tenantId, uuid(1));
  await repository.listPartsForGroups(tenantId, ["legacy:t:1"]);
  const archive = statements.filter(({ sql }) => sql.includes('"historical_records"'));
  assert.equal(archive.length, 4);
  for (const { sql, values } of archive) {
    const reads = sql.match(/"historical_records" "(core|money)"/g)!;
    for (const alias of ["core", "money"]) {
      const total = reads.filter((read) => read.endsWith(`"${alias}"`)).length;
      const guarded = sql.match(new RegExp(`"${alias}"\\."tenant_id" = \\?::uuid AND "${alias}"\\."record_class" <> 'test'`, "g"))?.length ?? 0;
      assert.ok(total > 0);
      assert.equal(guarded, total, `${alias}: toda leitura com organização e sem teste`);
    }
    const tenantFilters = sql.match(/"tenant_id" = \?::uuid/g)!.length;
    assert.equal(values.filter((value) => value === tenantId).length, tenantFilters);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE)\b/);
  }
  assert.deepEqual([await repository.listPartsForGroups(tenantId, []), statements.length], [[], 4], "sem grupo não há consulta");
});

test("T-NOTA2: a listagem não baixa a organização inteira — LIMIT no SQL, contagem separada e recorte de pátio no predicado", async () => {
  const { RlsPrismaLegacyPayoutHistoryRepository } = await import("../src/modules/legacy-archive/legacy-payout-history.repository.js");
  const spy = () => {
    const statements: { sql: string }[] = [];
    const tx = { $executeRaw: async () => 1, $executeRawUnsafe: async () => 1, $queryRaw: async (query: { sql: string }) => { statements.push(query); return []; } };
    const client = { ...tx, $transaction: async (run: (value: typeof tx) => Promise<unknown>) => run(tx) };
    return { statements, client };
  };
  const tenantId = randomUUID();
  const yard = randomUUID();
  const scoped = { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set<string>([yard]) };
  const first = spy();
  const repository = new RlsPrismaLegacyPayoutHistoryRepository(first.client as never);
  await repository.listCandidates(tenantId, scoped, {}, { limit: 200 });
  await repository.countCandidates(tenantId, scoped, {});
  const [listSql, countSql] = first.statements.map(({ sql }) => sql);
  assert.ok(/LIMIT \?/.test(listSql!), "a página traz LIMIT para não transferir o acervo inteiro");
  assert.match(listSql!, /"yard_id" = ANY\(\?::text\[\]\)/, "o recorte de pátio vai no predicado da lista");
  assert.ok(/count\(\*\)/.test(countSql!), "o total é uma contagem no banco, não uma materialização");
  assert.doesNotMatch(countSql!, /LIMIT/, "a contagem não pagina");
  // Organização inteira não restringe por pátio/filial.
  const second = spy();
  await new RlsPrismaLegacyPayoutHistoryRepository(second.client as never).listCandidates(tenantId, { organizationWide: true, branchIds: new Set(), yardIds: new Set() }, {}, { limit: 10 });
  assert.doesNotMatch(second.statements[0]!.sql, /"yard_id" = ANY|AND FALSE|"branch_id" = ANY/, "alcance de organização inteira não filtra por pátio/filial");
});

test("T-G1: o recorte de pátio e de filial compara a coluna TEXT com lista TEXT normalizada, nunca uuid", async () => {
  const { RlsPrismaLegacyPayoutHistoryRepository } = await import("../src/modules/legacy-archive/legacy-payout-history.repository.js");
  const spy = () => {
    const statements: { sql: string }[] = [];
    const tx = { $executeRaw: async () => 1, $executeRawUnsafe: async () => 1, $queryRaw: async (query: { sql: string }) => { statements.push(query); return []; } };
    const client = { ...tx, $transaction: async (run: (value: typeof tx) => Promise<unknown>) => run(tx) };
    return { statements, client };
  };
  const tenantId = randomUUID();
  const cases = [
    ["pátio", { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set<string>([randomUUID()]) }],
    ["filial", { organizationWide: false, branchIds: new Set<string>([randomUUID()]), yardIds: new Set<string>() }],
  ] as const;
  for (const [label, scope] of cases) {
    const s = spy();
    await new RlsPrismaLegacyPayoutHistoryRepository(s.client as never).listCandidates(tenantId, scope, {}, { limit: 50 });
    const sql = s.statements[0]!.sql;
    assert.match(sql, /"(yard_id|branch_id)" = ANY\(\?::text\[\]\)/, `${label}: lista em texto`);
    assert.doesNotMatch(sql, /::uuid\[\]/, `${label}: nunca lista de uuid`);
  }
});

test("T-G2: cursor sem data continua a cauda por id; cursor com data mantém o keyset", async () => {
  const { RlsPrismaLegacyPayoutHistoryRepository } = await import("../src/modules/legacy-archive/legacy-payout-history.repository.js");
  const spy = () => {
    const statements: { sql: string }[] = [];
    const tx = { $executeRaw: async () => 1, $executeRawUnsafe: async () => 1, $queryRaw: async (query: { sql: string }) => { statements.push(query); return []; } };
    const client = { ...tx, $transaction: async (run: (value: typeof tx) => Promise<unknown>) => run(tx) };
    return { statements, client };
  };
  const tenantId = randomUUID();
  const id = randomUUID();
  const org = { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>() };

  const noDate = spy();
  await new RlsPrismaLegacyPayoutHistoryRepository(noDate.client as never).listCandidates(tenantId, org, {}, { limit: 2, cursor: { date: null, id } });
  const noDateSql = noDate.statements[0]!.sql;
  assert.match(noDateSql, /"date" IS NULL AND "id" COLLATE "C" > \?::text COLLATE "C"/, "cursor sem data: cauda por id");
  assert.doesNotMatch(noDateSql, /::text IS NOT NULL/, "cursor sem data: sem a guarda que virava AND FALSE");

  const dated = spy();
  await new RlsPrismaLegacyPayoutHistoryRepository(dated.client as never).listCandidates(tenantId, org, {}, { limit: 2, cursor: { date: "2025-03-04", id } });
  const datedSql = dated.statements[0]!.sql;
  assert.match(datedSql, /"date" IS NULL OR/, "cursor com data: cauda sem data segue acessível");
  assert.match(datedSql, /"date" = \?::text AND "id" COLLATE "C" > \?::text COLLATE "C"/, "cursor com data: empate de data desempata por id");
});

test("T-AC-REPASSE · negação de Repasse bloqueia lista geral e detalhe; o dossiê conserva o próprio portão", async () => {
  const processId = uuid(70);
  await withArchive([seed(1, { processId })], async (h) => {
    h.session.deniedPermissions = ["screen:finance.payouts"];
    for (const path of ["", `/${uuid(1)}`]) {
      const response = await h.call(path);
      assert.equal(response.status, 403, path);
      assert.equal(response.body.error.reason, "screen_permission_required");
    }
    assert.equal(h.reads.length, 0);
    assert.equal((await h.call(`?processId=${processId}`)).status, 200);

    h.session.deniedPermissions = ["screen:patios.processDetail"];
    assert.equal((await h.call()).status, 200);
    assert.equal((await h.call(`?processId=${processId}`)).status, 200);

    h.session.deniedPermissions.push("screen:finance.payouts");
    const response = await h.call(`?processId=${processId}`);
    assert.equal(response.status, 403);
    assert.equal(response.body.error.reason, "screen_permission_required");
  });
});

test("T-AC-G2 · Financeiro usa processId na lista de Repasse com as mesmas permissões e alcance", async () => {
  const processId = uuid(70);
  const yardId = uuid(80);
  await withArchive([
    seed(1, { processId, yardId }),
    seed(2, { processId: uuid(71), yardId }),
    seed(3, { processId, yardId: uuid(81) }),
  ], async (h) => {
    h.session.permissions = [READ, YARD, FINANCIAL, "screen:finance.payouts"];
    const list = await h.call();
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.map(({ id }: { id: string }) => id).sort(), [uuid(1), uuid(2)]);
    const filtered = await h.call(`?processId=${processId}`);
    assert.equal(filtered.status, 200, filtered.text);
    assert.deepEqual(filtered.body.data.map(({ id }: { id: string }) => id), [uuid(1)]);
    assert.equal(filtered.body.meta.total, 1);

    h.session.permissions = h.session.permissions.filter((permission) => permission !== FINANCIAL);
    for (const query of ["", `?processId=${processId}`]) {
      const denied = await h.call(query);
      assert.equal(denied.status, 403, query);
      assert.equal(denied.body.error.reason, "permission_required");
    }
  }, [{ scopeType: "YARD", resourceId: yardId }]);
});
