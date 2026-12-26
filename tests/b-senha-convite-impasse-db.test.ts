import assert from "node:assert/strict";
import test, { after } from "node:test";

import { desmontarArnes, login, montarArnes, novaFamilia, type Arnes, type Familia } from "./bapporg2s_familia-helper.js";
import { captureSettled } from "./helpers/pg-barrier.js";

// B-SENHA-CONVITE + B-GRV-SENHA-CORRIDA — convite e recuperação da MESMA pessoa ao mesmo tempo, pelas duas contas e em
// ordens opostas, no PostgreSQL real sob papel NOSUPERUSER NOBYPASSRLS. Nenhum lado pode cair por impasse do banco
// (40P01), e no fim só valem os links que a regra manda.

const N = 10;
const rawUrl = process.env.DATABASE_URL;

if (!rawUrl) {
  test("B-SENHA-CONVITE · impasse exige DATABASE_URL e um PostgreSQL migrado", { skip: "sem banco" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harnessPromise: Promise<Arnes> | undefined;
  const harness = (): Promise<Arnes> => (harnessPromise ??= montarArnes(rawUrl));
  after(async () => {
    const h = harnessPromise ? await harnessPromise.catch(() => undefined) : undefined;
    if (h) await desmontarArnes(h);
  });

  async function pessoa(tag: string) {
    const h = await harness();
    const [{ AccountSecurityService }, { PrismaAccountSecurityRepository }] = await Promise.all([
      import("../src/modules/auth/services/account-security.service.js"),
      import("../src/modules/auth/repositories/account-security.repository.js"),
    ]);
    const invitations: string[] = [];
    const recoveries: string[] = [];
    const service = new AccountSecurityService(new PrismaAccountSecurityRepository(h.role.client), {
      isAvailable: () => true,
      deliverInvitation: async (input) => void invitations.push(input.token),
      deliverPasswordRecovery: async (input) => void recoveries.push(input.token),
    }, "b-senha-convite-impasse-root-secret-32-chars");
    const f = await novaFamilia(h, tag, { pairs: 2 });
    await h.admin.localAuthCredential.updateMany({ where: { OR: whereOf(f) }, data: { must_change_password: true } });
    return { h, f, service, invitations, recoveries, a: f.orgs[0]!, b: f.orgs[1]! };
  }

  const whereOf = (f: Familia) => f.orgs.map((org) => ({ tenant_id: org.tenantId, user_id: org.userId }));

  async function abertos(h: Arnes, f: Familia) {
    const where = { OR: whereOf(f), used_at: null, revoked_at: null };
    return { convites: await h.admin.userInvitation.count({ where }), recuperacoes: await h.admin.passwordRecoveryChallenge.count({ where }) };
  }

  // Dispara tudo junto, na ordem dada ou na inversa. Só a recusa de NEGÓCIO (link que já não vale) é aceita.
  async function juntos(rodada: number, acoes: ReadonlyArray<() => Promise<unknown>>) {
    const ordem = rodada % 2 === 0 ? acoes : [...acoes].reverse();
    const fins = await Promise.all(ordem.map((acao) => captureSettled(acao())));
    for (const fim of fins) {
      if (fim.status === "fulfilled") continue;
      assert.equal((fim.reason as { reason?: string })?.reason, "invalid_or_expired_token", `rodada ${rodada}: ${String(fim.reason)}`);
    }
    return rodada % 2 === 0 ? fins : [...fins].reverse();
  }

  test(`impasse · convites e pedidos de recuperação pelas duas contas ao mesmo tempo, ${N} rodadas`, async () => {
    for (let n = 0; n < N; n += 1) {
      const p = await pessoa(`imp1${n}`);
      const convidar = (org: typeof p.a) => () => p.service.issueInvitation(org.tenantId, org.userId, org.userId);
      const pedir = (org: typeof p.a) => () => p.service.requestPasswordRecovery(org.tenantId, p.f.email);
      const fins = await juntos(n, [convidar(p.a), pedir(p.b), convidar(p.b), pedir(p.a), convidar(p.a), convidar(p.b)]);
      assert.ok(fins.every((fim) => fim.status === "fulfilled"), `rodada ${n}: nenhum pedido é recusado`);
      const total = await abertos(p.h, p.f);
      assert.equal(total.convites, 1, `rodada ${n}: um convite aberto na pessoa`);
      const validos = await p.h.admin.passwordRecoveryChallenge.count({
        where: { OR: whereOf(p.f), used_at: null, revoked_at: null, token_hash: { in: await hashes(p.recoveries) } },
      });
      assert.equal(validos, 1, `rodada ${n}: um link de recuperação válido`);
      assert.equal(total.recuperacoes, 1, `rodada ${n}: nenhuma outra recuperação aberta`);
    }
  });

  for (const concluir of ["convite", "recuperação"] as const) {
    test(`impasse · concluir por ${concluir} enquanto chegam convite e pedido da mesma pessoa, ${N} rodadas`, async () => {
      for (let n = 0; n < N; n += 1) {
        const p = await pessoa(`imp2${concluir === "convite" ? "c" : "r"}${n}`);
        await p.service.issueInvitation(p.a.tenantId, p.a.userId, p.a.userId);
        await p.service.requestPasswordRecovery(p.b.tenantId, p.f.email);
        const nova = `SenhaImpasse${n}!987-Aa`;
        const [fim] = await juntos(n, [
          () => (concluir === "convite" ? p.service.acceptInvitation(p.invitations[0]!, nova) : p.service.completePasswordRecovery(p.recoveries[0]!, nova)),
          () => p.service.requestPasswordRecovery(p.a.tenantId, p.f.email),
          () => p.service.issueInvitation(p.b.tenantId, p.b.userId, p.b.userId),
          () => p.service.requestPasswordRecovery(p.b.tenantId, p.f.email),
        ]);
        const esperado = fim!.status === "fulfilled" ? nova : p.f.password;
        for (const org of [p.a, p.b]) {
          assert.equal((await login(p.h, org.tenantId, p.f.email, esperado)).status, 200, `rodada ${n}: a mesma senha vale nas duas contas`);
        }
        const total = await abertos(p.h, p.f);
        assert.ok(total.convites <= 1 && total.recuperacoes <= 1, `rodada ${n}: no máximo um link aberto de cada tipo`);
      }
    });
  }

  async function hashes(tokens: readonly string[]) {
    const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
    return tokens.map((token) => hashOpaqueValue(token));
  }
}
