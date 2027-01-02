// B-MFA-CONFIAR-30 — "Confiar neste navegador por 30 dias" medido pelas ROTAS reais, no PostgreSQL, sob papel
// NOSUPERUSER NOBYPASSRLS. T1 a T11, T13 e T14 do plano; as corridas (T12, T15, T16) ficam em b-mfa-confiar-30-corridas-db.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import {
  ORIGIN,
  PASSWORD,
  assertAsksCode,
  assertEntered,
  barrier,
  bootTrustedBrowserHarness,
  cookieOf,
  newPassword,
  secretOf,
  settle,
  type Person,
  type Reply,
  type TrustedBrowserHarness,
} from "./helpers/mfa-confiar-30-harness.js";
import { REVOKERS } from "./helpers/mfa-confiar-30-revogadores.js";

const connectionString = process.env.DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;

if (!connectionString) {
  test("B-MFA-CONFIAR-30 exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";
  process.env.CORS_ORIGIN = ORIGIN;

  let harnessPromise: Promise<TrustedBrowserHarness> | undefined;
  const harness = () => (harnessPromise ??= bootTrustedBrowserHarness(connectionString));
  after(async () => {
    if (harnessPromise) await (await harnessPromise).close();
  });

  const person = async (h: TrustedBrowserHarness, tag: string, options?: Parameters<TrustedBrowserHarness["newPerson"]>[1]) =>
    h.newPerson(await h.newTenant(tag), options);

  const successes = (h: TrustedBrowserHarness, who: Person) =>
    h.admin.auditLog.count({ where: { tenant_id: who.tenantId, actor_user_id: who.userId, action: "auth.login.success" } });

  const expireOf = (reply: Reply) => /Max-Age=(\d+)/i.exec(reply.setCookie[0] ?? "")?.[1];

  test("T0 — a suíte roda sem privilégio de contornar o RLS", async () => {
    const h = await harness();
    const [row] = await h.admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${h.role.roleName}`;
    assert.deepEqual(row, { rolsuper: false, rolbypassrls: false });
  });

  test("T1 — código certo e marcado: cookie com todos os atributos, só o resumo no banco, segredo fora do corpo", async () => {
    const h = await harness();
    const who = await person(h, "t1");
    const { cookie, reply } = await h.trust(who);
    const [header] = reply.setCookie;
    assert.match(header!, /^__Secure-ps-conf-[0-9a-f]{16}=[A-Za-z0-9_-]{43}; Max-Age=2592000; Path=\/api\/v1\/auth; Expires=[^;]+; HttpOnly; Secure; SameSite=Strict$/);
    assert.doesNotMatch(header!, /Domain/i);
    const rows = await h.trustedRows(who);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.token_hash.trim(), h.crypto.hashOpaqueValue(secretOf(cookie)), "no banco, só o resumo do segredo");
    assert.equal(rows[0]!.expires_at.getTime() - rows[0]!.created_at.getTime(), 30 * DAY);
    assert.equal(reply.text.includes(secretOf(cookie)), false, "o segredo só existe no cookie");
  });

  test("T2 — nova entrada com o cookie e a senha certa: entra sem código, renova, aparece nos acessos e audita uma entrada", async () => {
    const h = await harness();
    const who = await person(h, "t2");
    const { cookie } = await h.trust(who);
    const before = await successes(h, who);
    const reply = await h.login(who, { cookie });
    assertEntered(reply);
    assert.deepEqual(reply.setCookie, [], "usar não regrava o cookie: o prazo não muda");
    assert.equal(await successes(h, who), before + 1, "uma entrada, um registro");
    const [session] = await h.admin.authSession.findMany({
      where: { tenant_id: who.tenantId, user_id: who.userId, second_factor_method: "trusted_browser" },
    });
    assert.ok(session?.second_factor_at, "sem a data do segundo fator a renovação derrubaria a sessão");
    const { AccountSessionsService } = await import("../src/modules/account/account-sessions.js");
    const devices = await new AccountSessionsService(h.client).list({ tenantId: who.tenantId, userId: who.userId, sessionId: session.id } as never);
    assert.ok(devices.devices.some((device) => device.id === session.id), "a sessão aparece na lista de acessos");
    const renewed = await h.call("/refresh", { refreshToken: reply.body.data.refreshToken });
    assert.equal(renewed.status, 200, renewed.text);
  });

  test("T3 — cookie com senha errada: o mesmo 401 de hoje, e a tentativa conta", async () => {
    const h = await harness();
    const who = await person(h, "t3");
    const { cookie } = await h.trust(who);
    const without = await h.login(who, { password: "SenhaErrada000!" });
    const withCookie = await h.login(who, { password: "SenhaErrada000!", cookie });
    assert.equal(withCookie.status, 401);
    assert.deepEqual(withCookie.body, without.body, "o cookie não muda a resposta da senha errada");
    const credential = await h.admin.localAuthCredential.findFirstOrThrow({ where: { tenant_id: who.tenantId, user_id: who.userId } });
    assert.equal(credential.failed_attempts, 2);
    assert.equal((await h.trustedRows(who))[0]!.last_used_at, null, "a confiança nem foi olhada");
  });

  test("T4 — sem marcar, código errado, código de recuperação ou cadastro inicial: nenhum cookie e nenhuma confiança", async () => {
    const h = await harness();
    const who = await person(h, "t4");
    const plain = await h.verify(await h.challenge(who), await h.freshCode(who));
    assert.equal(plain.status, 200, plain.text);
    const text = await h.verify(await h.challenge(who), await h.freshCode(who), { trustBrowser: "true" });
    assert.equal(text.status, 200, text.text);
    const wrong = await h.verify(await h.challenge(who), "000000", { trustBrowser: true });
    assert.equal(wrong.status, 401);

    const enrollment = await h.admin.mfaEnrollment.findFirstOrThrow({ where: { tenant_id: who.tenantId, user_id: who.userId } });
    const recovery = randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase();
    await h.admin.mfaRecoveryCode.create({
      data: {
        tenant_id: who.tenantId, user_id: who.userId, enrollment_id: enrollment.id,
        code_hash: h.crypto.hashOpaqueValue(h.crypto.formatRecoveryCode(recovery)), created_by: who.userId, updated_by: who.userId,
      },
    });
    const recovered = await h.verify(await h.challenge(who), recovery, { trustBrowser: true });
    assert.equal(recovered.status, 200, recovered.text);

    const newcomer = await person(h, "t4n", { roleKey: "manager", enrolled: false });
    const asked = await h.login(newcomer);
    assert.equal(asked.body.error?.reason, "mfa_enrollment_required", asked.text);
    const challengeToken = asked.body.error.challenge_token as string;
    const started = await h.call("/mfa/challenge/enroll", { challengeToken });
    assert.ok(started.status < 300, started.text);
    const enrolled = await h.call("/mfa/challenge/confirm", {
      challengeToken, code: h.crypto.generateTotp(started.body.data.secret as string).code, trustBrowser: true,
    });
    assert.equal(enrolled.status, 200, enrolled.text);

    for (const reply of [plain, text, wrong, recovered, enrolled]) assert.deepEqual(reply.setCookie, []);
    assert.equal((await h.trustedRows(who)).length, 0);
    assert.equal((await h.trustedRows(newcomer)).length, 0);
  });

  test("T5 — 30 dias fixos: no dia 29 dispensa, aos 30 dias exatos pede o código, e usar não estica o prazo", async () => {
    const h = await harness();
    const who = await person(h, "t5");
    const { cookie } = await h.trust(who);
    const [row] = await h.trustedRows(who);
    const at = async (when: number) => {
      h.clock.now = () => new Date(when);
      try {
        return await h.login(who, { cookie });
      } finally {
        h.clock.now = undefined;
      }
    };
    assertEntered(await at(row!.created_at.getTime() + 29 * DAY));
    assertEntered(await at(row!.expires_at.getTime() - 1));
    assert.equal((await h.trustedRows(who))[0]!.expires_at.getTime(), row!.expires_at.getTime(), "usar não muda o vencimento");
    const expired = await at(row!.expires_at.getTime());
    assertAsksCode(expired, "no instante do vencimento a confiança já não vale");
    assert.equal(expireOf(expired), "0", "o navegador esquece o cookie vencido");
  });

  test("T6 — a confiança é da pessoa e da organização: nem o colega, nem outra organização, nem o RLS a mostram", async () => {
    const h = await harness();
    const { trustedBrowserCookieName } = await import("../src/modules/auth/services/trusted-browser-cookie.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const a = await person(h, "t6");
    const colleague = await h.newPerson(a.tenantId);
    const elsewhere = await person(h, "t6b", { email: a.email });
    await h.linkPeople(a, elsewhere);
    const { cookie } = await h.trust(a);
    for (const other of [colleague, elsewhere]) {
      assertAsksCode(await h.login(other, { cookie }), "o cookie de A não vale para outra pessoa ou organização");
      const disguised = `${trustedBrowserCookieName(other.tenantId, other.userId)}=${secretOf(cookie)}`;
      assertAsksCode(await h.login(other, { cookie: disguised }), "nem com o segredo de A sob o nome do outro");
    }
    const hidden = await withTenantRls(h.client, elsewhere.tenantId, (tx) => tx.trustedBrowser.count());
    assert.equal(hidden, 0, "outra organização não enxerga a linha");
    // Sem organização no contexto, o banco não mostra nada: zero linhas, ou a recusa do contexto vazio numa conexão já usada.
    const outside = await h.client.trustedBrowser.count().catch((error: unknown) => {
      assert.match(String((error as Error).message), /invalid input syntax for type uuid: ""/);
      return 0;
    });
    assert.equal(outside, 0, "sem organização no contexto, nada aparece");
    assertEntered(await h.login(a, { cookie }), "a de A continua valendo");
  });

  for (const revoker of REVOKERS) {
    test(`T7 — ${revoker.name}: a confiança cai com o motivo certo, mesmo sem nenhuma sessão aberta`, async () => {
      const h = await harness();
      const scene = await revoker.scene(h);
      const { cookie } = await h.trust(scene.target);
      await h.endAllSessions(scene.target);
      const run = await revoker.prepare(h, scene, { sessionsOpen: false });
      const result = await settle(run(h.client));
      if (revoker.rejectsWithoutSession) assert.equal(result.status, "rejected", "já encerrado continua 404");
      else assert.equal(result.status, "fulfilled", String((result as PromiseRejectedResult).reason));

      const rows = await h.trustedRows(scene.target);
      assert.equal(rows.length, 1);
      assert.ok(rows[0]!.revoked_at, "a linha tem de ficar revogada");
      assert.equal(rows[0]!.revoked_reason, revoker.reason);

      await revoker.restore?.(h, scene);
      const reply = await h.login(scene.target, { cookie, password: scene.password.current });
      if (revoker.asksCodeAfter) assertAsksCode(reply, "depois de cancelada, a entrada pede o código");
      assert.equal(
        await h.admin.authSession.count({
          where: { tenant_id: scene.target.tenantId, user_id: scene.target.userId, second_factor_method: "trusted_browser" },
        }),
        0,
        "nenhuma sessão nasce da confiança cancelada",
      );
      assert.ok((await h.trustedRows(scene.target))[0]!.revoked_at, "reativar não devolve a confiança");
    });
  }

  test("T7 — a troca de senha pelo gancho da identidade: quem grava a senha não cancela nada, o gancho cancela", async () => {
    const h = await harness();
    const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import("../src/modules/auth/index.js");
    const who = await person(h, "t7g");
    const { cookie } = await h.trust(who);
    const credentials = new LocalAuthCredentialService(new LocalAuthCredentialRepository(h.admin), {
      findByIdForTenant: (userId: string, tenantId: string) =>
        h.admin.user.findFirst({ where: { id: userId, tenant_id: tenantId }, select: { id: true, tenant_id: true, email: true } }),
    });
    const password = newPassword();
    await credentials.changePasswordWithIdentityHook(jwtFixtureActor(who.tenantId, who.userId, ["viewer"]), password, h.identityLinks);
    const [row] = await h.trustedRows(who);
    assert.ok(row!.revoked_at, "a linha tem de ficar revogada");
    assert.equal(row!.revoked_reason, "credential_changed");
    assertAsksCode(await h.login(who, { cookie, password }));
  });

  test("T7 — a recusa do gestor não mexe em confiança nenhuma; substituir no mesmo navegador cancela a anterior", async () => {
    const h = await harness();
    const { SessionAdminService } = await import("../src/modules/auth/services/session-admin.service.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const who = await person(h, "t7r");
    const actor = await h.newPerson(who.tenantId, { roleKey: "tenant_admin" });
    const first = await h.trust(who);
    const sessionId = await h.seedSession(who);
    const refusing = new SessionAdminService(
      (tenantId, work) => withTenantRls(h.client, tenantId, work),
      undefined,
      async () => ({ read: true, manage: false }),
    );
    await assert.rejects(refusing.revokeSession(jwtFixtureActor(who.tenantId, actor.userId), sessionId));
    assert.equal((await h.trustedRows(who))[0]!.revoked_at, null);

    const second = await h.trust(who, first.cookie);
    const rows = await h.trustedRows(who);
    assert.deepEqual(rows.map((row) => row.revoked_reason), ["replaced", null]);
    assertAsksCode(await h.login(who, { cookie: first.cookie }));
    assertEntered(await h.login(who, { cookie: second.cookie }));
  });

  test("T8 — cada defesa sozinha, com a revogação desfeita à mão", async () => {
    const h = await harness();
    const later = (row: { created_at: Date }) => new Date(row.created_at.getTime() + 1_000);
    const fresh = async (tag: string) => {
      const who = await person(h, tag);
      const { cookie } = await h.trust(who);
      return { who, cookie, row: (await h.trustedRows(who))[0]!, pair: { tenant_id: who.tenantId, user_id: who.userId } };
    };

    const enrolledLater = await fresh("t8a");
    await h.admin.mfaEnrollment.updateMany({ where: enrolledLater.pair, data: { verified_at: later(enrolledLater.row) } });
    assertAsksCode(await h.login(enrolledLater.who, { cookie: enrolledLater.cookie }), "cadastro refeito depois da confiança");

    // Tudo no passado: com a troca no futuro, quem recusaria seria a defesa irmã (a senha conferida neste pedido).
    const changedLater = await fresh("t8b");
    const ago = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
    await h.admin.mfaEnrollment.updateMany({ where: changedLater.pair, data: { verified_at: ago(4) } });
    await h.admin.trustedBrowser.updateMany({
      where: changedLater.pair, data: { created_at: ago(2), expires_at: new Date(ago(2).getTime() + 30 * DAY) },
    });
    await h.admin.localAuthCredential.updateMany({ where: changedLater.pair, data: { password_updated_at: ago(3) } });
    assertEntered(await h.login(changedLater.who, { cookie: changedLater.cookie }), "senha anterior à confiança");
    await h.admin.localAuthCredential.updateMany({ where: changedLater.pair, data: { password_updated_at: ago(1) } });
    assertAsksCode(await h.login(changedLater.who, { cookie: changedLater.cookie }), "senha trocada depois da confiança");

    const locked = await fresh("t8c");
    await h.admin.mfaEnrollment.updateMany({ where: locked.pair, data: { locked_until: new Date(Date.now() + 600_000) } });
    assertAsksCode(await h.login(locked.who, { cookie: locked.cookie }), "segundo fator bloqueado");

    // Sem cadastro ativo a rota nem chega aqui; a defesa é do próprio serviço.
    const inactive = await fresh("t8d");
    await h.admin.mfaEnrollment.updateMany({ where: inactive.pair, data: { status: "pending" } });
    const outcome = await h.security.openTrustedBrowserLogin(
      { tenantId: inactive.who.tenantId, userId: inactive.who.userId, secret: secretOf(inactive.cookie) },
      async () => assert.fail("não pode abrir a sessão"),
    );
    assert.deepEqual(outcome, { kind: "not_trusted" });
  });

  test("T8 — a senha trocada com o pedido já conferido: mesmo com a confiança posterior à troca, pede o código", async () => {
    const h = await harness();
    const { PrismaAccountSecurityRepository } = await import("../src/modules/auth/repositories/account-security.repository.js");
    const who = await person(h, "t8e");
    const { cookie } = await h.trust(who);
    const stop = barrier();
    const proto = PrismaAccountSecurityRepository.prototype;
    const original = proto.runSecondFactorUnit;
    proto.runSecondFactorUnit = async function (this: InstanceType<typeof PrismaAccountSecurityRepository>, ...args: any[]) {
      await stop.hold();
      return (original as any).apply(this, args);
    } as typeof original;
    let reply: Reply;
    try {
      const pending = h.login(who, { cookie });
      await Promise.race([stop.reached, pending.then(() => assert.fail("a entrada terminou antes da barreira"))]);
      await h.identityLinks.changeOwnPassword(jwtFixtureActor(who.tenantId, who.userId, ["viewer"]), {
        currentPassword: PASSWORD, newPassword: newPassword(),
      });
      const credential = await h.admin.localAuthCredential.findFirstOrThrow({ where: { tenant_id: who.tenantId, user_id: who.userId } });
      const createdAt = new Date(credential.password_updated_at!.getTime() + 1);
      await h.admin.trustedBrowser.updateMany({
        where: { tenant_id: who.tenantId, user_id: who.userId },
        data: { revoked_at: null, revoked_reason: null, created_at: createdAt, expires_at: new Date(createdAt.getTime() + 30 * DAY) },
      });
      stop.release();
      reply = await pending;
    } finally {
      stop.release();
      proto.runSecondFactorUnit = original;
    }
    assertAsksCode(reply, "a senha conferida neste pedido já não é a da conta");
    assert.equal((await h.liveSessions(who)).filter((row) => row.second_factor_method === "trusted_browser").length, 0);
  });

  test("T9 — sair e mudar de perfil não cancelam a confiança", async () => {
    const h = await harness();
    const who = await person(h, "t9");
    await h.admin.role.create({ data: { tenant_id: who.tenantId, key: "operator", name: "operator", scope: "tenant" } });
    const { cookie, reply } = await h.trust(who);
    const out = await h.call("/logout", { refreshToken: reply.body.data.refreshToken });
    assert.equal(out.status, 200, out.text);
    assertEntered(await h.login(who, { cookie }), "depois de sair");
    await h.core.updateUser({ tenantId: who.tenantId, userId: who.userId, roles: ["operator"] } as never);
    assertEntered(await h.login(who, { cookie }), "depois de mudar de perfil");
    assert.equal((await h.trustedRows(who))[0]!.revoked_at, null);
  });

  test("T10 — erro ao conferir a confiança: segue para o código, sem sessão, com o cookie mantido e só a classe no log", async () => {
    const h = await harness();
    const { PrismaAccountSecurityRepository } = await import("../src/modules/auth/repositories/account-security.repository.js");
    const proto = PrismaAccountSecurityRepository.prototype;
    for (const method of ["useTrustedBrowser", "recordTrustedLogin"] as const) {
      const who = await person(h, "t10");
      const { cookie } = await h.trust(who);
      await h.endAllSessions(who);
      const original = proto[method];
      const marker = `detalhe-interno-${randomUUID()}`;
      h.logs.length = 0;
      (proto as any)[method] = async function () { throw new Error(`${marker} ${cookie}`); };
      let reply: Reply;
      try {
        reply = await h.login(who, { cookie });
      } finally {
        (proto as any)[method] = original;
      }
      assertAsksCode(reply, `${method}: erro segue para o código`);
      assert.deepEqual(reply.setCookie, [], "erro do banco não apaga a confiança do navegador");
      assert.equal((await h.liveSessions(who)).length, 0);
      assert.equal((await h.trustedRows(who))[0]!.last_used_at, null, "nada ficou gravado");
      const output = h.logs.join("");
      assert.match(output, /"errorClass":"Error"/);
      assert.equal(output.includes(marker), false, "a mensagem do erro não vai ao log");
      assertEntered(await h.login(who, { cookie }), "passado o erro, a confiança volta a valer");
    }
  });

  test("T10 — o próprio banco recusa a consulta da confiança: a senha certa segue para o código, e o código abre a sessão", async () => {
    const h = await harness();
    const { PrismaAccountSecurityRepository } = await import("../src/modules/auth/repositories/account-security.repository.js");
    const { withTenantRls } = await import("../src/database/rls.js");
    const proto = PrismaAccountSecurityRepository.prototype;
    const who = await person(h, "t10b");
    const { cookie } = await h.trust(who);
    await h.endAllSessions(who);
    const original = proto.useTrustedBrowser;
    // Erro REAL do PostgreSQL (42P01) dentro da transação da confiança, que fica abortada.
    proto.useTrustedBrowser = async function (this: unknown, tenantId: string) {
      await withTenantRls((this as { client: typeof h.client }).client, tenantId, (tx) => tx.$queryRaw`SELECT 1 FROM tabela_ausente_mfa_30`);
      return assert.fail("o banco tinha de recusar");
    };
    try {
      const reply = await h.login(who, { cookie });
      assertAsksCode(reply, "erro do banco não recusa a senha certa nem dispensa o código");
      assert.deepEqual(reply.setCookie, []);
      assert.equal((await h.liveSessions(who)).length, 0);
      const finished = await h.verify(await h.challenge(who), await h.freshCode(who));
      assert.equal(finished.status, 200, finished.text);
      assert.equal((await h.liveSessions(who)).length, 1);
    } finally {
      proto.useTrustedBrowser = original;
    }
  });

  test("T10 — erro ao gravar a confiança nova: nenhuma sessão, nenhum cookie e o passe continua valendo", async () => {
    const h = await harness();
    const { PrismaAccountSecurityRepository } = await import("../src/modules/auth/repositories/account-security.repository.js");
    const proto = PrismaAccountSecurityRepository.prototype;
    const who = await person(h, "t10c");
    const challengeToken = await h.challenge(who);
    const code = await h.freshCode(who);
    const original = proto.createTrustedBrowser;
    proto.createTrustedBrowser = async function () { throw new Error("gravação recusada"); };
    let reply: Reply;
    try {
      reply = await h.verify(challengeToken, code, { trustBrowser: true });
    } finally {
      proto.createTrustedBrowser = original;
    }
    assert.ok(reply.status >= 500, `${reply.status} ${reply.text}`);
    assert.deepEqual(reply.setCookie, []);
    assert.equal((await h.liveSessions(who)).length, 0);
    const again = await h.verify(challengeToken, code, { trustBrowser: true });
    assert.equal(again.status, 200, again.text);
  });

  test("T11 — sem Origin ou de outra origem: não cria nem usa; na troca de organização o par vem do vínculo", async () => {
    const h = await harness();
    const { trustedBrowserCookieName } = await import("../src/modules/auth/services/trusted-browser-cookie.js");
    const a = await person(h, "t11a");
    const b = await person(h, "t11b", { email: a.email });
    await h.linkPeople(a, b);

    const refused: Array<Record<string, string>> = [{ origin: "" }, { origin: "https://outra.exemplo.test" }, { origin: `${ORIGIN}.mal.test` }];
    for (const headers of refused) {
      const reply = await h.call("/mfa/verify", { challengeToken: await h.challenge(a), code: await h.freshCode(a), trustBrowser: true }, headers);
      assert.equal(reply.status, 200, "a entrada com código continua");
      assert.deepEqual(reply.setCookie, [], "mas não cria confiança");
    }
    assert.equal((await h.trustedRows(a)).length, 0);

    const { cookie: cookieA, reply: entered } = await h.trust(a);
    const bearer = { authorization: `Bearer ${entered.body.data.accessToken as string}` };
    const askedB = await h.call("/active-tenant", { tenantId: b.tenantId }, { ...bearer, cookie: cookieA });
    assertAsksCode(askedB, "cada organização tem a sua confiança");
    const disguised = `${trustedBrowserCookieName(b.tenantId, b.userId)}=${secretOf(cookieA)}`;
    // Cada pedido novo substitui o passe anterior: vale o último.
    const askedAgain = await h.call("/active-tenant", { tenantId: b.tenantId }, { ...bearer, cookie: disguised });
    assertAsksCode(askedAgain);
    const trustedB = await h.verify(askedAgain.body.error.challenge_token as string, await h.freshCode(b), { trustBrowser: true });
    const cookieB = cookieOf(trustedB);

    for (const headers of refused) {
      assertAsksCode(await h.login(a, { cookie: cookieA, headers }), `entrada com origem ${JSON.stringify(headers)}`);
      assertAsksCode(await h.call("/active-tenant", { tenantId: b.tenantId }, { ...bearer, cookie: cookieB, ...headers }));
    }
    const switched = await h.call("/active-tenant", { tenantId: b.tenantId }, { ...bearer, cookie: `${cookieA}; ${cookieB}` });
    assertEntered(switched, "na própria tela, a troca dispensa o código");
    assert.equal((await h.trustedRows(b))[0]!.last_used_at !== null, true);
    const noBearer = await h.call("/active-tenant", { tenantId: b.tenantId }, { cookie: cookieB });
    assert.equal(noBearer.status, 401, "o cookie nunca autoriza sozinho");
  });

  test("T11 — no máximo dez por navegador, e pedido sem cookie nem marca segue como sempre", async () => {
    const h = await harness();
    const who = await person(h, "t11c");
    const names = Array.from({ length: 11 }, (_, index) => `__Secure-ps-conf-${index.toString(16).padStart(16, "0")}`);
    const jar = [...names.map((name) => `${name}=x`), "outro=1"].join("; ");
    const reply = await h.verify(await h.challenge(who), await h.freshCode(who), { trustBrowser: true }, { cookie: jar });
    assert.equal(reply.status, 200, reply.text);
    const cleared = reply.setCookie.filter((value) => /Max-Age=0/i.test(value)).map((value) => value.split("=")[0]);
    assert.deepEqual(cleared, names.slice(0, 2), "sobram nove antigos e o novo");

    const app = await person(h, "t11d");
    const asked = await h.login(app, { headers: { origin: "" } });
    assertAsksCode(asked, "aplicativo e página de campo");
    assert.deepEqual(asked.setCookie, []);
  });

  test("T13 — auditoria e log, no sucesso e no erro, sem segredo, resumo nem cookie", async () => {
    const h = await harness();
    h.logs.length = 0;
    const who = await person(h, "t13");
    const { cookie } = await h.trust(who);
    assertEntered(await h.login(who, { cookie }));
    assertAsksCode(await h.login(who, { cookie: `${cookie.split("=")[0]}=${"x".repeat(43)}` }));
    await h.login(who, { cookie, password: "SenhaErrada000!" });
    await h.security.requestPasswordRecovery(who.tenantId, who.email);
    await h.security.completePasswordRecovery(h.sent.at(-1)!, newPassword());

    const audit = await h.admin.auditLog.findMany({
      where: { tenant_id: who.tenantId, action: { startsWith: "auth.trusted_browser." } }, orderBy: { created_at: "asc" },
    });
    const [row] = await h.trustedRows(who);
    assert.deepEqual(
      audit.map(({ action, entity, entity_id, metadata }) => ({ action, entity, entity_id, metadata })),
      [
        { action: "auth.trusted_browser.created", entity: "trusted_browser", entity_id: row!.id, metadata: { expiresAt: row!.expires_at.toISOString() } },
        { action: "auth.trusted_browser.used", entity: "trusted_browser", entity_id: row!.id, metadata: {} },
        { action: "auth.trusted_browser.revoked", entity: "user", entity_id: who.userId, metadata: { reason: "credential_changed", count: 1 } },
      ],
    );
    const everything = await h.admin.auditLog.findMany({ where: { tenant_id: who.tenantId } });
    const output = h.logs.join("") + JSON.stringify(everything, (_key, value) => (typeof value === "bigint" ? String(value) : value));
    assert.ok(h.logs.length >= 4, "o log de produção registrou os pedidos");
    for (const forbidden of [secretOf(cookie), row!.token_hash.trim(), cookie.split("=")[0]!, "set-cookie", "\"cookie\""]) {
      assert.equal(output.toLowerCase().includes(forbidden.toLowerCase()), false, "nada da confiança vai ao log nem à auditoria");
    }
  });

  test("T14 — perfil obrigado entra sem código com a confiança; sem cadastro, continua obrigado a cadastrar", async () => {
    const h = await harness();
    const manager = await person(h, "t14", { roleKey: "manager" });
    const { cookie } = await h.trust(manager);
    assertEntered(await h.login(manager, { cookie }));
    await h.admin.mfaEnrollment.updateMany({ where: { tenant_id: manager.tenantId, user_id: manager.userId }, data: { status: "revoked" } });
    const reply = await h.login(manager, { cookie });
    assert.equal(reply.status, 401, reply.text);
    assert.equal(reply.body.error?.reason, "mfa_enrollment_required");
  });
}
