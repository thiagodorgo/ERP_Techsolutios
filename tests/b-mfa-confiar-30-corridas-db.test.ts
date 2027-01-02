// B-MFA-CONFIAR-30 — as corridas do plano: T12 (usar e criar contra cada revogador, nos dois sentidos de conclusão), T15
// (suspender e reativar) e T16 (troca de e-mail contra usar). A parada é sempre no mesmo ponto: criar, depois de gravar a
// confiança; usar, depois de prendê-la; o revogador, depois da última escrita, antes de confirmar. A espera do outro lado é
// lida em `pg_blocking_pids`, nunca pelo relógio.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  ORIGIN,
  assertAsksCode,
  assertEntered,
  barrier,
  bootTrustedBrowserHarness,
  pausedBeforeCommit,
  race,
  type Person,
  type Reply,
  type TrustedBrowserHarness,
} from "./helpers/mfa-confiar-30-harness.js";
import { REVOKERS, allowEmailRequester, emailChangeOn, type Revoker, type Scene } from "./helpers/mfa-confiar-30-revogadores.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-MFA-CONFIAR-30 · corridas exige DATABASE_URL e um PostgreSQL migrado", {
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

  type Step = "createTrustedBrowser" | "useTrustedBrowser" | "lockActivePairForTrust";

  async function pausing<T>(method: Step, when: "before" | "after", stop: ReturnType<typeof barrier>, work: () => Promise<T>): Promise<T> {
    const { PrismaAccountSecurityRepository } = await import("../src/modules/auth/repositories/account-security.repository.js");
    const proto = PrismaAccountSecurityRepository.prototype as any;
    const original = proto[method];
    proto[method] = async function (...args: unknown[]) {
      if (when === "before") await stop.hold();
      const result = await original.apply(this, args);
      if (when === "after") await stop.hold();
      return result;
    };
    try {
      return await work();
    } finally {
      proto[method] = original;
    }
  }

  const noDeadlock = (h: TrustedBrowserHarness, results: readonly PromiseSettledResult<unknown>[]) => {
    for (const result of results) {
      const reason = result.status === "rejected" ? (result.reason as Error & { cause?: unknown; code?: string }) : undefined;
      if (reason) assert.fail(`terminou com erro (${reason.code ?? reason.name}): ${/40P01|deadlock/i.test(String(reason.message)) ? "impasse" : reason.message}`);
    }
    assert.equal(h.logs.some((line) => line.includes("40P01")), false, "nenhum impasse no uso da confiança");
  };

  const openByTrust = async (h: TrustedBrowserHarness, who: Person) =>
    (await h.liveSessions(who)).filter((row) => row.second_factor_method === "trusted_browser").length;

  const aliveTrust = async (h: TrustedBrowserHarness, who: Person) => (await h.trustedRows(who)).filter((row) => row.revoked_at === null);

  type Operation = { readonly cookie: () => string; readonly fire: () => Promise<Reply> };

  // Usar: a pessoa já tem a confiança. Criar: já recebeu o passe e marca a caixa.
  async function operation(h: TrustedBrowserHarness, scene: Scene, kind: "usar" | "criar"): Promise<Operation> {
    if (kind === "usar") {
      const { cookie } = await h.trust(scene.target);
      await h.endAllSessions(scene.target);
      const { target } = scene;
      const password = scene.password.current;
      return { cookie: () => cookie, fire: () => h.login(target, { cookie, password }) };
    }
    const challengeToken = await h.challenge(scene.target);
    const code = await h.freshCode(scene.target);
    let cookie = "";
    return {
      cookie: () => cookie,
      async fire() {
        const reply = await h.verify(challengeToken, code, { trustBrowser: true });
        cookie = reply.setCookie[0]?.split(";")[0] ?? "";
        return reply;
      },
    };
  }

  // T15 — reativar não devolve nada: nem a confiança que já valia, nem a que estava nascendo ou em uso.
  async function assertNothingComesBack(h: TrustedBrowserHarness, revoker: Revoker, scene: Scene, cookie: string): Promise<void> {
    if (!revoker.restore) return;
    await revoker.restore(h, scene);
    assert.equal((await aliveTrust(h, scene.target)).length, 0, "a confiança continua revogada");
    if (cookie) assertAsksCode(await h.login(scene.target, { cookie, password: scene.password.current }), "reativado, pede o código");
  }

  for (const revoker of REVOKERS.filter((candidate) => candidate.races)) {
    for (const kind of ["usar", "criar"] as const) {
      const step: Step = kind === "usar" ? "useTrustedBrowser" : "createTrustedBrowser";

      test(`T12 — ${kind} primeiro, depois ${revoker.name}`, async () => {
        const h = await harness();
        const scene = await revoker.scene(h);
        const before = scene.target;
        const op = await operation(h, scene, kind);
        const run = await revoker.prepare(h, scene, { sessionsOpen: true });
        h.logs.length = 0;
        const stop = barrier();
        const { held, second } = await pausing(step, "after", stop, () => race(h, stop, op.fire, () => run(h.client)));
        noDeadlock(h, [held, second]);
        assertEntered((held as PromiseFulfilledResult<Reply>).value, `${kind} chegou primeiro e termina`);
        assert.equal((await aliveTrust(h, before)).length, 0, "a revogação alcança a confiança criada ou em uso");
        if (revoker.endsEverySession) {
          assert.equal((await h.liveSessions(before)).length, 0, "e a sessão que ela acabou de abrir");
        }
        await assertNothingComesBack(h, revoker, scene, op.cookie());
      });

      test(`T12 — ${revoker.name} primeiro, depois ${kind}`, async () => {
        const h = await harness();
        const scene = await revoker.scene(h);
        const before = scene.target;
        const op = await operation(h, scene, kind);
        const run = await revoker.prepare(h, scene, { sessionsOpen: true });
        h.logs.length = 0;
        const stop = barrier();
        const { held, second } = await race(h, stop, () => run(pausedBeforeCommit(h.client, stop)), op.fire);
        noDeadlock(h, [held, second]);
        const reply = (second as PromiseFulfilledResult<Reply>).value;
        if (kind === "usar") {
          assert.notEqual(reply.status, 200, "a confiança já cancelada não abre sessão");
          assert.equal((await aliveTrust(h, before)).length, 0);
          assert.equal(await openByTrust(h, before), 0);
        } else if (revoker.laterCreationAllowed) {
          // Entrada posterior, com código certo e a caixa marcada: ou entra inteira, ou não entra.
          assert.equal((await aliveTrust(h, before)).length, reply.status === 200 ? 1 : 0);
        } else {
          assert.notEqual(reply.status, 200, "o passe caiu com a revogação");
          assert.equal((await aliveTrust(h, before)).length, 0);
          assert.equal((await h.liveSessions(before)).length, 0);
        }
        assert.ok(reply.status < 500, `${reply.status} ${reply.text}`);
        await assertNothingComesBack(h, revoker, scene, op.cookie());
      });
    }
  }

  // A reautenticação do desvínculo já espera a família da senha e esconderia a trava da pessoa: aqui a criação começa DEPOIS dela.
  test("T12 — criar entre a senha conferida e a escrita do desvínculo: a revogação espera e alcança a confiança nova", async () => {
    const h = await harness();
    const { IdentityLinkService } = await import("../src/modules/auth/services/identity-link.service.js");
    const revoker = REVOKERS.find((candidate) => candidate.name === "desvínculo pedido pela pessoa")!;
    const scene = await revoker.scene(h);
    const op = await operation(h, scene, "criar");
    const run = await revoker.prepare(h, scene, { sessionsOpen: true });
    h.logs.length = 0;
    const checked = barrier();
    const stop = barrier();
    const proto = IdentityLinkService.prototype as any;
    const original = proto.reauthenticate;
    proto.reauthenticate = async function (...args: unknown[]) {
      await original.apply(this, args);
      await checked.hold();
    };
    try {
      const unlinking = run(h.client);
      await Promise.race([checked.reached, unlinking.then(() => assert.fail("o desvínculo terminou antes da barreira"))]);
      const { held, second, waited } = await pausing("createTrustedBrowser", "after", stop, () => race(h, stop, op.fire, () => {
        checked.release();
        return unlinking;
      }));
      noDeadlock(h, [held, second]);
      assertEntered((held as PromiseFulfilledResult<Reply>).value);
      assert.equal((await aliveTrust(h, scene.target)).length, 0, "a confiança recém-criada também cai");
      assert.equal((await h.liveSessions(scene.target)).length, 0, "e a sessão dela");
      assert.equal(waited, true, "o desvínculo tem de esperar a criação");
    } finally {
      checked.release();
      proto.reauthenticate = original;
    }
  });

  for (const act of ["pedir", "cancelar"] as const) {
    const emailScene = async (h: TrustedBrowserHarness, stop: ReturnType<typeof barrier> | undefined) => {
      await allowEmailRequester();
      const { revalidateRequester } = await import("../src/modules/auth/repositories/revalidated-requester.js");
      const { resetAuthoritySource } = await import("../src/modules/auth/repositories/email-change.repository.js");
      const tenantId = await h.newTenant("t16");
      const admin = await h.newPerson(tenantId, { roleKey: "tenant_admin" });
      const who = await h.newPerson(tenantId);
      const { cookie } = await h.trust(who);
      // A autorização de produção, com a parada entre prender organização e pessoa e chegar à família.
      const service = await emailChangeOn(h.client, [], h.rootSecret, async (tx, tenant, user, actor) => {
        const checked = await revalidateRequester(tx, tenant, user, actor);
        await stop?.hold();
        await resetAuthoritySource.assertMayResetTargetPassword(tx, checked);
      });
      const run = (): Promise<unknown> => act === "pedir"
        ? service.request({ tenantId, userId: who.userId, actorUserId: admin.userId, newEmail: `t16-${who.email}` })
        : service.cancel(tenantId, who.userId, admin.userId);
      return { run, use: () => h.login(who, { cookie }) };
    };

    test(`T16 — ${act} a troca de e-mail primeiro, depois usar: as duas terminam, sem impasse`, async () => {
      const h = await harness();
      const stop = barrier();
      const { run, use } = await emailScene(h, stop);
      h.logs.length = 0;
      const { held, second } = await race(h, stop, run, use);
      noDeadlock(h, [held, second]);
      assertEntered((second as PromiseFulfilledResult<Reply>).value);
    });

    test(`T16 — usar primeiro, depois ${act} a troca de e-mail: as duas terminam, sem impasse`, async () => {
      const h = await harness();
      const stop = barrier();
      const { run, use } = await emailScene(h, undefined);
      h.logs.length = 0;
      const { held, second } = await pausing("lockActivePairForTrust", "before", stop, () => race(h, stop, use, run));
      noDeadlock(h, [held, second]);
      assertEntered((held as PromiseFulfilledResult<Reply>).value);
    });
  }
}
