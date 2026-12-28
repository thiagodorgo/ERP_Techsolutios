import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

// -----------------------------------------------------------------------------------------------
// B-CONFIGURACOES-USUARIO (F6, servidor) — as preferências que faltavam no servidor, SEM banco (o app é o roteador
// real com token assinado; o repositório é um dublê em memória que segue o contrato do repositório Prisma; a prova
// com Postgres está em b-config-usuario-servidorprefs-db.test.ts).
//
//   T-F6-PATIO-1..6   defaultYard: só pátio que a pessoa enxerga; ignorado na leitura se perder o acesso
//                     · CA-F6-TRABALHO · M-F6-PATIO
//   T-F6-COLUNAS-1..6 listColumns: nomes de lista e de coluna em lista fechada, tamanho máximo, leitura sanitizada
//                     · CA-F6-TRABALHO · M-F6-COLUNAS
//   T-F6-AVISOS-1..12 mutedNotifications: só os sete assuntos do plano :74; nunca-silenciáveis dão 422; o sino, a
//                     contagem e a central respeitam no servidor (crítico nunca sai; nada se perde)
//                     · CA-F6-AVISOS · M-F6-AVISOS
// -----------------------------------------------------------------------------------------------

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET = "dev-only-change-me";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

type Person = {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  status: string;
  account: Record<string, unknown>;
  organizationWide: boolean;
  visibleYardIds: string[];
};

