import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative, sep } from "node:path";
import test from "node:test";

// -----------------------------------------------------------------------------------------------
// B-CONFIGURACOES-USUARIO (F1) — a conta da própria pessoa, SEM banco (dentro do `npm test`). O app é o roteador real
// com o portão de sessão real e token assinado de verdade; só o repositório é um dublê em memória que segue o mesmo
// contrato do repositório Prisma (a prova com Postgres está em b-config-usuario-conta-db.test.ts).
//
//   T-04 o apelido só aparece na conta e nas preferências: o nome verdadeiro segue como `name`, e nenhum arquivo de
//        `src/` fora de `src/modules/account` lê o apelido                                           · CA-04 · M-04
//   T-05 regra do apelido: formato, palavra proibida, repetição entre pessoas ativas sem revelar de quem · CA-05 · M-05
//   T-01a chave desconhecida e valor fora da lista dão 422 e nada muda                                · CA-01 · M-01
// -----------------------------------------------------------------------------------------------

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET = "dev-only-change-me";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

type Person = { id: string; tenantId: string; name: string; email: string; status: string; account: Record<string, unknown> };

async function montar() {
  const [{ default: express }, { attachAuthenticatedActor, signAccessToken }, { createAccountRouter }, serviceModule, preferencesModule] =
    await Promise.all([
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/account/account.routes.js"),
      import("../src/modules/account/account.service.js"),
      import("../src/modules/account/account-preferences.js"),
    ]);
  const { AccountService } = serviceModule;
  const { accountPreferencesFrom } = preferencesModule;

  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const people = new Map<string, Person>();
  const add = (name: string, tenant = tenantId, status = "active", account: Record<string, unknown> = {}): Person => {
    const person: Person = { id: randomUUID(), tenantId: tenant, name, email: `${randomUUID()}@example.invalid`, status, account };
    people.set(person.id, person);
    return person;
  };
  const ana = add("Ana Souza");
  const bruno = add("Bruno Lima");
  const carla = add("Carla Dias", tenantId, "active", { nickname: "Carlinha" });
  const inativo = add("Davi Inativo", tenantId, "inactive", { nickname: "Fantasma" });
  const outra = add("Eva Outra", otherTenantId, "active", { nickname: "Estrela" });

  const store = {
    async loadAccount(scope: { tenantId: string; userId: string }) {
      const person = people.get(scope.userId);
      if (!person || person.tenantId !== scope.tenantId) return null;
      return {
        user: { name: person.name, email: person.email },
        preferences: accountPreferencesFrom(person.account),
        organizationWide: true,
        yards: [],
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
  const call = async (person: Person | null, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (person) headers.authorization = `Bearer ${await tokenOf(person)}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, text, json: text ? (JSON.parse(text) as Record<string, any>) : {} };
  };
  return { server, call, ana, bruno, carla, inativo, outra, people };
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (full.endsWith(".ts")) out.push(full);
  }
  return out;
}

test("B-CONFIG-USUARIO T-04: o apelido só é lido no módulo da conta", async () => {
  const { server, call, ana } = await montar();
  try {
    const saved = await call(ana, "PATCH", "/me/preferences", { nickname: "Aninha" });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.data.nickname, "Aninha");

    // O nome verdadeiro segue como `name`; o apelido é um campo à parte (M-04 troca `name` pelo apelido).
    const account = await call(ana, "GET", "/me/account");
    assert.equal(account.status, 200);
    assert.equal(account.json.data.name, "Ana Souza");
    assert.equal(account.json.data.nickname, "Aninha");
    assert.equal(account.json.data.email.endsWith("@example.invalid"), true);
    assert.deepEqual(account.json.data.roles, ["operator"]);
    assert.equal(account.json.data.hasPhoto, false);

    // Sem apelido, o campo vem nulo e o nome continua o verdadeiro.
    await call(ana, "PATCH", "/me/preferences", { nickname: null });
    const cleared = await call(ana, "GET", "/me/account");
    assert.equal(cleared.json.data.nickname, null);
    assert.equal(cleared.json.data.name, "Ana Souza");
  } finally {
    server.close();
  }

  // Estático: fora de `src/modules/account`, nenhum arquivo do servidor lê o apelido nem a chave `account` de
  // `ui_preferences` — auditoria, lista, recibo e documento usam o nome do cadastro.
  const srcRoot = join(process.cwd(), "src");
  const accountDir = join(srcRoot, "modules", "account") + sep;
  const readers = sourceFiles(srcRoot)
    .filter((file) => !file.startsWith(accountDir))
    .filter((file) => /nickname|\{account\}|ui_preferences\s*->\s*'account'/iu.test(readFileSync(file, "utf8")))
    .map((file) => relative(srcRoot, file));
  assert.deepEqual(readers, [], "só o módulo da conta pode ler o apelido");
});

test("B-CONFIG-USUARIO T-05: regra do apelido", async () => {
  const { isNicknameAllowed } = await import("../src/modules/account/nickname.rules.js");
  const outras = ["José da Silva", "Marina", "Carlinha"];

  // Aceitos: letra, número, espaço, hífen e apóstrofo.
  for (const bom of ["Zé", "Ana-Maria", "D'Ávila", "João 2", "ab", "a".repeat(24)]) {
    assert.equal(isNicknameAllowed(bom, outras), true, `deveria aceitar ${bom}`);
  }
  // Curto, longo, endereço, arroba, símbolo.
  for (const ruim of ["", " ", "a", "a".repeat(25), "fulano@empresa.com", "meu.site.com", "@fulano", "http://x", "ana/maria", "ana_maria", "💥💥", "-ana"]) {
    assert.equal(isNicknameAllowed(ruim, outras), false, `deveria recusar ${ruim}`);
  }
  // Função do sistema, marca e palavra imprópria.
  for (const ruim of ["admin", "Administrador", "Admin Silva", "suporte", "Gerente", "gestor2", "Pátio Sul", "patio sul", "Techsolutions", "Seu Merda", "porra-louca"]) {
    assert.equal(isNicknameAllowed(ruim, outras), false, `deveria recusar ${ruim}`);
  }
  // Igual ao nome ou ao apelido de outra pessoa, sem diferenciar acento, maiúscula nem espaço (M-05 inverte isto).
  for (const igual of ["jose da silva", "JOSÉ  DA   SILVA", "josedasilva", "marina", "MARINA", "carlinha", "Çarlinha"]) {
    assert.equal(isNicknameAllowed(igual, outras), false, `deveria recusar ${igual} (repetido)`);
  }
  assert.equal(isNicknameAllowed("Marina", []), true, "sem outra pessoa ativa, não repete com ninguém");

  // Pela rota: 422 `nickname_not_allowed`, sem dizer de quem é o apelido repetido.
  const { server, call, ana, bruno, carla } = await montar();
  try {
    const repetido = await call(bruno, "PATCH", "/me/preferences", { nickname: "carlinha" });
    assert.equal(repetido.status, 422);
    assert.equal(repetido.json.error.reason, "nickname_not_allowed");
    assert.equal(/carla|dias|carlinha/iu.test(repetido.text), false, "a recusa não revela de quem é o apelido");

    const igualAoNome = await call(bruno, "PATCH", "/me/preferences", { nickname: "ana souza" });
    assert.equal(igualAoNome.status, 422);
    assert.equal(igualAoNome.json.error.reason, "nickname_not_allowed");
    assert.equal(/ana/iu.test(igualAoNome.text), false);

    // Apelido de quem está inativa, ou de outra organização, não bloqueia ninguém.
    assert.equal((await call(bruno, "PATCH", "/me/preferences", { nickname: "Fantasma" })).status, 200);
    assert.equal((await call(ana, "PATCH", "/me/preferences", { nickname: "Estrela" })).status, 200);

    // Funções e endereço também voltam 422.
    for (const nickname of ["admin", "x@y.com", "a"]) {
      const resposta = await call(ana, "PATCH", "/me/preferences", { nickname });
      assert.equal(resposta.status, 422, nickname);
      assert.equal(resposta.json.error.reason, "nickname_not_allowed", nickname);
    }
    // O apelido recusado não mexe no que já estava gravado.
    assert.equal((await call(ana, "GET", "/me/preferences")).json.data.nickname, "Estrela");

    // Vazio volta ao nome verdadeiro; a própria pessoa pode repetir o apelido que já tem.
    assert.equal((await call(ana, "PATCH", "/me/preferences", { nickname: "Estrela" })).status, 200);
    const vazio = await call(ana, "PATCH", "/me/preferences", { nickname: "   " });
    assert.equal(vazio.status, 200);
    assert.equal("nickname" in vazio.json.data, false);
    assert.equal(carla.account.nickname, "Carlinha");
  } finally {
    server.close();
  }
});

test("B-CONFIG-USUARIO T-01a: chave desconhecida e valor fora da lista dão 422 e nada muda", async () => {
  const { server, call, ana } = await montar();
  try {
    const bom = await call(ana, "PATCH", "/me/preferences", { colorScheme: "branca", pageSize: 50, language: "es", sidebarStart: "collapsed", startPage: "/work-orders" });
    assert.equal(bom.status, 200);
    assert.deepEqual(bom.json.data, { colorScheme: "branca", pageSize: 50, language: "es", sidebarStart: "collapsed", startPage: "/work-orders" });

    const antes = (await call(ana, "GET", "/me/preferences")).text;
    // Chave desconhecida, sozinha ou junto de uma boa: 422 e a boa também não entra (M-01 deixa a desconhecida passar).
    for (const corpo of [{ tema: "x" }, { colorScheme: "preta", tema: "x" }, { userId: randomUUID() }, { tenant_id: randomUUID() }, { constructor: "x" }]) {
      const resposta = await call(ana, "PATCH", "/me/preferences", corpo);
      assert.equal(resposta.status, 422, JSON.stringify(corpo));
      assert.equal(resposta.json.error.reason, "invalid_preference");
    }
    // F9: o Escuro e o Alto contraste entram na lista.
    for (const colorScheme of ["escuro", "contraste"]) {
      const novo = await call(ana, "PATCH", "/me/preferences", { colorScheme });
      assert.equal(novo.status, 200, colorScheme);
      assert.equal((novo.json.data as { colorScheme?: string }).colorScheme, colorScheme);
    }
    await call(ana, "PATCH", "/me/preferences", { colorScheme: "branca" });

    // Valor fora da lista ou do tipo.
    for (const corpo of [{ colorScheme: "roxa" }, { pageSize: 30 }, { pageSize: "50" }, { language: "fr" }, { sidebarStart: "x" }, { startPage: "https://evil.example" }, { startPage: "//evil.example" }, { startPage: "/a/../b" }, { nickname: 7 }]) {
      const resposta = await call(ana, "PATCH", "/me/preferences", corpo);
      assert.equal(resposta.status, 422, JSON.stringify(corpo));
    }
    // Corpo que não é objeto (lista); texto e número soltos o próprio leitor de JSON já recusa com 400.
    for (const corpo of [[1], []]) {
      assert.equal((await call(ana, "PATCH", "/me/preferences", corpo)).status, 422);
    }
    assert.equal((await call(ana, "GET", "/me/preferences")).text, antes, "nada mudou");

    // `null` devolve a chave ao padrão.
    const volta = await call(ana, "PATCH", "/me/preferences", { colorScheme: null, pageSize: null });
    assert.equal(volta.status, 200);
    assert.deepEqual(volta.json.data, { language: "es", sidebarStart: "collapsed", startPage: "/work-orders" });

    // Sem token: 401; cabeçalhos de desenvolvimento sozinhos não identificam ninguém.
    assert.equal((await call(null, "GET", "/me/preferences")).status, 401);
    assert.equal((await call(null, "GET", "/me/account")).status, 401);
  } finally {
    server.close();
  }
});

test("B-CONFIG-USUARIO F6: densidade persiste, valida e volta ao padrão", async () => {
  const { server, call, ana } = await montar();
  try {
    assert.equal((await call(ana, "PATCH", "/me/preferences", { language: "es", pageSize: 50, listDensity: "compact" })).status, 200);
    assert.deepEqual((await call(ana, "GET", "/me/preferences")).json.data, { language: "es", pageSize: 50, listDensity: "compact" });
    assert.equal((await call(ana, "PATCH", "/me/preferences", { listDensity: "comfortable" })).status, 200);
    assert.deepEqual((await call(ana, "GET", "/me/preferences")).json.data, { language: "es", pageSize: 50, listDensity: "comfortable" });
    for (const listDensity of ["dense", 1, true]) {
      assert.equal((await call(ana, "PATCH", "/me/preferences", { listDensity, language: "en" })).status, 422);
    }
    assert.deepEqual((await call(ana, "GET", "/me/preferences")).json.data, { language: "es", pageSize: 50, listDensity: "comfortable" });
    assert.equal((await call(ana, "PATCH", "/me/preferences", { listDensity: null })).status, 200);
    assert.deepEqual((await call(ana, "GET", "/me/preferences")).json.data, { language: "es", pageSize: 50 });
    ana.account.listDensity = "antiga";
    assert.deepEqual((await call(ana, "GET", "/me/preferences")).json.data, { language: "es", pageSize: 50 });
  } finally {
    server.close();
  }
});

test("T-F6-TEXTO: preferência pessoal aceita maior, mantém vizinhas e reset volta ao padrão", async () => {
  const { server, call, ana, bruno } = await montar();
  try {
    assert.deepEqual((await call(ana, "GET", "/me/preferences")).json.data, {});
    assert.equal((await call(ana, "PATCH", "/me/preferences", { pageSize: 50, textSize: "large" })).status, 200);
    assert.deepEqual((await call(ana, "GET", "/me/preferences")).json.data, { pageSize: 50, textSize: "large" });
    assert.deepEqual((await call(bruno, "GET", "/me/preferences")).json.data, {});
    assert.equal((await call(ana, "PATCH", "/me/preferences", { textSize: "invalid" })).status, 422);
    assert.deepEqual((await call(ana, "PATCH", "/me/preferences", { textSize: null })).json.data, { pageSize: 50 });
  } finally { server.close(); }
});

test("T-F6-TEXTO: leitura ignora registro antigo inválido e preserva as demais preferências", async () => {
  const { accountPreferencesFrom } = await import("../src/modules/account/account-preferences.js");
  assert.deepEqual(accountPreferencesFrom({ pageSize: 50 }), { pageSize: 50 });
  assert.deepEqual(accountPreferencesFrom({ pageSize: 50, textSize: "desconhecido" }), { pageSize: 50 });
  assert.deepEqual(accountPreferencesFrom({ pageSize: 50, textSize: "large" }), { pageSize: 50, textSize: "large" });
});
