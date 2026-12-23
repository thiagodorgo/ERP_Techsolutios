import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  call,
  credenciais,
  desmontarArnes,
  login,
  montarArnes,
  novaFamilia,
  type Arnes,
  type Familia,
} from "./bapporg2s_familia-helper.js";

// -----------------------------------------------------------------------------------------------
// B-FECHA-M11-05R (F1) — "esqueci a senha" e a FAMÍLIA da senha (um login e uma senha em todos os pátios), sob o
// papel efêmero NOSUPERUSER NOBYPASSRLS (arnês `bapporg2s_familia-helper.ts`: o app REAL roda no papel; só a listagem
// de candidatos atravessa a função elevada pela conexão do administrador, como no login sem organização).
//   T-03 · CA-03 — família em 2 organizações recebe 1 link; par `religacao` e outra identidade com o mesmo e-mail
//                  recebem o seu (2 links).
//   T-04 · CA-04 — concluir pelo token de A grava a senha nova em A e em B (login passa nos dois) e derruba as
//                  sessões ativas de B.
//   T-05 · CA-05 — par `religacao` e par de outra identidade com o mesmo e-mail mantêm senha e sessões.
// O pedido sai do `AccountSecurityService` REAL (repositório Prisma no papel sem bypass) com uma entrega de memória:
// o app sobe com a entrega desligada (o padrão). A conclusão sai pela rota REAL do app
// (`POST /api/v1/auth/password-recovery/complete`), com a mesma raiz de segurança de conta.
// Mutações: M-03 (T-03), M-04 (T-04), M-05 (T-05).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-FECHA-M11-05R · recuperação e família (app real) exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harnessPromise: Promise<Arnes> | undefined;
  const harness = (): Promise<Arnes> => (harnessPromise ??= montarArnes(connectionString));

  after(async () => {
    const h = harnessPromise ? await harnessPromise.catch(() => undefined) : undefined;

    if (h) {
      await desmontarArnes(h);
    }
  });

  type Pair = { readonly tenantId: string; readonly userId: string };
  type Sent = { readonly email: string; readonly token: string; readonly tenantId: string; readonly userId: string };

  // O serviço REAL sobre o papel sem bypass, com uma entrega de memória que guarda o que seria enviado.
  async function recuperacao(h: Arnes) {
    const [{ AccountSecurityService }, { PrismaAccountSecurityRepository }, { getAccountSecurityRootSecret }, { listLoginCandidatesViaFunction }] =
      await Promise.all([
        import("../src/modules/auth/services/account-security.service.js"),
        import("../src/modules/auth/repositories/account-security.repository.js"),
        import("../src/config/env.js"),
        import("../src/modules/auth/repositories/login-candidates.repository.js"),
      ]);
    const sent: Sent[] = [];
    const delivery = {
      isAvailable: () => true,
      deliverInvitation: async () => undefined,
      deliverPasswordRecovery: async (input: Sent) => {
        sent.push({ email: input.email, token: input.token, tenantId: input.tenantId, userId: input.userId });
      },
    };
    const service = new AccountSecurityService(new PrismaAccountSecurityRepository(h.role.client), delivery, getAccountSecurityRootSecret());
    // A fonte de candidatos: a função elevada pela conexão do administrador (o papel efêmero não tem EXECUTE), a mesma
    // troca do arnês para o login sem organização.
    const listCandidates = async (email: string): Promise<Pair[]> =>
      (await listLoginCandidatesViaFunction(h.admin, email)).map((row) => ({ tenantId: row.tenant_id, userId: row.user_id }));

    return {
      sent,
      pedir: (email: string) => service.requestPasswordRecoveryByEmail(email, listCandidates, "teste-b-fecha-m11-05r"),
    };
  }

  async function comParReligado(h: Arnes, f: Familia): Promise<Pair> {
    const { createOrgWithUser } = await import("./helpers/auth-identity-fixture.js");
    const suffix = `r05w-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const w = await createOrgWithUser(h.admin, { name: `R05 W ${suffix}`, slug: `r05-w-${suffix}`, email: f.email, password: f.password });

    h.tenantIds.push(w.tenantId);
    await h.admin.$executeRaw`
      INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${f.identityId}::uuid, ${w.tenantId}::uuid, ${w.userId}::uuid, 'religacao')
    `;

    return { tenantId: w.tenantId, userId: w.userId };
  }

  // Outra pessoa (OUTRA identidade) com o mesmo e-mail e a mesma senha, noutra organização.
  async function comOutraIdentidade(h: Arnes, f: Familia): Promise<Pair> {
    const { createOrgWithUser } = await import("./helpers/auth-identity-fixture.js");
    const suffix = `r05z-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const z = await createOrgWithUser(h.admin, { name: `R05 Z ${suffix}`, slug: `r05-z-${suffix}`, email: f.email, password: f.password });

    h.tenantIds.push(z.tenantId);
    const identity = await h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auth_identities (id, created_at) VALUES (gen_random_uuid(), now()) RETURNING id::text AS id
    `;
    await h.admin.$executeRaw`
      INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${identity[0]!.id}::uuid, ${z.tenantId}::uuid, ${z.userId}::uuid, 'backfill')
    `;

    return { tenantId: z.tenantId, userId: z.userId };
  }

  async function hashDe(h: Arnes, pair: Pair): Promise<string> {
    return (await h.admin.localAuthCredential.findFirst({
      where: { tenant_id: pair.tenantId, user_id: pair.userId },
      select: { password_hash: true },
    }))!.password_hash;
  }

  async function sessoesAtivas(h: Arnes, pair: Pair): Promise<number> {
    return h.admin.authSession.count({ where: { tenant_id: pair.tenantId, user_id: pair.userId, revoked_at: null } });
  }

  function concluir(h: Arnes, token: string, password: string) {
    return call(h, "/api/v1/auth/password-recovery/complete", { method: "POST", body: { token, password } });
  }

  const pairsOf = (f: Familia): Pair[] => f.orgs.map((org) => ({ tenantId: org.tenantId, userId: org.userId }));

  test("T-03 · CA-03: família em 2 organizações recebe 1 link; 2 identidades recebem 2", async () => {
    const h = await harness();

    // (a) só a família (X, Y): 1 link.
    const f = await novaFamilia(h, "r05t3a", { pairs: 2 });
    const a = await recuperacao(h);
    await a.pedir(f.email);

    assert.equal(a.sent.length, 1, "T-03: a família em 2 organizações recebe 1 link");
    assert.ok(pairsOf(f).some((pair) => pair.tenantId === a.sent[0]!.tenantId && pair.userId === a.sent[0]!.userId), "T-03: o link é de um par da família");

    // (b) a família (X, Y) mais o par `religacao` W da mesma identidade: W não é família, recebe o seu.
    const g = await novaFamilia(h, "r05t3b", { pairs: 2 });
    const w = await comParReligado(h, g);
    const b = await recuperacao(h);
    await b.pedir(g.email);

    assert.equal(b.sent.length, 2, "T-03: família + religação = 2 links");
    assert.equal(b.sent.filter((item) => item.tenantId === w.tenantId).length, 1, "T-03: W recebe o seu link");

    // (c) a família (X, Y) mais OUTRA identidade com o mesmo e-mail: 2 links.
    const k = await novaFamilia(h, "r05t3c", { pairs: 2 });
    const z = await comOutraIdentidade(h, k);
    const c = await recuperacao(h);
    await c.pedir(k.email);

    assert.equal(c.sent.length, 2, "T-03: família + outra identidade = 2 links");
    assert.equal(c.sent.filter((item) => item.tenantId === z.tenantId).length, 1, "T-03: a outra identidade recebe o seu link");
  });

  test("T-04 · CA-04: senha recuperada entra em A e em B e derruba a sessão de B", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "r05t4", { pairs: 2 });
    const pairs = pairsOf(f);

    for (const pair of pairs) {
      assert.equal((await login(h, pair.tenantId, f.email, f.password)).status, 200, "fixture: o técnico entra nos dois pátios");
    }

    const r = await recuperacao(h);
    await r.pedir(f.email);

    assert.equal(r.sent.length, 1, "fixture: 1 link para a família");

    const a = pairs.find((pair) => pair.tenantId === r.sent[0]!.tenantId)!;
    const b = pairs.find((pair) => pair.tenantId !== a.tenantId)!;

    const bSessions = await h.admin.authSession.findMany({
      where: { tenant_id: b.tenantId, user_id: b.userId, revoked_at: null },
      select: { id: true },
    });

    assert.ok(bSessions.length >= 1, "fixture: B tem sessão ativa antes");

    const nova = "SenhaNova!2026-R05-Aa";
    const done = await concluir(h, r.sent[0]!.token, nova);

    assert.equal(done.status, 200, "T-04: a conclusão pelo token de A dá 200");
    assert.equal(await hashDe(h, a), await hashDe(h, b), "T-04: A e B com um hash só");

    const credentials = await credenciais(h, f);
    assert.ok(credentials.every((row) => row.must_change_password === false && row.failed_attempts === 0), "T-04: credenciais da família limpas");

    const revoked = await h.admin.authSession.count({
      where: { id: { in: bSessions.map((session) => session.id) }, revoked_at: { not: null } },
    });
    assert.equal(revoked, bSessions.length, "T-04: as sessões de B abertas antes da conclusão foram revogadas");

    assert.equal((await login(h, a.tenantId, f.email, nova)).status, 200, "T-04: a senha nova entra em A");
    assert.equal((await login(h, b.tenantId, f.email, nova)).status, 200, "T-04: a senha nova entra em B");
    assert.equal((await login(h, b.tenantId, f.email, f.password)).status, 401, "T-04: a senha de antes não entra mais em B");
  });

  test("T-05 · CA-05: religação e outra identidade mantêm senha e sessão", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "r05t5", { pairs: 2 });
    const w = await comParReligado(h, f);
    const z = await comOutraIdentidade(h, f);

    for (const pair of [w, z]) {
      assert.equal((await login(h, pair.tenantId, f.email, f.password)).status, 200, "fixture: entra em W e em Z");
    }

    const roles = await h.admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${h.role.roleName}
    `;
    assert.deepEqual(roles, [{ rolsuper: false, rolbypassrls: false }], "T-05: o app roda no papel NOSUPERUSER NOBYPASSRLS");

    const wAntes = await hashDe(h, w);
    const zAntes = await hashDe(h, z);
    const wSessoes = await sessoesAtivas(h, w);
    const zSessoes = await sessoesAtivas(h, z);

    // O pedido manda até 3 links (família, W, Z); a conclusão é pelo link de um par da família.
    const r = await recuperacao(h);
    await r.pedir(f.email);

    const family = pairsOf(f);
    const fromFamily = r.sent.find((item) => family.some((pair) => pair.tenantId === item.tenantId));

    assert.ok(fromFamily, "fixture: um link para a família");

    const nova = "SenhaNova!2026-R05c-Aa";
    assert.equal((await concluir(h, fromFamily.token, nova)).status, 200, "T-05: a conclusão pela família dá 200");
    assert.equal(new Set(await Promise.all(family.map((pair) => hashDe(h, pair)))).size, 1, "T-05: a família com um hash só");

    assert.equal(await hashDe(h, w), wAntes, "T-05: o par religacao W não recebe o hash");
    assert.equal(await hashDe(h, z), zAntes, "T-05: a outra identidade Z não recebe o hash");
    assert.equal(await sessoesAtivas(h, w), wSessoes, "T-05: as sessões de W ficam");
    assert.equal(await sessoesAtivas(h, z), zSessoes, "T-05: as sessões de Z ficam");
    assert.equal((await login(h, w.tenantId, f.email, f.password)).status, 200, "T-05: a senha de antes segue entrando em W");
    assert.equal((await login(h, z.tenantId, f.email, f.password)).status, 200, "T-05: a senha de antes segue entrando em Z");
    assert.equal((await login(h, w.tenantId, f.email, nova)).status, 401, "T-05: a senha nova não entra em W");
    assert.equal((await login(h, z.tenantId, f.email, nova)).status, 401, "T-05: a senha nova não entra em Z");
  });
}
