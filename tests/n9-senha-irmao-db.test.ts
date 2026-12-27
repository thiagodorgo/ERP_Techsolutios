import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import {
  call,
  credenciais,
  desmontarArnes,
  login,
  montarArnes,
  novaFamilia,
  redefinir,
  trocarSenha,
  type Arnes,
} from "./bapporg2s_familia-helper.js";
import { administradorDe } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("N9 — requer Postgres migrado", { skip: "Defina DATABASE_URL para executar a suíte." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  let harnessPromise: Promise<Arnes> | undefined;
  const harness = () => (harnessPromise ??= montarArnes(connectionString));
  after(async () => {
    const h = await harnessPromise?.catch(() => undefined);
    if (h) await desmontarArnes(h);
  });

  function abrirPasse(h: Arnes, pair: { tenant_id: string; user_id: string }) {
    return h.admin.mfaLoginChallenge.create({
      data: {
        ...pair,
        token_hash: randomUUID().replaceAll("-", "").repeat(2),
        purpose: "verify",
        origin: "login",
        expires_at: new Date(Date.now() + 300_000),
      },
    });
  }

  async function entregaLocal(h: Arnes) {
    const { AccountSecurityService } = await import("../src/modules/auth/services/account-security.service.js");
    const { PrismaAccountSecurityRepository } = await import("../src/modules/auth/repositories/account-security.repository.js");
    const { getAccountSecurityRootSecret } = await import("../src/config/env.js");
    const deliveries: { token: string; email: string }[] = [];
    const deliver = async ({ token, email }: { token: string; email: string }) => { deliveries.push({ token, email }); };
    const service = new AccountSecurityService(new PrismaAccountSecurityRepository(h.role.client), {
      isAvailable: () => true,
      deliverInvitation: deliver,
      deliverPasswordRecovery: deliver,
    }, getAccountSecurityRootSecret());
    return { service, deliveries };
  }

  test("T-5 — a troca atualiza os três pares com a mesma senha e sais distintos", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "n9-t5");
    const hashesAntes = (await credenciais(h, f)).map((row) => row.password_hash);
    assert.equal(new Set(hashesAntes).size, 3);

    const session = await login(h, f.orgs[0]!.tenantId, f.email, f.password);
    assert.equal(session.status, 200);
    const nova = "SenhaNova-N9-T5!4321";
    const resposta = await trocarSenha(h, session.body.data.access_token, f.password, nova);
    assert.equal(resposta.status, 200);

    const hashesDepois = (await credenciais(h, f)).map((row) => row.password_hash);
    assert.equal(new Set(hashesDepois).size, 1);
    assert.equal(hashesAntes.includes(hashesDepois[0]!), false);
    for (const org of f.orgs) assert.equal((await login(h, org.tenantId, f.email, nova)).status, 200);
  });

  test("T-7/T-8/T-9 — par sem credencial preserva sessão e passe, com resposta e auditoria locais", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "n9-t789", { pairs: 2 });
    const [own, sibling] = f.orgs;
    const ownPair = { tenant_id: own!.tenantId, user_id: own!.userId };
    const siblingPair = { tenant_id: sibling!.tenantId, user_id: sibling!.userId };
    const loginOwn = await login(h, own!.tenantId, f.email, f.password);
    assert.equal(loginOwn.status, 200);
    assert.equal((await login(h, sibling!.tenantId, f.email, f.password)).status, 200);
    assert.equal(await h.admin.authSession.count({ where: { ...siblingPair, revoked_at: null } }), 1);
    await h.admin.localAuthCredential.delete({ where: { tenant_id_user_id: siblingPair } });

    const passe = await abrirPasse(h, siblingPair);
    const resposta = await trocarSenha(h, loginOwn.body.data.access_token, f.password, "SenhaNova-N9-T789!4321");

    assert.equal(resposta.status, 200);
    assert.deepEqual(resposta.body.data, { changed: true, revoked_sessions: 1, unlinked: false });
    assert.equal(await h.admin.localAuthCredential.count({ where: siblingPair }), 0);
    assert.equal(await h.admin.authSession.count({ where: { ...siblingPair, revoked_at: null } }), 1);
    const persistido = await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: passe.id } });
    assert.equal(persistido.revoked_at, null);
    assert.equal(persistido.consumed_at, null);

    const audit = await h.admin.auditLog.findFirstOrThrow({
      where: { tenant_id: ownPair.tenant_id, action: "auth.password.sessions_revoked" },
    });
    assert.ok(audit.metadata && typeof audit.metadata === "object" && !Array.isArray(audit.metadata));
    const { correlationId, ...metadata } = audit.metadata;
    assert.equal(typeof correlationId, "string");
    assert.deepEqual(metadata, {
      actorType: "user",
      actor_scope: "same_org",
      outcome: "success",
      resourceId: ownPair.user_id,
      resourceType: "auth_session",
      revoked_sessions: 1,
      severity: "info",
      unlinked: false,
    });
  });

  test("T-9 — troca em um cadastro preserva a credencial independente, a sessão e o passe do outro par", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "n9-senha-independente", { pairs: 2 });
    const [own, sibling] = f.orgs;
    const siblingPair = { tenant_id: sibling!.tenantId, user_id: sibling!.userId };
    const credentialKey = { tenant_id_user_id: siblingPair };
    const siblingPassword = "SenhaIndependente-N9!5678";
    const { hashPassword } = await import("../src/modules/auth/services/password.service.js");
    const password = await hashPassword(siblingPassword);
    await h.admin.localAuthCredential.update({ where: credentialKey, data: password });

    const ownSession = await login(h, own!.tenantId, f.email, f.password);
    assert.equal(ownSession.status, 200);
    assert.equal((await login(h, sibling!.tenantId, f.email, siblingPassword)).status, 200);
    const pass = await abrirPasse(h, siblingPair);
    const original = await h.admin.localAuthCredential.findUniqueOrThrow({ where: credentialKey });

    const newPassword = "SenhaNova-N9-Independente!4321";
    const result = await trocarSenha(h, ownSession.body.data.access_token, f.password, newPassword);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.data, { changed: true, revoked_sessions: 1, unlinked: false });
    assert.deepEqual(await h.admin.localAuthCredential.findUniqueOrThrow({ where: credentialKey }), original);
    assert.equal(await h.admin.authSession.count({ where: { ...siblingPair, revoked_at: null } }), 1);
    const storedPass = await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: pass.id } });
    assert.equal(storedPass.revoked_at, null);
    assert.equal(storedPass.consumed_at, null);
    assert.equal((await login(h, own!.tenantId, f.email, newPassword)).status, 200);
  });

  for (const legado of [false, true]) {
    test(legado ? "T-10 — recuperação legada usa a caixa autenticada" : "T-6/T-10/T-12 — recuperação registra a caixa, cria credencial e fecha o passe", async () => {
      const h = await harness();
      const f = await novaFamilia(h, legado ? "n9-legado" : "n9-recuperacao", { pairs: 2 });
      const [own, sibling] = f.orgs;
      const siblingPair = { tenant_id: sibling!.tenantId, user_id: sibling!.userId };
      const passe = await abrirPasse(h, siblingPair);
      await h.admin.localAuthCredential.delete({
        where: { tenant_id_user_id: siblingPair },
      });
      const { service, deliveries } = await entregaLocal(h);

      await service.requestPasswordRecovery(own!.tenantId, ` ${f.email.toUpperCase()} `);
      assert.equal(deliveries.length, 1);
      assert.equal(deliveries[0]!.email, f.email);
      const challenge = await h.admin.passwordRecoveryChallenge.findFirstOrThrow({
        where: { tenant_id: own!.tenantId, user_id: own!.userId, used_at: null, revoked_at: null },
      });
      assert.equal(challenge.recipient_email, f.email);

      if (legado) {
        await h.admin.passwordRecoveryChallenge.update({
          where: { id: challenge.id },
          data: { recipient_email: null },
        });
      }
      const nova = "SenhaNova-N9-Recuperada!4321";
      await service.completePasswordRecovery(deliveries[0]!.token, nova);
      const consumido = await h.admin.passwordRecoveryChallenge.findUniqueOrThrow({ where: { id: challenge.id } });
      assert.ok(consumido.used_at);
      const passeFechado = await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: passe.id } });
      assert.ok(passeFechado.revoked_at);
      const hashes = (await credenciais(h, f)).map((row) => row.password_hash);
      assert.equal(new Set(hashes).size, 1);
      for (const org of f.orgs) assert.equal((await login(h, org.tenantId, f.email, nova)).status, 200);
    });
  }

  for (const kind of ["invitation", "recovery"] as const) {
    test(`T-10 — ${kind} recusa link de uma caixa antiga sem consumir nem mudar o cadastro`, async () => {
      const h = await harness();
      const f = await novaFamilia(h, `n9-caixa-${kind}`, { pairs: 1 });
      const [own] = f.orgs;
      const pair = { tenant_id: own!.tenantId, user_id: own!.userId };
      const { service, deliveries } = await entregaLocal(h);
      assert.equal((await login(h, own!.tenantId, f.email, f.password)).status, 200);
      const passe = await abrirPasse(h, pair);
      const credentialKey = { tenant_id_user_id: pair };

      if (kind === "invitation") {
        await h.admin.localAuthCredential.update({ where: credentialKey, data: { must_change_password: true } });
        await service.issueInvitation(own!.tenantId, own!.userId, own!.userId);
      } else {
        await service.requestPasswordRecovery(own!.tenantId, f.email);
      }
      assert.equal(deliveries.length, 1);
      const readLink = () => kind === "invitation"
        ? h.admin.userInvitation.findFirstOrThrow({ where: pair, select: { used_at: true, revoked_at: true } })
        : h.admin.passwordRecoveryChallenge.findFirstOrThrow({ where: pair, select: { used_at: true, revoked_at: true } });
      assert.deepEqual(await readLink(), { used_at: null, revoked_at: null });

      const newEmail = `nova-${f.email}`;
      await h.admin.$transaction([
        h.admin.user.updateMany({ where: { tenant_id: pair.tenant_id, id: pair.user_id }, data: { email: newEmail } }),
        h.admin.localAuthCredential.update({ where: credentialKey, data: { email: newEmail } }),
      ]);
      const credential = await h.admin.localAuthCredential.findUniqueOrThrow({ where: credentialKey });
      const { token } = deliveries[0]!;
      const password = "SenhaNova-N9-Caixa!4321";
      await assert.rejects(
        () => kind === "invitation" ? service.acceptInvitation(token, password) : service.completePasswordRecovery(token, password),
        { reason: "invalid_or_expired_token" },
      );
      assert.deepEqual(await readLink(), { used_at: null, revoked_at: null });
      assert.deepEqual(await h.admin.localAuthCredential.findUniqueOrThrow({ where: credentialKey }), credential);
      assert.equal(await h.admin.authSession.count({ where: { ...pair, revoked_at: null } }), 1);
      assert.equal((await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: passe.id } })).revoked_at, null);
    });

    test(`T-10 — ${kind} recusa destinatário gravado divergente mesmo com a caixa atual correta`, async () => {
      const h = await harness();
      const f = await novaFamilia(h, `n9-destinatario-${kind}`, { pairs: 1 });
      const [own] = f.orgs;
      const pair = { tenant_id: own!.tenantId, user_id: own!.userId };
      const credentialKey = { tenant_id_user_id: pair };
      assert.equal((await login(h, own!.tenantId, f.email, f.password)).status, 200);
      const passe = await abrirPasse(h, pair);
      const { service, deliveries } = await entregaLocal(h);
      const otherEmail = `outra-${f.email}`;
      let readLink: () => Promise<{ used_at: Date | null; revoked_at: Date | null }>;

      if (kind === "invitation") {
        await h.admin.localAuthCredential.update({ where: credentialKey, data: { must_change_password: true } });
        await service.issueInvitation(own!.tenantId, own!.userId, own!.userId);
        const link = await h.admin.userInvitation.findFirstOrThrow({ where: pair });
        assert.equal(link.email, f.email);
        await h.admin.userInvitation.update({ where: { id: link.id }, data: { email: otherEmail } });
        readLink = () => h.admin.userInvitation.findUniqueOrThrow({
          where: { id: link.id },
          select: { used_at: true, revoked_at: true },
        });
      } else {
        await service.requestPasswordRecovery(own!.tenantId, f.email);
        const link = await h.admin.passwordRecoveryChallenge.findFirstOrThrow({ where: pair });
        assert.equal(link.recipient_email, f.email);
        await h.admin.passwordRecoveryChallenge.update({ where: { id: link.id }, data: { recipient_email: otherEmail } });
        readLink = () => h.admin.passwordRecoveryChallenge.findUniqueOrThrow({
          where: { id: link.id },
          select: { used_at: true, revoked_at: true },
        });
      }

      assert.equal(deliveries.length, 1);
      assert.deepEqual(await readLink(), { used_at: null, revoked_at: null });
      const credential = await h.admin.localAuthCredential.findUniqueOrThrow({ where: credentialKey });
      const { token } = deliveries[0]!;
      const password = "SenhaNova-N9-Destinatario!4321";
      await assert.rejects(
        () => kind === "invitation" ? service.acceptInvitation(token, password) : service.completePasswordRecovery(token, password),
        { reason: "invalid_or_expired_token" },
      );
      assert.deepEqual(await readLink(), { used_at: null, revoked_at: null });
      assert.deepEqual(await h.admin.localAuthCredential.findUniqueOrThrow({ where: credentialKey }), credential);
      assert.equal(await h.admin.authSession.count({ where: { ...pair, revoked_at: null } }), 1);
      assert.equal((await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: passe.id } })).revoked_at, null);
    });
  }

  test("T-11/T-12 — convite preserva senha definitiva da mesma caixa e fecha o passe ao concluir um convite válido", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "n9-convite", { pairs: 2 });
    const [own, sibling] = f.orgs;
    const ownPair = { tenant_id: own!.tenantId, user_id: own!.userId };
    const siblingPair = { tenant_id: sibling!.tenantId, user_id: sibling!.userId };
    await h.admin.localAuthCredential.update({
      where: { tenant_id_user_id: ownPair },
      data: { must_change_password: true },
    });
    const passe = await abrirPasse(h, siblingPair);
    const { service, deliveries } = await entregaLocal(h);
    await service.issueInvitation(own!.tenantId, own!.userId, own!.userId);
    assert.equal(deliveries.length, 1);
    const convite = await h.admin.userInvitation.findFirstOrThrow({ where: ownPair });
    const nova = "SenhaNova-N9-Convite!4321";
    const hashAnterior = (await credenciais(h, f)).map((row) => row.password_hash);

    await assert.rejects(() => service.acceptInvitation(deliveries[0]!.token, nova), { reason: "invalid_or_expired_token" });
    assert.equal((await h.admin.userInvitation.findUniqueOrThrow({ where: { id: convite.id } })).used_at, null);
    assert.equal((await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: passe.id } })).revoked_at, null);
    assert.deepEqual((await credenciais(h, f)).map((row) => row.password_hash), hashAnterior);

    await h.admin.localAuthCredential.update({
      where: { tenant_id_user_id: siblingPair },
      data: { must_change_password: true },
    });
    await service.issueInvitation(own!.tenantId, own!.userId, own!.userId);
    assert.equal(deliveries.length, 2);
    await service.acceptInvitation(deliveries[1]!.token, nova);
    assert.ok((await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: passe.id } })).revoked_at);
    for (const org of f.orgs) assert.equal((await login(h, org.tenantId, f.email, nova)).status, 200);
  });

  test("T-11/T-12 — convite válido preserva senha definitiva, sessão, passe e links de outra caixa", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "n9-convite-outra-caixa", { pairs: 2 });
    const [own, sibling] = f.orgs;
    const ownPair = { tenant_id: own!.tenantId, user_id: own!.userId };
    const siblingPair = { tenant_id: sibling!.tenantId, user_id: sibling!.userId };
    const siblingKey = { tenant_id_user_id: siblingPair };
    const email = `outra-${f.email}`;
    await h.admin.$transaction([
      h.admin.user.updateMany({ where: { tenant_id: siblingPair.tenant_id, id: siblingPair.user_id }, data: { email } }),
      h.admin.localAuthCredential.update({ where: siblingKey, data: { email } }),
      h.admin.localAuthCredential.update({ where: { tenant_id_user_id: ownPair }, data: { must_change_password: true } }),
    ]);
    assert.equal((await login(h, sibling!.tenantId, email, f.password)).status, 200);
    const passe = await abrirPasse(h, siblingPair);
    const { service, deliveries } = await entregaLocal(h);
    await service.issueInvitation(own!.tenantId, own!.userId, own!.userId);
    assert.equal(deliveries.length, 1);
    const expires_at = new Date(Date.now() + 300_000);
    const invitation = await h.admin.userInvitation.create({
      data: { ...siblingPair, email, expires_at, token_hash: randomUUID().replaceAll("-", "").repeat(2) },
    });
    const recovery = await h.admin.passwordRecoveryChallenge.create({
      data: { ...siblingPair, recipient_email: email, expires_at, token_hash: randomUUID().replaceAll("-", "").repeat(2) },
    });
    const credential = await h.admin.localAuthCredential.findUniqueOrThrow({ where: siblingKey });

    const newPassword = "SenhaNova-N9-ConviteOutraCaixa!4321";
    await service.acceptInvitation(deliveries[0]!.token, newPassword);
    assert.deepEqual(await h.admin.localAuthCredential.findUniqueOrThrow({ where: siblingKey }), credential);
    assert.equal(await h.admin.authSession.count({ where: { ...siblingPair, revoked_at: null } }), 1);
    assert.equal((await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: passe.id } })).revoked_at, null);
    assert.deepEqual(await h.admin.userInvitation.findUniqueOrThrow({ where: { id: invitation.id } }), invitation);
    assert.deepEqual(await h.admin.passwordRecoveryChallenge.findUniqueOrThrow({ where: { id: recovery.id } }), recovery);
    assert.equal((await login(h, own!.tenantId, f.email, newPassword)).status, 200);
  });

  test("T-12 — recuperação legítima encerra efeitos da mesma caixa e preserva os de outra caixa", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "n9-recuperacao-escopo");
    const [own, same, other] = f.orgs;
    const samePair = { tenant_id: same!.tenantId, user_id: same!.userId };
    const otherPair = { tenant_id: other!.tenantId, user_id: other!.userId };
    const otherKey = { tenant_id_user_id: otherPair };
    const otherEmail = `outra-${f.email}`;
    await h.admin.$transaction([
      h.admin.user.updateMany({
        where: { tenant_id: otherPair.tenant_id, id: otherPair.user_id },
        data: { email: otherEmail },
      }),
      h.admin.localAuthCredential.update({ where: otherKey, data: { email: otherEmail } }),
    ]);
    assert.equal((await login(h, same!.tenantId, f.email, f.password)).status, 200);
    assert.equal((await login(h, other!.tenantId, otherEmail, f.password)).status, 200);
    const samePass = await abrirPasse(h, samePair);
    const otherPass = await abrirPasse(h, otherPair);
    const { service, deliveries } = await entregaLocal(h);
    await service.requestPasswordRecovery(own!.tenantId, f.email);
    assert.equal(deliveries.length, 1);
    const { token } = deliveries[0]!;

    const expires_at = new Date(Date.now() + 300_000);
    const sameInvite = await h.admin.userInvitation.create({
      data: { ...samePair, email: f.email, expires_at, token_hash: randomUUID().replaceAll("-", "").repeat(2) },
    });
    const sameRecovery = await h.admin.passwordRecoveryChallenge.create({
      data: { ...samePair, recipient_email: f.email, expires_at, token_hash: randomUUID().replaceAll("-", "").repeat(2) },
    });
    const otherInvite = await h.admin.userInvitation.create({
      data: { ...otherPair, email: otherEmail, expires_at, token_hash: randomUUID().replaceAll("-", "").repeat(2) },
    });
    const otherRecovery = await h.admin.passwordRecoveryChallenge.create({
      data: { ...otherPair, recipient_email: otherEmail, expires_at, token_hash: randomUUID().replaceAll("-", "").repeat(2) },
    });
    const otherCredential = await h.admin.localAuthCredential.findUniqueOrThrow({ where: otherKey });
    const newPassword = "SenhaNova-N9-RecuperacaoEscopo!4321";
    await service.completePasswordRecovery(token, newPassword);

    assert.ok((await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: samePass.id } })).revoked_at);
    assert.ok((await h.admin.userInvitation.findUniqueOrThrow({ where: { id: sameInvite.id } })).revoked_at);
    assert.ok((await h.admin.passwordRecoveryChallenge.findUniqueOrThrow({ where: { id: sameRecovery.id } })).revoked_at);
    assert.equal(await h.admin.authSession.count({ where: { ...samePair, revoked_at: null } }), 0);
    assert.equal((await login(h, same!.tenantId, f.email, newPassword)).status, 200);

    assert.deepEqual(await h.admin.localAuthCredential.findUniqueOrThrow({ where: otherKey }), otherCredential);
    assert.equal(await h.admin.authSession.count({ where: { ...otherPair, revoked_at: null } }), 1);
    assert.equal((await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: otherPass.id } })).revoked_at, null);
    assert.deepEqual(await h.admin.userInvitation.findUniqueOrThrow({ where: { id: otherInvite.id } }), otherInvite);
    assert.deepEqual(
      await h.admin.passwordRecoveryChallenge.findUniqueOrThrow({ where: { id: otherRecovery.id } }),
      otherRecovery,
    );
  });

  // Dois cadastros da mesma pessoa em organizações SEM relação (fora de grupo econômico, os dois vínculos `backfill`).
  async function semRelacao(h: Arnes, tag: string) {
    const f = await novaFamilia(h, tag, { pairs: 2, inGroup: [false, false] });
    await h.admin.$executeRaw`UPDATE auth_identity_links SET attached_via = 'backfill' WHERE identity_id = ${f.identityId}::uuid`;
    await h.admin.userCreationLog.deleteMany({ where: { tenant_id: { in: f.orgs.map((org) => org.tenantId) } } });
    const [other, own] = f.orgs;
    const hashDoOutro = async () => (await credenciais(h, f))[0]!.password_hash;
    return { f, own: own!, other: other!, hashDoOutro, original: await hashDoOutro() };
  }

  async function redefinirEEntrar(h: Arnes, tenantId: string, userId: string, email: string) {
    const reset = await redefinir(h, tenantId, userId);
    assert.equal(reset.status, 200);
    const provisoria = reset.body.data.temporary_password as string;
    assert.equal(typeof provisoria, "string");
    const session = await login(h, tenantId, email, provisoria);
    assert.equal(session.status, 200);
    return { provisoria, token: session.body.data.access_token as string };
  }

  async function reativar(h: Arnes, tenantId: string, userId: string) {
    const admin = await administradorDe(h, tenantId);
    const resposta = await call(h, `/api/v1/users/${userId}`, { method: "PATCH", headers: admin.headers, body: { status: "active" } });
    assert.equal(resposta.status, 200);
  }

  for (const momento of ["depois da troca", "entre a redefinição e a troca"] as const) {
    const ca = momento === "depois da troca" ? "CA-1" : "CA-2";
    test(`${ca} — a troca não alcança o cadastro de outra organização reativado ${momento}`, async () => {
      const h = await harness();
      const { f, own, other, hashDoOutro, original } = await semRelacao(h, `n9-${ca.toLowerCase()}`);
      await h.admin.user.updateMany({ where: { tenant_id: other.tenantId, id: other.userId }, data: { status: "inactive" } });
      const { provisoria, token } = await redefinirEEntrar(h, own.tenantId, own.userId, f.email);
      if (ca === "CA-2") await reativar(h, other.tenantId, other.userId);

      const nova = `SenhaNova-N9-${ca}!4321`;
      const troca = await trocarSenha(h, token, provisoria, nova);
      assert.equal(troca.status, 200);
      assert.equal(await hashDoOutro(), original, "hash do outro cadastro");
      assert.deepEqual(troca.body.data, { changed: true, revoked_sessions: 1, unlinked: false });

      if (ca === "CA-1") await reativar(h, other.tenantId, other.userId);
      assert.equal((await login(h, own.tenantId, f.email, nova)).status, 200);
      const recusado = await login(h, other.tenantId, f.email, nova);
      assert.equal(recusado.status, 401);
      assert.equal(recusado.body.error?.challenge_token, undefined);
      assert.equal((await login(h, other.tenantId, f.email, f.password)).status, 200);
    });
  }

  test("CA-3 — a segunda troca, já sem provisória, também não alcança o outro cadastro", async () => {
    const h = await harness();
    const { f, own, other, hashDoOutro, original } = await semRelacao(h, "n9-ca3");
    await h.admin.user.updateMany({ where: { tenant_id: other.tenantId, id: other.userId }, data: { status: "inactive" } });
    const { provisoria, token } = await redefinirEEntrar(h, own.tenantId, own.userId, f.email);
    const primeira = "SenhaNova-N9-CA3-a!4321";
    assert.equal((await trocarSenha(h, token, provisoria, primeira)).status, 200);
    const depoisDaPrimeira = await login(h, own.tenantId, f.email, primeira);
    assert.equal(depoisDaPrimeira.status, 200);

    const segunda = "SenhaNova-N9-CA3-b!4321";
    assert.equal((await trocarSenha(h, depoisDaPrimeira.body.data.access_token, primeira, segunda)).status, 200);
    assert.equal(await hashDoOutro(), original, "hash do outro cadastro");
    assert.equal((await login(h, own.tenantId, f.email, segunda)).status, 200);
  });

  test("CA-4 — recuperação por uma caixa nova não alcança o outro cadastro nem derruba a sessão dele", async () => {
    const h = await harness();
    const { f, own, other, hashDoOutro, original } = await semRelacao(h, "n9-ca4");
    const email = `nova-${f.email}`;
    await h.admin.$transaction([
      h.admin.user.updateMany({ where: { tenant_id: own.tenantId, id: own.userId }, data: { email } }),
      h.admin.localAuthCredential.updateMany({ where: { tenant_id: own.tenantId, user_id: own.userId }, data: { email } }),
    ]);
    assert.equal((await login(h, other.tenantId, f.email, f.password)).status, 200);
    const { service, deliveries } = await entregaLocal(h);
    await service.requestPasswordRecovery(own.tenantId, email);
    assert.equal(deliveries.length, 1);
    const nova = "SenhaNova-N9-CA4!4321";
    await service.completePasswordRecovery(deliveries[0]!.token, nova);

    assert.equal(await hashDoOutro(), original, "hash do outro cadastro");
    assert.equal(await h.admin.authSession.count({ where: { tenant_id: other.tenantId, user_id: other.userId, revoked_at: null } }), 1);
    assert.equal((await login(h, own.tenantId, email, nova)).status, 200);
    assert.equal((await login(h, other.tenantId, f.email, f.password)).status, 200);
  });
}
