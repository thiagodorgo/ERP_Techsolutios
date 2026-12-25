// B-GRV-RECUPERACAO-SENHA — as cinco proteções da recuperação de senha no PostgreSQL, com o app REAL no papel efêmero
// NOSUPERUSER NOBYPASSRLS (arnês `bapporg2s_familia-helper.ts`). Os links saem do `AccountSecurityService` REAL com
// entrega de memória (ou com a entrega por e-mail REAL e remetente falso, no limite). Critérios G1–G5 como no arquivo
// sem banco (`b-grv-recuperacao-senha.test.ts`).
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { call, desmontarArnes, montarArnes, novaFamilia, type Arnes, type Familia } from "./bapporg2s_familia-helper.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRV-RECUPERACAO-SENHA · banco real exige DATABASE_URL e um PostgreSQL migrado", {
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
    if (h) await desmontarArnes(h);
  });

  type Pair = { readonly tenantId: string; readonly userId: string };
  type Sent = Pair & { readonly email: string; readonly token: string };
  const NEW_PASSWORD = "SenhaNova!2026-Grv-Aa";

  async function modules() {
    const [service, repository, env, candidates, crypto, password, delivery] = await Promise.all([
      import("../src/modules/auth/services/account-security.service.js"),
      import("../src/modules/auth/repositories/account-security.repository.js"),
      import("../src/config/env.js"),
      import("../src/modules/auth/repositories/login-candidates.repository.js"),
      import("../src/modules/auth/services/account-security.crypto.js"),
      import("../src/modules/auth/services/password.service.js"),
      import("../src/modules/auth/services/email-account-security-delivery.js"),
    ]);
    return { ...service, ...repository, ...env, ...candidates, ...crypto, ...password, ...delivery };
  }

  async function setup(options: { delivery?: any; hasher?: any; clock?: () => Date } = {}) {
    const h = await harness();
    const m = await modules();
    const sent: Sent[] = [];
    const delivery = options.delivery ?? {
      isAvailable: () => true,
      deliverInvitation: async () => undefined,
      deliverPasswordRecovery: async (input: Sent) => { sent.push(input); },
    };
    const service = new m.AccountSecurityService(
      new m.PrismaAccountSecurityRepository(h.role.client),
      delivery,
      m.getAccountSecurityRootSecret(),
      options.clock,
      undefined,
      options.hasher,
    );
    const listCandidates = async (email: string): Promise<Pair[]> =>
      (await m.listLoginCandidatesViaFunction(h.admin, email)).map((row) => ({ tenantId: row.tenant_id, userId: row.user_id }));
    return { h, m, service, sent, listCandidates };
  }

  const pairsOf = (f: Familia): Pair[] => f.orgs.map((org) => ({ tenantId: org.tenantId, userId: org.userId }));
  const complete = (h: Arnes, token: string) =>
    call(h, "/api/v1/auth/password-recovery/complete", { method: "POST", body: { token, password: NEW_PASSWORD } });

  test("G1 · concluir a recuperação encerra as etapas de 2º fator (verificação e cadastro) na família inteira", async () => {
    const s = await setup();
    const f = await novaFamilia(s.h, "grv1", { pairs: 2 });
    const [a, b] = pairsOf(f) as [Pair, Pair];

    const mfa = await s.service.startMfaEnrollment({ ...b, email: f.email });
    await s.service.confirmMfaEnrollment({ ...b, code: s.m.generateTotp(mfa.secret).code });

    const verify = await s.service.issueLoginChallenge({ ...b, purpose: "verify", origin: "login" });
    const enroll = await s.service.issueLoginChallenge({ ...a, purpose: "enroll", origin: "login" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    await s.service.requestPasswordRecovery(a.tenantId, f.email);
    assert.equal((await complete(s.h, s.sent[0]!.token)).status, 200);

    const verified = await call(s.h, "/api/v1/auth/mfa/verify", {
      method: "POST",
      body: { challengeToken: verify.challengeToken, code: s.m.generateTotp(mfa.secret, new Date(Date.now() + 30_000)).code },
    });
    assert.equal(verified.status, 401, "a etapa de verificação aberta antes da troca não abre sessão");
    const enrolled = await call(s.h, "/api/v1/auth/mfa/challenge/enroll", { method: "POST", body: { challengeToken: enroll.challengeToken } });
    assert.equal(enrolled.status, 401, "a etapa de cadastro aberta antes da troca não entrega segredo");
  });

  test("G2 · pedido novo invalida o link da irmã; concluir invalida o que sobrar pendente", async () => {
    const s = await setup();
    const f = await novaFamilia(s.h, "grv2", { pairs: 2 });
    const [a, b] = pairsOf(f) as [Pair, Pair];

    await s.service.requestPasswordRecovery(a.tenantId, f.email);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await s.service.requestPasswordRecovery(b.tenantId, f.email);
    assert.equal((await complete(s.h, s.sent[0]!.token)).status, 400, "o link antigo de A não vale depois do pedido em B");

    // Link de A ainda vivo ao concluir o de B (nascido antes desta proteção, ou de pedido simultâneo).
    const root = s.m.getAccountSecurityRootSecret();
    const sibling = s.m.sealActionToken(a.tenantId, f.email, root, Date.now());
    await s.h.admin.passwordRecoveryChallenge.updateMany({
      where: { tenant_id: a.tenantId, user_id: a.userId, used_at: null, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    await s.h.admin.passwordRecoveryChallenge.create({
      data: { tenant_id: a.tenantId, user_id: a.userId, token_hash: s.m.hashOpaqueValue(sibling), expires_at: new Date(Date.now() + 600_000) },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await complete(s.h, s.sent[1]!.token)).status, 200);
    assert.equal((await complete(s.h, sibling)).status, 400, "o link da irmã morre com a conclusão");
  });

  test("G3 · o limite vale por pessoa: barrado numa conta, não sai pela irmã", async () => {
    const sends: string[] = [];
    const m = await modules();
    let time = Date.now();
    const email = new m.EmailAccountSecurityDelivery({
      sender: { enabled: true, send: async (mail: { to: string }) => { sends.push(mail.to); } } as never,
      linkBaseUrl: "https://erp.example.test",
      bucketSecret: m.getAccountSecurityRootSecret(),
      logger: { warn: () => undefined },
      clock: () => time,
    });
    const s = await setup({ delivery: email });
    const f = await novaFamilia(s.h, "grv3", { pairs: 2 });
    for (let i = 0; i < 4; i += 1) {
      time += 1_000;
      await s.service.requestPasswordRecoveryByEmail(f.email, s.listCandidates);
    }
    assert.equal(sends.length, 3, "o 4º pedido não sai pela conta irmã");
    for (const pair of pairsOf(f)) await s.service.requestPasswordRecovery(pair.tenantId, f.email);
    assert.equal(sends.length, 3, "nem pelo pedido com a organização de qualquer uma delas");
  });

  async function startApp(service: any, listCandidates: (email: string) => Promise<Pair[]>) {
    const [{ default: express }, { createAuthRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/auth/routes/auth.routes.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", createAuthRouter({
      getAccountSecurityService: async () => service,
      getCoreSaasService: async () => ({
        listLoginCandidates: async (email: string) =>
          (await listCandidates(email)).map((pair) => ({ tenantId: pair.tenantId, userId: pair.userId })),
      }) as never,
    }));
    const server: Server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth`;
    return {
      post: async (path: string, body: unknown) => (await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      })).status,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  test("G4 · a resposta sai antes da gravação e do envio, e a falha de envio fica auditada", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { EmailDeliveryError } = await import("../src/infra/email/transactional-email.js");
    const sends: Sent[] = [];
    const s = await setup({
      delivery: {
        isAvailable: () => true,
        deliverInvitation: async () => undefined,
        deliverPasswordRecovery: async (input: Sent) => { sends.push(input); throw new EmailDeliveryError("unknown"); },
      },
    });
    const f = await novaFamilia(s.h, "grv4", { pairs: 1 });
    const [a] = pairsOf(f) as [Pair];
    const app = await startApp(s.service, async (email) => { await gate; return s.listCandidates(email); });
    const challenges = () => s.h.admin.passwordRecoveryChallenge.count({ where: { tenant_id: a.tenantId, user_id: a.userId } });
    const audits = () => s.h.admin.auditLog.count({ where: { tenant_id: a.tenantId, action: "auth.email.delivery_failed" } });
    try {
      assert.equal(await app.post("/password-recovery/request", { email: f.email }), 202);
      assert.equal(await challenges(), 0, "nada gravado quando a resposta chegou");
      assert.equal(sends.length, 0, "nada enviado quando a resposta chegou");
      release();
      for (let i = 0; i < 400 && (await audits()) === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(await audits(), 1);
      assert.equal(await challenges(), 1);
    } finally {
      release();
      await app.close();
    }
  });

  test("G5 · link vencido ou usado é recusado antes do cálculo da senha; /complete tem limite por endereço", async () => {
    let offset = 0;
    let hashes = 0;
    const m = await modules();
    const s = await setup({
      clock: () => new Date(Date.now() + offset),
      hasher: async (password: string) => { hashes += 1; return m.hashPassword(password); },
    });
    const f = await novaFamilia(s.h, "grv5", { pairs: 1 });
    const [a] = pairsOf(f) as [Pair];
    const app = await startApp(s.service, s.listCandidates);
    const post = (token: string) => app.post("/password-recovery/complete", { token, password: NEW_PASSWORD });
    try {
      await s.service.requestPasswordRecovery(a.tenantId, f.email);
      offset = 31 * 60 * 1000;
      assert.equal(await post(s.sent[0]!.token), 400);
      assert.equal(hashes, 0, "vencido: nenhum cálculo");

      offset = 0;
      await s.service.requestPasswordRecovery(a.tenantId, f.email);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(await post(s.sent[1]!.token), 200);
      assert.equal(await post(s.sent[1]!.token), 400);
      assert.equal(hashes, 1, "usado: nenhum cálculo novo");

      const statuses: number[] = [];
      for (let i = 0; i < 18; i += 1) statuses.push(await post("a.b.c"));
      assert.deepEqual(statuses, [...Array<number>(17).fill(400), 429], "a 21ª tentativa do mesmo endereço é barrada");
    } finally {
      await app.close();
    }
  });
}
