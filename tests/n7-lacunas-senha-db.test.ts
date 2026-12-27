import assert from "node:assert/strict";
import test, { after } from "node:test";
import { call, desmontarArnes, login, montarArnes, novaFamilia, trocarSenha, type Arnes } from "./bapporg2s_familia-helper.js";
import { waitForRoleSessionBlockedBy } from "./helpers/pg-barrier.js";
import { administradorDe } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";
let harnessPromise: Promise<Arnes> | undefined;
const harness = () => { assert.ok(connectionString, "DATABASE_URL é necessário"); return harnessPromise ??= montarArnes(connectionString); };
after(async () => { if (harnessPromise) await desmontarArnes(await harnessPromise); });

async function verificarEspera(h: Arnes, identityId: string, executar: () => Promise<{ status: number; body: unknown }>) {
  const { acquireNamedLockExclusive } = await import("../src/database/financial-period-lock.js");
  let liberar!: () => void;
  let pronto!: (pid: number) => void;
  const liberacao = new Promise<void>((resolve) => { liberar = resolve; });
  const barreira = new Promise<number>((resolve) => { pronto = resolve; });
  const holding = h.admin.$transaction(async (tx) => {
    await acquireNamedLockExclusive(tx, `password_family:identity:${identityId}`);
    const [row] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    pronto(row!.pid);
    await liberacao;
  }, { timeout: 60_000 });
  const pid = await Promise.race([barreira, holding.then(() => { throw new Error("transação da barreira terminou antes de tomar a trava"); })]);
  const operacao = executar();
  // A operação pode falhar antes de a sonda observar a espera; evite rejeição sem observador.
  void operacao.catch(() => undefined);
  try {
    await waitForRoleSessionBlockedBy(h.admin, { roleName: h.role.roleName, blockedByPid: pid, locktypes: ["advisory"], label: "trava da família" });
  } finally {
    liberar();
    await holding;
  }
  const response = await operacao;
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

test("troca de senha espera a trava da família", { timeout: 120_000 }, async () => {
  const h = await harness();
  const f = await novaFamilia(h, "n7-troca", { pairs: 2 });
  const org = f.orgs[0]!;
  const sessao = await login(h, org.tenantId, f.email, f.password);
  assert.equal(sessao.status, 200, JSON.stringify(sessao.body));
  const token = String(sessao.body.data.access_token ?? sessao.body.data.accessToken);
  await verificarEspera(h, f.identityId, () => trocarSenha(h, token, f.password, "SenhaNova!2026-N7-Aa"));
});

test("redefinição administrativa espera a trava da família", { timeout: 120_000 }, async () => {
  const h = await harness();
  const f = await novaFamilia(h, "n7-admin", { pairs: 2 });
  const org = f.orgs[0]!;
  const admin = await administradorDe(h, org.tenantId);
  await verificarEspera(h, f.identityId, () => call(h, `/api/v1/auth/users/${org.userId}/reset-password`, { method: "POST", headers: admin.headers, body: {} }));
});

test("redefinição por link espera a trava da família", { timeout: 120_000 }, async () => {
  const h = await harness();
  const f = await novaFamilia(h, "n7-link", { pairs: 2 });
  const org = f.orgs[0]!;
  const [{ AccountSecurityService }, { PrismaAccountSecurityRepository }, { getAccountSecurityRootSecret }] = await Promise.all([
    import("../src/modules/auth/services/account-security.service.js"),
    import("../src/modules/auth/repositories/account-security.repository.js"),
    import("../src/config/env.js"),
  ]);
  const sent: Array<{ token: string }> = [];
  const service = new AccountSecurityService(new PrismaAccountSecurityRepository(h.role.client), {
    isAvailable: () => true,
    deliverInvitation: async () => undefined,
    deliverPasswordRecovery: async (input) => { sent.push(input); },
  }, getAccountSecurityRootSecret());
  await service.requestPasswordRecovery(org.tenantId, f.email);
  assert.equal(sent.length, 1);
  await verificarEspera(h, f.identityId, () => call(h, "/api/v1/auth/password-recovery/complete", { method: "POST", body: { token: sent[0]!.token, password: "SenhaNova!2026-N7-Aa" } }));
});
