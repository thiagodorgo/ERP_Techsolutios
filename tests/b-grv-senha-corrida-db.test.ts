// B-GRV-SENHA-CORRIDA — corridas da recuperação de senha no PostgreSQL, com o app REAL no papel efêmero NOSUPERUSER
// NOBYPASSRLS (arnês `bapporg2s_familia-helper.ts`). Cada cenário roda N = 10 vezes.
//   C1 · pedidos simultâneos da mesma pessoa: sobra EXATAMENTE um link válido, entre os entregues.
//   C2 · etapa de 2º fator em andamento quando a senha é recuperada, trocada ou redefinida: nenhuma sessão sobrevive.
// A barreira do C2 é uma trava do banco ou um método parado do repositório; o relógio só aborta um arnês preso.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { bearer, call, desmontarArnes, login, montarArnes, novaFamilia, redefinir, trocarSenha, type Arnes, type Familia } from "./bapporg2s_familia-helper.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRV-SENHA-CORRIDA · banco real exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrações para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const N = 10;
  const NEW_PASSWORD = "SenhaNova!2026-Cor-Aa";
  type Pair = { readonly tenantId: string; readonly userId: string };

  let harnessPromise: Promise<Arnes> | undefined;
  const harness = (): Promise<Arnes> => (harnessPromise ??= montarArnes(connectionString));

  after(async () => {
    const h = harnessPromise ? await harnessPromise.catch(() => undefined) : undefined;
    if (h) await desmontarArnes(h);
  });

  async function modules() {
    const [service, repository, env, candidates, crypto, delivery] = await Promise.all([
      import("../src/modules/auth/services/account-security.service.js"),
      import("../src/modules/auth/repositories/account-security.repository.js"),
      import("../src/config/env.js"),
      import("../src/modules/auth/repositories/login-candidates.repository.js"),
      import("../src/modules/auth/services/account-security.crypto.js"),
      import("../src/modules/auth/services/email-account-security-delivery.js"),
    ]);
    return { ...service, ...repository, ...env, ...candidates, ...crypto, ...delivery };
  }

  const pairsOf = (f: Familia): Pair[] => f.orgs.map((org) => ({ tenantId: org.tenantId, userId: org.userId }));
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  // ── C1 ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  async function recoveryApp() {
    const h = await harness();
    const m = await modules();
    const sent: string[] = [];
    let pending = 0;
    const delivery = new m.EmailAccountSecurityDelivery({
      sender: {
        enabled: true,
        send: async (mail: { text: string }) => {
          await pause(20);
          sent.push(decodeURIComponent(/#t=([^\s]+)/.exec(mail.text)![1]!));
        },
      } as never,
      linkBaseUrl: "https://erp.example.test",
      bucketSecret: m.getAccountSecurityRootSecret(),
      logger: { warn: () => undefined },
    });
    const service = new m.AccountSecurityService(
      new m.PrismaAccountSecurityRepository(h.role.client), delivery, m.getAccountSecurityRootSecret(),
    );
    // O trabalho do pedido roda depois da resposta: conta quantos ainda estão em voo.
    const tracked = <A extends unknown[]>(work: (...args: A) => Promise<void>) => async (...args: A): Promise<void> => {
      pending += 1;
      try { await work(...args); } finally { pending -= 1; }
    };
    const list = async (email: string) =>
      (await m.listLoginCandidatesViaFunction(h.admin, email)).map((row) => ({ tenantId: row.tenant_id, userId: row.user_id }));
    const facade = {
      isDeliveryAvailable: () => service.isDeliveryAvailable(),
      requestPasswordRecovery: tracked(service.requestPasswordRecovery.bind(service)),
      requestPasswordRecoveryByEmail: tracked(service.requestPasswordRecoveryByEmail.bind(service)),
    };
    const [{ default: express }, { createAuthRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/auth/routes/auth.routes.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", createAuthRouter({
      getAccountSecurityService: async () => facade as never,
      getCoreSaasService: async () => ({ listLoginCandidates: list }) as never,
    }));
    const server: Server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth/password-recovery/request`;
    return {
      h, m, sent,
      request: async (body: unknown) => {
        const response = await fetch(url, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
        });
        return `${response.status} ${await response.text()}`;
      },
      idle: async () => {
        for (let i = 0; i < 800 && pending > 0; i += 1) await pause(10);
        assert.equal(pending, 0, "arnês: o trabalho em segundo plano terminou");
      },
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  // Válido = entregue e ainda aberto no banco, olhado sem gastar o link.
  async function openLinks(app: Awaited<ReturnType<typeof recoveryApp>>): Promise<string[]> {
    const rows = await app.h.admin.passwordRecoveryChallenge.findMany({
      where: { token_hash: { in: app.sent.map((token) => app.m.hashOpaqueValue(token)) }, used_at: null, revoked_at: null },
      select: { token_hash: true },
    });
    return app.sent.filter((token) => rows.some((row) => row.token_hash === app.m.hashOpaqueValue(token)));
  }

  for (const [name, pairs, bodyOf] of [
    ["só com o e-mail, uma conta", 1, (f: Familia) => ({ email: f.email })],
    ["só com o e-mail, duas contas irmãs", 2, (f: Familia) => ({ email: f.email })],
    ["cada pedido por uma conta irmã", 2, (f: Familia, i: number) => ({ email: f.email, tenantId: f.orgs[i % 2]!.tenantId })],
  ] as const) {
    test(`C1 · 5 pedidos simultâneos (${name}): sobra exatamente um link válido, ${N} de ${N}`, async () => {
      const valid: number[] = [];
      for (let n = 0; n < N; n += 1) {
        const app = await recoveryApp();
        try {
          const f = await novaFamilia(app.h, `cor1${pairs}${n}`, { pairs });
          const answers = await Promise.all(Array.from({ length: 5 }, (_, i) => app.request(bodyOf(f, i))));
          await app.idle();
          assert.equal(app.sent.length, 3, "o limite por pessoa continua em 3 envios");
          const links = await openLinks(app);
          valid.push(links.length);
          if (links.length === 1) {
            const done = await call(app.h, "/api/v1/auth/password-recovery/complete", { method: "POST", body: { token: links[0], password: NEW_PASSWORD } });
            assert.equal(done.status, 200, "o link que sobrou troca a senha");
          }
          if (n === 0) {
            // A resposta pública é a mesma exista ou não a conta (o balde por endereço já foi gasto acima: outro app).
            const other = await recoveryApp();
            try {
              const absent = await other.request({ email: `ninguem-${Date.now()}@example.com` });
              assert.deepEqual([...new Set([...answers, absent])].length, 1, "uma forma só de resposta");
              assert.equal(other.sent.length, 0);
            } finally { await other.close(); }
          }
        } finally { await app.close(); }
      }
      assert.deepEqual(valid, Array<number>(N).fill(1));
    });
  }

  // ── C2 ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  type Mode = "verify" | "enroll";
  type Change = "recuperada" | "trocada" | "redefinida" | "convite";
  // Onde a etapa fica parada: já com o código conferido e antes de gravar, ou no nascimento da sessão.
  type Gate = "gravar" | "sessão";

  async function secondFactorRun(mode: Mode, change: Change, gateAt: Gate, tag: string) {
    const h = await harness();
    const m = await modules();
    const sent: string[] = [];
    const deliver = async (input: { token: string }) => void sent.push(input.token);
    const service = new m.AccountSecurityService(
      new m.PrismaAccountSecurityRepository(h.role.client),
      { isAvailable: () => true, deliverInvitation: deliver, deliverPasswordRecovery: deliver },
      m.getAccountSecurityRootSecret(),
    );
    const f = await novaFamilia(h, tag, { pairs: 2 });
    const [a, b] = pairsOf(f) as [Pair, Pair];
    // A troca é feita pelo par A; a etapa é do par B.
    let access = "";
    if (change === "trocada") {
      const entered = await login(h, a.tenantId, f.email, f.password);
      assert.equal(entered.status, 200);
      access = entered.body.data.accessToken;
    }

    const enrollment = await service.startMfaEnrollment({ ...b, email: f.email });
    if (mode === "verify") await service.confirmMfaEnrollment({ ...b, code: m.generateTotp(enrollment.secret).code });
    const issued = await service.issueLoginChallenge({ ...b, purpose: mode, origin: "login" });
    await pause(20);
    if (change === "recuperada") await service.requestPasswordRecovery(a.tenantId, f.email);
    if (change === "convite") {
      // O convite só conclui enquanto a senha da pessoa é provisória.
      await h.admin.localAuthCredential.updateMany({
        where: { OR: [a, b].map((pair) => ({ tenant_id: pair.tenantId, user_id: pair.userId })) },
        data: { must_change_password: true },
      });
      await service.issueInvitation(a.tenantId, a.userId, a.userId);
    }

    const { AuthSessionService } = await import("../src/modules/auth/services/auth-session.service.js");
    const proto = (gateAt === "sessão" ? AuthSessionService.prototype : m.PrismaAccountSecurityRepository.prototype) as any;
    const method = gateAt === "sessão" ? "createSession" : mode === "verify" ? "consumeLoginChallenge" : "activateEnrollment";
    const original = proto[method];
    let reached!: () => void;
    const atGate = new Promise<void>((resolve) => { reached = resolve; });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let armed = true;
    proto[method] = async function gated(this: unknown, ...args: unknown[]) {
      if (armed) { armed = false; reached(); await gate; }
      return original.apply(this, args);
    };
    try {
      const code = m.generateTotp(enrollment.secret, mode === "verify" ? new Date(Date.now() + 30_000) : new Date()).code;
      const step = call(h, mode === "verify" ? "/api/v1/auth/mfa/verify" : "/api/v1/auth/mfa/challenge/confirm", {
        method: "POST", body: { challengeToken: issued.challengeToken, code },
      });
      await Promise.race([atGate, step.then((r) => assert.fail(`arnês: a etapa respondeu ${r.status} antes da barreira`))]);

      let changed = false;
      let waiting = false;
      const changing: Promise<unknown> = (
        change === "recuperada" ? service.completePasswordRecovery(sent.at(-1)!, NEW_PASSWORD)
          : change === "convite" ? service.acceptInvitation(sent.at(-1)!, NEW_PASSWORD)
            : change === "trocada" ? trocarSenha(h, access, f.password, NEW_PASSWORD).then((r) => assert.equal(r.status, 200, JSON.stringify(r.body)))
              : redefinir(h, a.tenantId, a.userId).then((r) => assert.equal(r.status, 200, JSON.stringify(r.body)))
      ).finally(() => { changed = true; });
      changing.catch(() => undefined);
      // Solta a etapa SÓ quando a troca terminou ou está parada numa trava do banco. Soltar por relógio, com a máquina
      // lenta, deixaria a sessão nascer antes da troca e o teste passaria sem medir a corrida.
      for (const deadline = Date.now() + 20_000; !changed && !waiting;) {
        assert.ok(Date.now() < deadline, "arnês: a troca não terminou nem parou na trava em 20 s");
        const [row] = await h.admin.$queryRaw<Array<{ total: number }>>`
          SELECT count(*)::int AS total FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'
        `;
        waiting = row!.total > 0;
        if (!waiting) await pause(10);
      }
      open();
      const [response] = await Promise.all([step, changing]);
      const alive = await h.admin.authSession.count({
        where: { tenant_id: b.tenantId, user_id: b.userId, revoked_at: null },
      });
      return { status: response.status, alive };
    } finally {
      open();
      proto[method] = original;
    }
  }

  for (const [mode, change, gateAt] of [
    ["verify", "recuperada", "gravar"],
    ["verify", "recuperada", "sessão"],
    ["enroll", "recuperada", "gravar"],
    ["enroll", "recuperada", "sessão"],
    ["verify", "trocada", "gravar"],
    ["verify", "trocada", "sessão"],
    ["verify", "redefinida", "gravar"],
    ["verify", "redefinida", "sessão"],
    ["verify", "convite", "gravar"],
    ["verify", "convite", "sessão"],
  ] as const) {
    test(`C2 · 2º fator (${mode}) parado antes de ${gateAt}, senha ${change}: nenhuma sessão sobrevive, ${N} de ${N}`, async () => {
      const alive: number[] = [];
      const statuses: number[] = [];
      for (let n = 0; n < N; n += 1) {
        const run = await secondFactorRun(mode, change, gateAt, `cor2${n}`);
        alive.push(run.alive);
        statuses.push(run.status);
      }
      assert.deepEqual(alive, Array<number>(N).fill(0), `respostas da etapa: ${statuses.join(",")}`);
    });
  }

  test("C2 · sem troca de senha, a etapa abre a sessão normalmente e ela serve", async () => {
    const h = await harness();
    const m = await modules();
    const service = new m.AccountSecurityService(
      new m.PrismaAccountSecurityRepository(h.role.client),
      { isAvailable: () => false, deliverInvitation: async () => undefined, deliverPasswordRecovery: async () => undefined },
      m.getAccountSecurityRootSecret(),
    );
    const f = await novaFamilia(h, "cor3", { pairs: 1 });
    const [a] = pairsOf(f) as [Pair];
    const enrollment = await service.startMfaEnrollment({ ...a, email: f.email });
    const issued = await service.issueLoginChallenge({ ...a, purpose: "enroll", origin: "login" });
    const response = await call(h, "/api/v1/auth/mfa/challenge/confirm", {
      method: "POST", body: { challengeToken: issued.challengeToken, code: m.generateTotp(enrollment.secret).code },
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const session = await h.admin.authSession.findFirstOrThrow({ where: { id: response.body.data.sessionId } });
    assert.equal(session.revoked_at, null);
    assert.equal(session.second_factor_method, "enrollment");
    const renewed = await call(h, "/api/v1/auth/refresh", {
      method: "POST", headers: bearer(response.body.data.accessToken), body: { refreshToken: response.body.data.refreshToken },
    });
    assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
  });
}