async function montar() {
  const [
    { default: express },
    { attachAuthenticatedActor, signAccessToken },
    { createAccountRouter },
    serviceModule,
    preferencesModule,
    notifRepoModule,
    notifServiceModule,
    notifControllerModule,
  ] = await Promise.all([
    import("express"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/account/account.routes.js"),
    import("../src/modules/account/account.service.js"),
    import("../src/modules/account/account-preferences.js"),
    import("../src/modules/notifications/notification.repository.js"),
    import("../src/modules/notifications/notification.service.js"),
    import("../src/modules/notifications/notification.controller.js"),
  ]);
  const { AccountService } = serviceModule;
  const { accountPreferencesFrom } = preferencesModule;

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  // Pátios por organização (o dublê imita yard.findMany com where tenant_id).
  const yardsByTenant = new Map<string, { id: string; name: string }[]>([
    [tenantA, []],
    [tenantB, []],
  ]);
  const addYard = (tenantId: string, name: string) => {
    const yard = { id: randomUUID(), name };
    yardsByTenant.get(tenantId)!.push(yard);
    return yard;
  };
  const yardA1 = addYard(tenantA, "Pátio A1");
  const yardA2 = addYard(tenantA, "Pátio A2");
  const yardB1 = addYard(tenantB, "Pátio B1");

  const people = new Map<string, Person>();
  const add = (
    name: string,
    tenantId: string,
    extra: Partial<Person> = {},
  ): Person => {
    const person: Person = {
      id: randomUUID(),
      tenantId,
      name,
      email: `${randomUUID()}@example.invalid`,
      status: "active",
      account: {},
      organizationWide: false,
      visibleYardIds: [],
      ...extra,
    };
    people.set(person.id, person);
    return person;
  };
  // Vê só o yardA1 (alcance gravado restrito).
  const ana = add("Ana Souza", tenantA, { visibleYardIds: [yardA1.id] });
  // Administrador sem alcance gravado: organização inteira.
  const bruno = add("Bruno Lima", tenantA, { organizationWide: true });
  // Outra organização: só o yardB1.
  const eva = add("Eva Outra", tenantB, { visibleYardIds: [yardB1.id] });

  const store = {
    async loadAccount(scope: { tenantId: string; userId: string }) {
      const person = people.get(scope.userId);
      if (!person || person.tenantId !== scope.tenantId) return null;
      return {
        user: { name: person.name, email: person.email },
        preferences: accountPreferencesFrom(person.account),
        organizationWide: person.organizationWide,
        yards: person.organizationWide ? [] : yardsByTenant.get(scope.tenantId)!.filter((yard) => person.visibleYardIds.includes(yard.id)),
        hasPhoto: false,
      };
    },
    async loadPreferences(scope: { tenantId: string; userId: string }) {
      const person = people.get(scope.userId);
      return person && person.tenantId === scope.tenantId ? accountPreferencesFrom(person.account) : null;
    },
    async applyPatch(
      scope: { tenantId: string; userId: string },
      patch: { set: Record<string, unknown>; remove: readonly string[] },
      guard: (nickname: string, others: readonly string[]) => void,
    ) {
      const person = people.get(scope.userId);
      if (!person || person.tenantId !== scope.tenantId) return null;
      if (typeof patch.set.nickname === "string") {
        const names = [...people.values()]
          .filter((other) => other.tenantId === scope.tenantId && other.status === "active" && other.id !== person.id)
          .flatMap((other) => (typeof other.account.nickname === "string" ? [other.name, other.account.nickname] : [other.name]));
        guard(patch.set.nickname, names);
      }
      const next: Record<string, unknown> = { ...person.account, ...patch.set };
      for (const key of patch.remove) delete next[key];
      person.account = next;
      return accountPreferencesFrom(person.account);
    },
    // Contrato do PrismaAccountStore.filterVisibleYards: devolve só os ids que EXISTEM na organização e que a
    // pessoa enxerga (organizationWide ⇒ todos os existentes).
    async filterVisibleYards(scope: { tenantId: string; userId: string }, yardIds: readonly string[]) {
      const person = people.get(scope.userId);
      if (!person || person.tenantId !== scope.tenantId) return [];
      const existing = yardsByTenant.get(scope.tenantId)!.map((yard) => yard.id);
      return yardIds.filter((id) => existing.includes(id) && (person.organizationWide || person.visibleYardIds.includes(id)));
    },
  };
  const service = new AccountService(store);

  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createAccountRouter(async () => service));
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

  const tokenOf = (person: Person) =>
    signAccessToken({ user_id: person.id, tenant_id: person.tenantId, email: person.email, roles: ["operator"] });
  const call = async (person: Person, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { authorization: `Bearer ${await tokenOf(person)}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, text, json: text ? (JSON.parse(text) as Record<string, any>) : {} };
  };

  // Lado notificações: repositório em memória + resolver de assuntos silenciados que lê a MESMA conta gravada
  // pelas rotas de preferência, normalizada pelo código de produção (accountPreferencesFrom) — espelho do resolver
  // Prisma (getAccountService().getPreferences).
  const notifications = new notifRepoModule.InMemoryNotificationRepository();
  const notifService = new notifServiceModule.NotificationService(notifications, undefined, undefined, undefined, async (actor: { tenantId: string; userId: string }) => {
    const person = people.get(actor.userId);
    if (!person || person.tenantId !== actor.tenantId) return [];
    return accountPreferencesFrom(person.account).mutedNotifications ?? [];
  });
  const notifController = new notifControllerModule.NotificationController(async () => notifService);
  const notifRequest = (person: Person, query: Record<string, unknown> = {}) =>
    ({ query, tenantContext: { tenantId: person.tenantId, userId: person.id, roles: [], permissions: [] } }) as never;

  return { server, call, ana, bruno, eva, people, yardA1, yardA2, yardB1, tenantA, tenantB, notifications, notifService, notifController, notifRequest, store };
}

type Ctx = Awaited<ReturnType<typeof montar>>;

// ============================================================================ ITEM 1 — defaultYard

test("B-CONFIG F6 T-F6-PATIO-1: PATCH defaultYard grava o pátio que a pessoa enxerga e o GET devolve", async () => {
  const ctx = await montar();
  try {
    const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { defaultYard: ctx.yardA1.id });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.data.defaultYard, ctx.yardA1.id);
    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.equal(read.json.data.defaultYard, ctx.yardA1.id);
    // /me/account não expõe preferências além do apelido; o contrato do defaultYard é o /me/preferences.
    const account = await ctx.call(ctx.ana, "GET", "/me/account");
    assert.equal(account.status, 200);
    assert.equal(account.json.data.defaultYard, undefined);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-PATIO-G01: falha na leitura do alcance deixa a preferência antiga gravada", async (t) => {
  const ctx = await montar();
  try {
    const base = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { defaultYard: ctx.yardA1.id, pageSize: 50 });
    assert.equal(base.status, 200);
    t.mock.method(ctx.store, "filterVisibleYards", async () => {
      throw new Error("leitura do alcance indisponível");
    }, { times: 1 });

    const failed = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { pageSize: 100 });
    assert.equal(failed.status, 400);

    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.equal(read.status, 200);
    assert.equal(read.json.data.pageSize, 50);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-PATIO-2: pátio que a pessoa NÃO enxerga dá 422 e o gravado não muda", async () => {
  const ctx = await montar();
  try {
    const base = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { defaultYard: ctx.yardA1.id });
    assert.equal(base.status, 200);
    const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { defaultYard: ctx.yardA2.id });
    assert.equal(patched.status, 422);
    assert.equal(patched.json.error?.reason ?? patched.json.reason, "invalid_preference");
    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.equal(read.json.data.defaultYard, ctx.yardA1.id, "a recusa não sobrescreve o pátio válido gravado");
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-PATIO-3: pátio de OUTRA organização dá 422 para pessoa restrita e para organizationWide", async () => {
  const ctx = await montar();
  try {
    const restrita = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { defaultYard: ctx.yardB1.id });
    assert.equal(restrita.status, 422);
    const ampla = await ctx.call(ctx.bruno, "PATCH", "/me/preferences", { defaultYard: ctx.yardB1.id });
    assert.equal(ampla.status, 422);
    const evaNoA = await ctx.call(ctx.eva, "PATCH", "/me/preferences", { defaultYard: ctx.yardA1.id });
    assert.equal(evaNoA.status, 422);
    // Eva grava o próprio pátio (controle positivo da outra organização).
    const evaOk = await ctx.call(ctx.eva, "PATCH", "/me/preferences", { defaultYard: ctx.yardB1.id });
    assert.equal(evaOk.status, 200);
    assert.equal(evaOk.json.data.defaultYard, ctx.yardB1.id);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-PATIO-4: organizationWide aceita qualquer pátio EXISTENTE da organização; inexistente dá 422", async () => {
  const ctx = await montar();
  try {
    const ok = await ctx.call(ctx.bruno, "PATCH", "/me/preferences", { defaultYard: ctx.yardA2.id });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.data.defaultYard, ctx.yardA2.id);
    const fantasma = await ctx.call(ctx.bruno, "PATCH", "/me/preferences", { defaultYard: randomUUID() });
    assert.equal(fantasma.status, 422);
    assert.equal((await ctx.call(ctx.bruno, "GET", "/me/preferences")).json.data.defaultYard, ctx.yardA2.id);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-PATIO-5: perdeu o acesso ⇒ GET ignora o defaultYard gravado (preferências e conta)", async () => {
  const ctx = await montar();
  try {
    await ctx.call(ctx.ana, "PATCH", "/me/preferences", { defaultYard: ctx.yardA1.id });
    assert.equal((await ctx.call(ctx.ana, "GET", "/me/preferences")).json.data.defaultYard, ctx.yardA1.id);
    // Revoga o alcance: Ana passa a enxergar só outro pátio.
    ctx.ana.visibleYardIds = [ctx.yardA2.id];
    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.equal(read.status, 200);
    assert.equal(read.json.data.defaultYard, undefined, "preferências ignoram o pátio perdido");
    const account = await ctx.call(ctx.ana, "GET", "/me/account");
    assert.equal(account.status, 200);
    assert.deepEqual(account.json.data.access.yards.map((yard: { id: string }) => yard.id), [ctx.yardA2.id], "o acesso mostrado já é o novo");
    // O dado gravado não foi apagado nem aparece: e um PATCH novo já valida contra o alcance atual.
    const repatch = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { defaultYard: ctx.yardA1.id });
    assert.equal(repatch.status, 422);
    const volta = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { defaultYard: ctx.yardA2.id });
    assert.equal(volta.status, 200);
    assert.equal(volta.json.data.defaultYard, ctx.yardA2.id);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-PATIO-6: defaultYard fora do formato UUID dá 422; null volta ao padrão", async () => {
  const ctx = await montar();
  try {
    for (const bad of ["não-uuid", "../etc", `${ctx.yardA1.id}x`, 123, {}, ""]) {
      const patched = await ctx.call(ctx.bruno, "PATCH", "/me/preferences", { defaultYard: bad });
      assert.equal(patched.status, 422, `defaultYard ${JSON.stringify(bad)} deve dar 422`);
    }
    await ctx.call(ctx.bruno, "PATCH", "/me/preferences", { defaultYard: ctx.yardA1.id });
    const reset = await ctx.call(ctx.bruno, "PATCH", "/me/preferences", { defaultYard: null });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.data.defaultYard, undefined);
  } finally {
    ctx.server.close();
  }
});

// ========================================================================== ITEM 2 — listColumns

test("B-CONFIG F6 T-F6-COLUNAS-1: listColumns grava colunas válidas por lista e o GET devolve", async () => {
  const ctx = await montar();
  try {
    const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", {
      listColumns: { "patios-processos": ["seal", "chassis", "yard"], "acervo-legado": ["lotacao"] },
    });
    assert.equal(patched.status, 200);
    assert.deepEqual(patched.json.data.listColumns, { "patios-processos": ["seal", "chassis", "yard"], "acervo-legado": ["lotacao"] });
    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.deepEqual(read.json.data.listColumns, { "patios-processos": ["seal", "chassis", "yard"], "acervo-legado": ["lotacao"] });
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-COLUNAS-2: nome de lista fora da lista fechada dá 422 e o gravado não muda", async () => {
  const ctx = await montar();
  try {
    const base = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { listColumns: { "patios-processos": ["seal"] } });
    assert.equal(base.status, 200);
    const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { listColumns: { "lista-fantasma": ["x"] } });
    assert.equal(patched.status, 422);
    assert.equal(patched.json.error?.reason ?? patched.json.reason, "invalid_preference");
    assert.deepEqual((await ctx.call(ctx.ana, "GET", "/me/preferences")).json.data.listColumns, { "patios-processos": ["seal"] }, "a recusa não apaga o gravado");
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-COLUNAS-3: coluna fora da lista da tela (inclusive válida em OUTRA lista) dá 422", async () => {
  const ctx = await montar();
  try {
    const fantasma = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { listColumns: { "patios-processos": ["seal", "coluna-fantasma"] } });
    assert.equal(fantasma.status, 422);
    const deOutraLista = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { listColumns: { "patios-processos": ["courtCase"] } });
    assert.equal(deOutraLista.status, 422, "courtCase existe só em patios-saidas-judicial");
    assert.equal((await ctx.call(ctx.ana, "GET", "/me/preferences")).json.data.listColumns, undefined);
    // Na lista certa, courtCase vale.
    const certa = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { listColumns: { "patios-saidas-judicial": ["courtCase", "term"] } });
    assert.equal(certa.status, 200);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-COLUNAS-4: tamanho máximo por lista; formatos inválidos dão 422", async () => {
  const ctx = await montar();
  try {
    const grande = await ctx.call(ctx.ana, "PATCH", "/me/preferences", {
      listColumns: { "patios-processos": Array.from({ length: 25 }, () => "seal") },
    });
    assert.equal(grande.status, 422, "25 entradas excedem o máximo de 24");
    for (const bad of [["patios-processos"], "patios-processos", { "patios-processos": "seal" }, { "patios-processos": [1, 2] }]) {
      const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { listColumns: bad });
      assert.equal(patched.status, 422, `listColumns ${JSON.stringify(bad)} deve dar 422`);
    }
    // Vazio por lista é válido (só as travadas aparecem) e null reseta.
    const vazia = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { listColumns: { "patios-saidas-outros": [] } });
    assert.equal(vazia.status, 200);
    assert.deepEqual(vazia.json.data.listColumns, { "patios-saidas-outros": [] });
    const reset = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { listColumns: null });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.data.listColumns, undefined);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-COLUNAS-5: leitura sanitiza dado guardado fora da lista (editado à mão/antigo)", async () => {
  const ctx = await montar();
  try {
    ctx.ana.account.listColumns = {
      "lista-fantasma": ["x"],
      "acervo-legado": ["nome", "hack", "nome", 42],
      "patios-processos": "não-é-array",
    };
    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.equal(read.status, 200);
    assert.deepEqual(read.json.data.listColumns, { "acervo-legado": ["nome"] });
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-COLUNAS-6: repetidas são deduplicadas e a ordem enviada é preservada", async () => {
  const ctx = await montar();
  try {
    const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", {
      listColumns: { "patios-saidas-judicial": ["term", "courtCase", "term", "exitAt"] },
    });
    assert.equal(patched.status, 200);
    assert.deepEqual(patched.json.data.listColumns, { "patios-saidas-judicial": ["term", "courtCase", "exitAt"] });
  } finally {
    ctx.server.close();
  }
});

// ========================================================= ITEM 3 — mutedNotifications (preferência)

test("B-CONFIG F6 T-F6-AVISOS-1: os sete assuntos do plano :74 são silenciáveis e o GET devolve", async () => {
  const ctx = await montar();
  try {
    const sete = ["fine.due", "insurance.renewal", "maintenance.due", "inventory.reorder_point", "approval.approved", "checklist_run.completed", "checklist_run.acknowledgement_created"];
    const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { mutedNotifications: sete });
    assert.equal(patched.status, 200);
    assert.deepEqual([...patched.json.data.mutedNotifications].sort(), [...sete].sort());
    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.deepEqual([...read.json.data.mutedNotifications].sort(), [...sete].sort());
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-AVISOS-2: assunto que NUNCA se silencia dá 422 e nada muda", async () => {
  const ctx = await montar();
  try {
    await ctx.call(ctx.ana, "PATCH", "/me/preferences", { mutedNotifications: ["fine.due"] });
    for (const never of ["approval.rejected", "scheduled.notification", "scheduled.reminder", "impound.payment_review", "work_order.unable_to_start", "field_dispatch.checklist_run_failed", "checklist_run.divergence_reported", "authority.removal_requested", "release.same_person_approval", "impound_exit.same_person", "auction.lot_settled"]) {
      const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { mutedNotifications: [never] });
      assert.equal(patched.status, 422, `${never} nunca se silencia`);
      assert.equal(patched.json.error?.reason ?? patched.json.reason, "invalid_preference");
      const misto = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { mutedNotifications: ["maintenance.due", never] });
      assert.equal(misto.status, 422, `lista mista com ${never} também dá 422`);
    }
    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.deepEqual(read.json.data.mutedNotifications, ["fine.due"], "nada mudou");
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-AVISOS-3: formatos inválidos dão 422; leitura sanitiza; null reseta", async () => {
  const ctx = await montar();
  try {
    for (const bad of ["fine.due", { 0: "fine.due" }, ["fine.due", 42], ["nao.existe"]]) {
      const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { mutedNotifications: bad });
      assert.equal(patched.status, 422, `mutedNotifications ${JSON.stringify(bad)} deve dar 422`);
    }
    ctx.ana.account.mutedNotifications = ["fine.due", "approval.rejected", "lixo", "fine.due"];
    const read = await ctx.call(ctx.ana, "GET", "/me/preferences");
    assert.deepEqual(read.json.data.mutedNotifications, ["fine.due"], "só silenciáveis, sem repetição");
    const reset = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { mutedNotifications: null });
    assert.equal(reset.status, 200);
    assert.equal(reset.json.data.mutedNotifications, undefined);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-AVISOS-4: a lista fechada cobre TODOS os tipos: sete mutáveis, o resto nunca", async () => {
  const { MUTABLE_NOTIFICATION_SUBJECTS, NEVER_MUTED_NOTIFICATION_SUBJECTS } = await import("../src/modules/account/account-preferences.js");
  const { NOTIFICATION_TYPES } = await import("../src/modules/notifications/notification.types.js");
  assert.equal(MUTABLE_NOTIFICATION_SUBJECTS.length, 7);
  const uniao = new Set<string>([...MUTABLE_NOTIFICATION_SUBJECTS, ...NEVER_MUTED_NOTIFICATION_SUBJECTS]);
  for (const tipo of NOTIFICATION_TYPES) assert.ok(uniao.has(tipo), `${tipo} precisa estar numa das duas listas`);
  for (const mutavel of MUTABLE_NOTIFICATION_SUBJECTS) assert.ok(!NEVER_MUTED_NOTIFICATION_SUBJECTS.includes(mutavel));
  // Os "não se desligam" nomeados no plano :74 estão na lista nunca.
  for (const never of ["work_order.unable_to_start", "field_dispatch.checklist_run_failed", "checklist_run.divergence_reported", "approval.rejected", "scheduled.reminder", "scheduled.notification"]) {
    assert.ok(NEVER_MUTED_NOTIFICATION_SUBJECTS.includes(never), `${never} nunca se silencia`);
  }
});

// ============================================== ITEM 3 — respeito pelo sino, contagem e central

async function semearAvisos(ctx: Ctx) {
  // Ana silencia fine.due e approval.approved pelas rotas de preferência (a central lê a mesma conta gravada).
  const patched = await ctx.call(ctx.ana, "PATCH", "/me/preferences", { mutedNotifications: ["fine.due", "approval.approved"] });
  assert.equal(patched.status, 200);
  const base = { tenantId: ctx.tenantA, recipientUserId: ctx.ana.id };
  const criada = async (input: { type: Parameters<Ctx["notifications"]["create"]>[0]["type"]; title: string; severity?: "info" | "critical" }) =>
    ctx.notifications.create({ ...base, message: input.title, ...input });
  const multaInfo = await criada({ type: "fine.due", title: "Multa a vencer (info)", severity: "info" });
  const multaCritica = await criada({ type: "fine.due", title: "Multa a vencer (crítica)", severity: "critical" });
  const aprovacaoConcedida = await criada({ type: "approval.approved", title: "Aprovação concedida" });
  const aprovacaoReprovada = await criada({ type: "approval.rejected", title: "Aprovação reprovada" });
  const manutencao = await criada({ type: "maintenance.due", title: "Manutenção próxima" });
  return { multaInfo, multaCritica, aprovacaoConcedida, aprovacaoReprovada, manutencao };
}

function actorDe(ctx: Ctx) {
  return { tenantId: ctx.tenantA, userId: ctx.ana.id, roles: [], permissions: [] } as never;
}

test("B-CONFIG F6 T-F6-AVISOS-5: o SINO (lista padrão) e a CONTAGEM excluem silenciadas; crítico nunca sai", async () => {
  const ctx = await montar();
  try {
    const { multaInfo, multaCritica, aprovacaoConcedida, aprovacaoReprovada, manutencao } = await semearAvisos(ctx);
    const lista = await ctx.notifService.listMyNotifications(actorDe(ctx));
    const ids = lista.map((n: { id: string }) => n.id);
    assert.ok(!ids.includes(multaInfo.id), "fine.due info silenciada sai do sino");
    assert.ok(!ids.includes(aprovacaoConcedida.id), "approval.approved silenciada sai do sino");
    assert.ok(ids.includes(multaCritica.id), "aviso crítico NUNCA sai do sino");
    assert.ok(ids.includes(aprovacaoReprovada.id), "não-silenciável segue no sino");
    assert.ok(ids.includes(manutencao.id), "assunto não silenciado segue no sino");
    const contagem = await ctx.notifController.countUnread(ctx.notifRequest(ctx.ana));
    assert.equal(contagem.data.count, 3, "contagem usa o MESMO filtro da lista (5 − 2 silenciadas)");
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-AVISOS-6: a CENTRAL nada perde — muted=include traz tudo, muted=only lista as silenciadas", async () => {
  const ctx = await montar();
  try {
    const semeados = await semearAvisos(ctx);
    const tudo = await ctx.notifController.listMyNotifications(ctx.notifRequest(ctx.ana, { muted: "include" }));
    assert.equal(tudo.data.length, 5, "include: nada se perde");
    const soSilenciadas = await ctx.notifController.listMyNotifications(ctx.notifRequest(ctx.ana, { muted: "only" }));
    const idsOnly = soSilenciadas.data.map((n: { id: string }) => n.id);
    assert.deepEqual(new Set(idsOnly), new Set([semeados.multaInfo.id, semeados.aprovacaoConcedida.id]), "only: as escondidas do sino (crítica não é 'silenciada')");
    const padrao = await ctx.notifController.listMyNotifications(ctx.notifRequest(ctx.ana));
    assert.equal(padrao.data.length, 3, "padrão = exclude (sino)");
    const invalido = ctx.notifController.listMyNotifications(ctx.notifRequest(ctx.ana, { muted: "xyz" }));
    await assert.rejects(invalido, (erro: { statusCode?: number; reason?: string }) => erro.statusCode === 400 && erro.reason === "invalid_filter");
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-AVISOS-7: read-all marca só o que o sino mostra; silenciada segue não lida e a central age nela por id", async () => {
  const ctx = await montar();
  try {
    const { multaInfo } = await semearAvisos(ctx);
    const resultado = await ctx.notifController.markAllAsRead(ctx.notifRequest(ctx.ana));
    assert.equal(resultado.data.updated, 3, "marca as 3 do sino");
    const stillUnread = await ctx.notifService.listMyNotifications(actorDe(ctx), { muted: "only", status: "unread" });
    assert.equal(stillUnread.length, 2, "as silenciadas seguem não lidas (nada se perde)");
    // A central marca uma silenciada por id (ela está visível no filtro Silenciadas).
    const marcada = await ctx.notifService.markAsRead(actorDe(ctx), multaInfo.id);
    assert.equal(marcada.status, "read");
    const arquivada = await ctx.notifService.archiveNotification(actorDe(ctx), multaInfo.id);
    assert.equal(arquivada.status, "archived");
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-AVISOS-8: sem resolver (serviço padrão em memória) nada muda; sem preferência nada se silencia", async () => {
  const ctx = await montar();
  try {
    const { notifications } = ctx;
    const { NotificationService } = await import("../src/modules/notifications/notification.service.js");
    const servicoSemResolver = new NotificationService(notifications);
    await notifications.create({ tenantId: ctx.tenantA, recipientUserId: ctx.ana.id, type: "fine.due", title: "Multa", message: "m" });
    const lista = await servicoSemResolver.listMyNotifications(actorDe(ctx));
    assert.equal(lista.length, 1, "sem resolver ninguém silencia");
    const comResolverSemPreferencia = await ctx.notifService.listMyNotifications(actorDe(ctx));
    assert.equal(comResolverSemPreferencia.length, 1, "resolver com conta sem mutedNotifications não esconde nada");
    const contagem = await ctx.notifService.countUnread(actorDe(ctx));
    assert.equal(contagem, 1);
  } finally {
    ctx.server.close();
  }
});

test("B-CONFIG F6 T-F6-AVISOS-9: outra pessoa e outra organização não herdam o silêncio", async () => {
  const ctx = await montar();
  try {
    await semearAvisos(ctx);
    // Bruno (mesma organização) não silenciou nada: vê tudo que é dele. Ele não é destinatário dos avisos da Ana.
    const brunoLista = await ctx.notifService.listMyNotifications({ tenantId: ctx.tenantA, userId: ctx.bruno.id, roles: [], permissions: [] } as never);
    assert.equal(brunoLista.length, 0);
    await ctx.notifications.create({ tenantId: ctx.tenantA, recipientUserId: ctx.bruno.id, type: "fine.due", title: "Multa do Bruno", message: "m" });
    const brunoLista2 = await ctx.notifService.listMyNotifications({ tenantId: ctx.tenantA, userId: ctx.bruno.id, roles: [], permissions: [] } as never);
    assert.equal(brunoLista2.length, 1, "o silêncio é da conta de Ana, não da organização");
    const contagemBruno = await ctx.notifService.countUnread({ tenantId: ctx.tenantA, userId: ctx.bruno.id, roles: [], permissions: [] } as never);
    assert.equal(contagemBruno, 1);
  } finally {
    ctx.server.close();
  }
});
