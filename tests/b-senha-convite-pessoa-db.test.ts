import assert from "node:assert/strict";
import test, { after } from "node:test";

import { captureSettled, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import {
  desmontarArnes,
  login,
  montarArnes,
  novaFamilia,
  trocarSenha,
  type Arnes,
  type Familia,
} from "./bapporg2s_familia-helper.js";
import { createOrgWithUser, type OrgFixture } from "./helpers/auth-identity-fixture.js";

// -----------------------------------------------------------------------------------------------
// B-SENHA-CONVITE-ANTES-DO-EMAIL · F1 — a PESSOA (família de senha), no PostgreSQL, sob papel efêmero
// NOSUPERUSER NOBYPASSRLS. O que esta suíte prova (CA-01 a CA-07, CA-18 a CA-20):
//   T-01 · CA-01 — 3 links por hora por pessoa (o limite usa TODOS os pares da família, não o usuário).
//   T-02 · CA-02 — pedir por outra organização revoga a recuperação anterior e preserva o convite.
//   T-03 · CA-03 — usar um link revoga os outros da mesma pessoa.
//   T-04 · CA-04 — aceitar o convite grava a senha em todos os pátios da pessoa.
//   T-05 · CA-05 — dois links juntos (convite em A + recuperação em B): um conclui, o outro é recusado.
//   T-06 · CA-05 — credenciais travadas em ordem fixa antes da escrita.
//   T-07 · CA-06 — link usado não vale de novo (convite e recuperação).
//   T-08 · CA-07 — link vencido não vale (convite e recuperação).
//   T-21 · CA-18 — convite aberto não apaga a senha que a pessoa escolheu.
//   T-22 · CA-19 — entrar em outra organização não zera o limite.
//   T-23 · CA-20 — pátio sem credencial recebe a mesma senha.
// O serviço REAL roda sobre o repositório Prisma REAL (papel sem bypass); o e-mail é um DUBLÊ: nenhuma
// chamada sai da máquina, e a entrega real limita por pessoa (baldes de memória por processo).
// -----------------------------------------------------------------------------------------------

const rawUrl = process.env.DATABASE_URL;

if (!rawUrl) {
  test("B-SENHA-CONVITE · pessoa (F1) exige DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const APPLICATION = `senha-convite-f1-${process.pid}`;
  const url = withApplicationName(rawUrl, APPLICATION);
  process.env.DATABASE_URL = url;
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";

  const ROOT_SECRET = "b-senha-convite-f1-root-secret-mais-de-32";
  const BUCKET_SECRET = "b-senha-convite-f1-bucket-secret-32-chars";

  let harnessPromise: Promise<Arnes> | undefined;
  const harness = (): Promise<Arnes> => (harnessPromise ??= montarArnes(url));

  after(async () => {
    const h = harnessPromise ? await harnessPromise.catch(() => undefined) : undefined;
    if (h) await desmontarArnes(h);
  });

  type Pair = { readonly tenantId: string; readonly userId: string };
  type Sent = { purpose: "invitation" | "password_recovery"; email: string; token: string; tenantId: string; userId: string };

  async function armazenar(h: Arnes) {
    const [{ AccountSecurityService }, { PrismaAccountSecurityRepository }, { EmailAccountSecurityDelivery }] =
      await Promise.all([
        import("../src/modules/auth/services/account-security.service.js"),
        import("../src/modules/auth/repositories/account-security.repository.js"),
        import("../src/modules/auth/services/email-account-security-delivery.js"),
      ]);
    const map = new Map<string, { tokens: number; lastRefillMs: number }>();
    const real = new EmailAccountSecurityDelivery({
      sender: { enabled: true, send: async () => undefined },
      linkBaseUrl: "https://erp.exemplo.com.br",
      bucketSecret: BUCKET_SECRET,
      logger: { warn: () => undefined },
      bucketStore: {
        get: (key) => map.get(key),
        set: (key, value) => { map.set(key, value); },
        clear: () => map.clear(),
      },
    });
    const sent: Sent[] = [];
    const delivery = {
      isAvailable: () => real.isAvailable(),
      admit: (input: Parameters<typeof real.admit>[0]) => real.admit(input),
      deliverInvitation: async (input: Parameters<typeof real.deliverInvitation>[0]) => {
        sent.push({ purpose: "invitation", email: input.email, token: input.token, tenantId: input.tenantId, userId: input.userId });
        await real.deliverInvitation(input);
      },
      deliverPasswordRecovery: async (input: Parameters<typeof real.deliverPasswordRecovery>[0]) => {
        sent.push({ purpose: "password_recovery", email: input.email, token: input.token, tenantId: input.tenantId, userId: input.userId });
        await real.deliverPasswordRecovery(input);
      },
    };
    const service = new AccountSecurityService(new PrismaAccountSecurityRepository(h.role.client), delivery, ROOT_SECRET);
    return { service, sent };
  }

  async function fonteDeCandidatos(h: Arnes) {
    const { listLoginCandidatesViaFunction } = await import("../src/modules/auth/repositories/login-candidates.repository.js");
    return (email: string): Promise<Pair[]> =>
      listLoginCandidatesViaFunction(h.admin, email).then((rows) =>
        rows.map((row) => ({ tenantId: row.tenant_id, userId: row.user_id })),
      );
  }

  async function tornarProvisorias(h: Arnes, f: Familia): Promise<void> {
    await h.admin.localAuthCredential.updateMany({
      where: { OR: f.orgs.map((org) => ({ tenant_id: org.tenantId, user_id: org.userId })) },
      data: { must_change_password: true },
    });
  }

  // Par `religacao` da MESMA identidade (não é família: fica sozinho).
  async function comParReligado(h: Arnes, f: Familia): Promise<Pair> {
    const suffix = `scf1w-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const w = await createOrgWithUser(h.admin, { name: `S1 W ${suffix}`, slug: `scf1-w-${suffix}`, email: f.email, password: f.password });
    h.tenantIds.push(w.tenantId);
    await h.admin.$executeRaw`
      INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${f.identityId}::uuid, ${w.tenantId}::uuid, ${w.userId}::uuid, 'religacao')
    `;
    return { tenantId: w.tenantId, userId: w.userId };
  }

  // OUTRA pessoa (OUTRA identidade) com o mesmo e-mail e a mesma senha.
  async function comOutraIdentidade(h: Arnes, f: Familia): Promise<Pair> {
    const suffix = `scf1z-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const z = await createOrgWithUser(h.admin, { name: `S1 Z ${suffix}`, slug: `scf1-z-${suffix}`, email: f.email, password: f.password });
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

  // Liga um 4º par (organização + usuário) à identidade da família, com userId controlado (menor ou maior).
  async function anexarPar(h: Arnes, f: Familia, userId: string): Promise<Pair> {
    const suffix = `scf1a-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenant = await h.admin.tenant.create({ data: { name: `S1 Anexo ${suffix}`, slug: `scf1-anexo-${suffix}` } });
    await h.admin.user.create({
      data: { id: userId, tenant_id: tenant.id, name: `S1 Anexo ${suffix}`, email: f.email, status: "active" },
    });
    h.tenantIds.push(tenant.id);
    await h.admin.$executeRaw`
      INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${f.identityId}::uuid, ${tenant.id}::uuid, ${userId}::uuid, 'concessao')
    `;
    return { tenantId: tenant.id, userId };
  }

  async function hashDe(h: Arnes, pair: Pair): Promise<string | null> {
    const row = await h.admin.localAuthCredential.findFirst({
      where: { tenant_id: pair.tenantId, user_id: pair.userId },
      select: { password_hash: true },
    });
    return row?.password_hash ?? null;
  }

  const pairsOf = (f: Familia): Pair[] => f.orgs.map((org) => ({ tenantId: org.tenantId, userId: org.userId }));

  // A ordem fixa da família (a mesma de `passwordFamilyOf`: tenant_id, depois user_id).
  function ordenados(f: Familia): Pair[] {
    return pairsOf(f).sort((a, b) => {
      if (a.tenantId !== b.tenantId) return a.tenantId < b.tenantId ? -1 : 1;
      if (a.userId === b.userId) return 0;
      return a.userId < b.userId ? -1 : 1;
    });
  }


  // -----------------------------------------------------------------------------------------------
  test("T-01 pessoa em 3 organizacoes recebe 3 links por hora", async () => {
    const h = await harness();

    // (a) trocando a organização: 12 pedidos alternando as 3 organizações → 3 e-mails.
    const f = await novaFamilia(h, "scf1t1a", { pairs: 3 });
    const a = await armazenar(h);
    for (let i = 0; i < 12; i += 1) {
      const org = f.orgs[i % 3]!;
      await a.service.requestPasswordRecovery(org.tenantId, f.email, `t1a-${i}`);
    }
    assert.equal(a.sent.length, 3, "T-01: pessoa em 3 organizações, 12 pedidos trocando a organização → 3 e-mails");

    // (b) só com o e-mail: 12 pedidos de recuperação por e-mail → 3 e-mails.
    const g = await novaFamilia(h, "scf1t1b", { pairs: 3 });
    const b = await armazenar(h);
    const candidatos = await fonteDeCandidatos(h);
    for (let i = 0; i < 12; i += 1) {
      await b.service.requestPasswordRecoveryByEmail(g.email, candidatos, `t1b-${i}`);
    }
    assert.equal(b.sent.length, 3, "T-01: só com o e-mail, 12 pedidos → 3 e-mails");
  });

  // -----------------------------------------------------------------------------------------------
  test("T-02 pedir por outra organizacao revoga a recuperacao anterior e preserva o convite", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "scf1t2", { pairs: 2 });
    await tornarProvisorias(h, f);
    const [a, b] = f.orgs;
    const w = await comParReligado(h, f);
    const z = await comOutraIdentidade(h, f);
    const s = await armazenar(h);

    // Convite aberto em A (deve sobreviver a um pedido de recuperação).
    await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
    const invA = s.sent.find((item) => item.purpose === "invitation" && item.tenantId === a!.tenantId)!;

    // Recuperações próprias de W e Z (fora da família), que o pedido pela família não pode tocar.
    await s.service.requestPasswordRecovery(w.tenantId, f.email, "t2-w");
    await s.service.requestPasswordRecovery(z.tenantId, f.email, "t2-z");
    const recW = s.sent.find((item) => item.purpose === "password_recovery" && item.tenantId === w.tenantId)!;
    const recZ = s.sent.find((item) => item.purpose === "password_recovery" && item.tenantId === z.tenantId)!;

    // Recuperação em A e depois em B: a segunda revoga a primeira.
    await s.service.requestPasswordRecovery(a!.tenantId, f.email, "t2-a");
    const recA = s.sent.find((item) => item.purpose === "password_recovery" && item.tenantId === a!.tenantId)!;
    await s.service.requestPasswordRecovery(b!.tenantId, f.email, "t2-b");

    const aberta = await h.admin.passwordRecoveryChallenge.count({
      where: {
        tenant_id: { in: [a!.tenantId, b!.tenantId, w.tenantId, z.tenantId] },
        used_at: null, revoked_at: null,
      },
    });
    assert.equal(aberta, 3, "T-02: sobra 1 recuperação aberta na família (B) + W + Z; a de A foi revogada");

    const pw = "SenhaNovaT2!987-Aa";
    await assert.rejects(
      () => s.service.completePasswordRecovery(recA.token, pw),
      (err) => (err as { name?: string; reason?: string })?.reason === "invalid_or_expired_token",
      "T-02: a recuperação anterior (A) foi revogada",
    );

    // O convite continua valendo (A e B ainda estão provisórios: nenhuma recuperação foi CONCLUÍDA).
    assert.equal((await s.service.acceptInvitation(invA.token, pw)).tenantId, a!.tenantId, "T-02: o convite continua valendo");

    // W (religação) e Z (outra identidade) ficam intactos e concluem seus próprios links.
    assert.equal((await s.service.completePasswordRecovery(recW.token, pw)).tenantId, w.tenantId, "T-02: a religação W fica intacta");
    assert.equal((await s.service.completePasswordRecovery(recZ.token, pw)).tenantId, z.tenantId, "T-02: a outra identidade Z fica intacta");
  });

  // -----------------------------------------------------------------------------------------------
  test("T-03 usar um link revoga os outros da mesma pessoa", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "scf1t3", { pairs: 2 });
    await tornarProvisorias(h, f);
    const [a, b] = f.orgs;
    const w = await comParReligado(h, f);
    const z = await comOutraIdentidade(h, f);
    const s = await armazenar(h);

    await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
    const invA = s.sent.find((item) => item.purpose === "invitation")!;
    await s.service.requestPasswordRecovery(b!.tenantId, f.email, "t3-b");
    const recB = s.sent.find((item) => item.purpose === "password_recovery" && item.tenantId === b!.tenantId)!;

    const wAntes = await hashDe(h, w);
    const zAntes = await hashDe(h, z);

    const nova = "SenhaNovaT3!987-Aa";
    assert.equal((await s.service.acceptInvitation(invA.token, nova)).userId, a!.userId, "T-03: concluir pelo convite dá 200");
    // CA-03 — a conclusão REVOGA (revoked_at) os links abertos da família sem usá-los. A recusa por
    // "tentar o segundo link" também vem dos guardas (senha não mais provisória / trocada), então o
    // que a mutação M-03 apaga é ESTA marca direta no banco, e não a recusa comportamental.
    const recRow = await h.admin.passwordRecoveryChallenge.findFirst({ where: { tenant_id: b!.tenantId, user_id: b!.userId } });
    assert.ok(recRow && recRow.revoked_at !== null && recRow.used_at === null, "T-03: a recuperação aberta em B foi revogada (revoked_at), sem ser usada");
    await assert.rejects(
      () => s.service.completePasswordRecovery(recB.token, "OutraSenha!987-Aa"),
      (err) => (err as { name?: string; reason?: string })?.reason === "invalid_or_expired_token",
      "T-03: a recuperação aberta em B foi revogada ao usar o link de A",
    );
    assert.equal(await hashDe(h, w), wAntes, "T-03: religação W não muda");
    assert.equal(await hashDe(h, z), zAntes, "T-03: outra identidade Z não muda");
  });

  // -----------------------------------------------------------------------------------------------
  test("T-04 aceitar o convite grava a senha em todos os patios da pessoa", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "scf1t4", { pairs: 2 });
    await tornarProvisorias(h, f);
    const [a, b] = f.orgs;
    const w = await comParReligado(h, f);
    const z = await comOutraIdentidade(h, f);
    const s = await armazenar(h);

    for (const pair of [a!, b!]) {
      assert.equal((await login(h, pair.tenantId, f.email, f.password)).status, 200, "fixture: entra nos dois pátios com a provisória");
    }

    const aSessions = await h.admin.authSession.findMany({
      where: { tenant_id: a!.tenantId, user_id: a!.userId, revoked_at: null },
      select: { id: true },
    });
    assert.ok(aSessions.length >= 1, "fixture: A tem sessão ativa antes");

    await s.service.issueInvitation(b!.tenantId, b!.userId, b!.userId);
    const invB = s.sent.find((item) => item.purpose === "invitation")!;
    const nova = "SenhaNovaT4!987-Aa";

    assert.equal((await s.service.acceptInvitation(invB.token, nova)).userId, b!.userId, "T-04: aceitar o convite de B dá 200");

    assert.equal(await hashDe(h, a!), await hashDe(h, b!), "T-04: A e B com um hash só");
    assert.equal((await login(h, a!.tenantId, f.email, nova)).status, 200, "T-04: a senha nova entra em A");
    assert.equal((await login(h, b!.tenantId, f.email, nova)).status, 200, "T-04: a senha nova entra em B");
    assert.equal((await login(h, a!.tenantId, f.email, f.password)).status, 401, "T-04: a provisória não entra mais em A");
    assert.equal((await login(h, b!.tenantId, f.email, f.password)).status, 401, "T-04: a provisória não entra mais em B");

    const revoked = await h.admin.authSession.count({
      where: { id: { in: aSessions.map((row) => row.id) }, revoked_at: { not: null } },
    });
    assert.equal(revoked, aSessions.length, "T-04: as sessões abertas de A caem");

    assert.equal((await login(h, w.tenantId, f.email, f.password)).status, 200, "T-04: religação W segue com a senha antiga");
    assert.equal((await login(h, z.tenantId, f.email, f.password)).status, 200, "T-04: outra identidade Z segue com a senha antiga");
  });

  // -----------------------------------------------------------------------------------------------
  test("T-05 dois links juntos: um conclui e o outro e recusado sem erro de banco", async () => {
    const h = await harness();
    const s = await armazenar(h);

    for (let rodada = 0; rodada < 15; rodada += 1) {
      const f = await novaFamilia(h, `scf1t5-${rodada}`, { pairs: 2 });
      await tornarProvisorias(h, f);
      const [a, b] = f.orgs;
      const senha = `SenhaT5R${rodada}!987-Aa`;

      await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
      const invA = s.sent.find((item) => item.purpose === "invitation" && item.tenantId === a!.tenantId)!;
      await s.service.requestPasswordRecovery(b!.tenantId, f.email, `t5-${rodada}`);
      const recB = s.sent.find((item) => item.purpose === "password_recovery" && item.tenantId === b!.tenantId)!;

      const [aceite, conclu] = await Promise.all([
        captureSettled(s.service.acceptInvitation(invA.token, senha)),
        captureSettled(s.service.completePasswordRecovery(recB.token, senha)),
      ]);

      const vencedores = [aceite, conclu].filter((outcome) => outcome.status === "fulfilled").length;
      assert.equal(vencedores, 1, `T-05 rodada ${rodada}: exatamente um link conclui, sem erro de banco`);
      for (const outcome of [aceite, conclu]) {
        if (outcome.status === "fulfilled") continue;
        const reason = outcome.reason as { name?: string; reason?: string };
        assert.equal(reason?.name, "AccountSecurityError", `T-05 rodada ${rodada}: a recusa não é erro de banco (${String(reason)})`);
        assert.equal(reason?.reason, "invalid_or_expired_token", `T-05 rodada ${rodada}: recusa por token inválido`);
      }
      assert.equal((await login(h, a!.tenantId, f.email, senha)).status, 200, `T-05 rodada ${rodada}: a senha única entra em A`);
      assert.equal((await login(h, b!.tenantId, f.email, senha)).status, 200, `T-05 rodada ${rodada}: a senha única entra em B`);
    }
  });

  // -----------------------------------------------------------------------------------------------
  test("T-06 credenciais travadas em ordem fixa antes da escrita", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "scf1t6", { pairs: 2 });
    await tornarProvisorias(h, f);
    const [primeiro, segundo] = ordenados(f);
    const s = await armazenar(h);

    await s.service.issueInvitation(segundo!.tenantId, segundo!.userId, segundo!.userId);
    const invSegundo = s.sent.find((item) => item.purpose === "invitation")!;

    // O administrador segura a credencial do PRIMEIRO par (ordem da família).
    let release!: () => void;
    let markReady!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ready = new Promise<void>((resolve) => { markReady = resolve; });
    const done = h.admin.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM local_auth_credentials
          WHERE tenant_id = ${primeiro!.tenantId}::uuid AND user_id = ${primeiro!.userId}::uuid
          FOR UPDATE
        `;
        markReady();
        await gate;
      },
      { maxWait: 10_000, timeout: 60_000 },
    ).catch(() => undefined);
    await ready;

    const conclu = captureSettled(s.service.acceptInvitation(invSegundo.token, "SenhaNovaT6!987-Aa"));

    // A conclusão (pelo SEGUNDO par) espera na credencial do PRIMEIRO par.
    await waitForOwnBlockedStatement(h.admin, {
      applicationName: APPLICATION,
      fragment: "FOR UPDATE /* pessoa-credenciais */",
      label: "a conclusão trava a credencial do primeiro par",
      timeoutMs: 20_000,
    });

    // Enquanto o primeiro par está travado, o SEGUNDO ainda está livre → FOR UPDATE NOWAIT passa.
    await assert.doesNotReject(async () => {
      await h.admin.$queryRaw`
        SELECT id FROM local_auth_credentials
        WHERE tenant_id = ${segundo!.tenantId}::uuid AND user_id = ${segundo!.userId}::uuid
        FOR UPDATE NOWAIT
      `;
    }, "T-06: com o primeiro par travado, o segundo ainda não foi tocado (ordem fixa)");

    release();
    await done;

    const outcome = await conclu;
    assert.equal(outcome.status, "fulfilled", `T-06: após soltar, a conclusão termina (${outcome.status === "rejected" ? String(outcome.reason) : ""})`);
  });

  // -----------------------------------------------------------------------------------------------
  test("T-07 link usado nao vale de novo no convite e na recuperacao", async () => {
    const h = await harness();
    const f = await novaFamilia(h, "scf1t7", { pairs: 1 });
    await tornarProvisorias(h, f);
    const [a] = f.orgs;
    const s = await armazenar(h);

    const senha1 = "SenhaNovaT7a!987-Aa";
    const senha2 = "SenhaNovaT7b!987-Aa";

    // convite
    await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
    const invA = s.sent.find((item) => item.purpose === "invitation")!;
    assert.equal((await s.service.acceptInvitation(invA.token, senha1)).tenantId, a!.tenantId, "T-07: convite conclui");
    await assert.rejects(() => s.service.acceptInvitation(invA.token, senha2), (err) => (err as { reason?: string }).reason === "invalid_or_expired_token");
    assert.equal((await login(h, a!.tenantId, f.email, senha1)).status, 200, "T-07: a primeira senha fica (convite)");
    assert.equal((await login(h, a!.tenantId, f.email, senha2)).status, 401, "T-07: a segunda senha não entra (convite)");

    // recuperação
    const g = await novaFamilia(h, "scf1t7b", { pairs: 1 });
    const [ga] = g.orgs;
    await s.service.requestPasswordRecovery(ga!.tenantId, g.email, "t7-rec");
    const recA = s.sent.find((item) => item.purpose === "password_recovery" && item.tenantId === ga!.tenantId)!;
    assert.equal((await s.service.completePasswordRecovery(recA.token, senha1)).tenantId, ga!.tenantId, "T-07: recuperação conclui");
    await assert.rejects(() => s.service.completePasswordRecovery(recA.token, senha2), (err) => (err as { reason?: string }).reason === "invalid_or_expired_token");
    assert.equal((await login(h, ga!.tenantId, g.email, senha1)).status, 200, "T-07: a primeira senha fica (recuperação)");
    assert.equal((await login(h, ga!.tenantId, g.email, senha2)).status, 401, "T-07: a segunda senha não entra (recuperação)");
  });

  // -----------------------------------------------------------------------------------------------
  test("T-08 link vencido nao vale no convite e na recuperacao", async () => {
    const h = await harness();
    const s = await armazenar(h);
    // A restrição do banco exige `expires_at > created_at`; para vencer o link sem errar o CHECK, o
    // `created_at` é empurrado para antes do vencimento (que continua no passado, abaixo do now do consumo).
    const criado = new Date(Date.now() - 120_000);
    const passado = new Date(Date.now() - 60_000);

    // convite
    const f = await novaFamilia(h, "scf1t8", { pairs: 1 });
    await tornarProvisorias(h, f);
    const [a] = f.orgs;
    await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
    const invA = s.sent.find((item) => item.purpose === "invitation")!;
    await h.admin.userInvitation.updateMany({
      where: { tenant_id: a!.tenantId, user_id: a!.userId },
      data: { created_at: criado, expires_at: passado },
    });
    await assert.rejects(() => s.service.acceptInvitation(invA.token, "SenhaNovaT8!987-Aa"), (err) => (err as { reason?: string }).reason === "invalid_or_expired_token");
    assert.equal((await login(h, a!.tenantId, f.email, f.password)).status, 200, "T-08: a senha provisória continua (convite vencido)");

    // recuperação
    const g = await novaFamilia(h, "scf1t8b", { pairs: 1 });
    const [ga] = g.orgs;
    await s.service.requestPasswordRecovery(ga!.tenantId, g.email, "t8-rec");
    const recA = s.sent.find((item) => item.purpose === "password_recovery" && item.tenantId === ga!.tenantId)!;
    await h.admin.passwordRecoveryChallenge.updateMany({
      where: { tenant_id: ga!.tenantId, user_id: ga!.userId },
      data: { created_at: criado, expires_at: passado },
    });
    await assert.rejects(() => s.service.completePasswordRecovery(recA.token, "SenhaNovaT8b!987-Aa"), (err) => (err as { reason?: string }).reason === "invalid_or_expired_token");
    assert.equal((await login(h, ga!.tenantId, g.email, g.password)).status, 200, "T-08: a senha não muda (recuperação vencida)");
  });

  // -----------------------------------------------------------------------------------------------
  test("T-21 convite aberto nao apaga a senha que a pessoa escolheu", async () => {
    const h = await harness();
    const s = await armazenar(h);

    // (1) troca antes do aceite.
    {
      const f = await novaFamilia(h, "scf1t21a", { pairs: 2 });
      await tornarProvisorias(h, f);
      const [a, b] = f.orgs;
      await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
      const invA = s.sent.find((item) => item.purpose === "invitation" && item.tenantId === a!.tenantId)!;

      const session = await login(h, b!.tenantId, f.email, f.password);
      const escolhida = "EscolhidaT21a!987-Aa";
      assert.equal((await trocarSenha(h, String(session.body.data.access_token), f.password, escolhida)).status, 200, "T-21: a pessoa troca a própria senha em B");

      await assert.rejects(() => s.service.acceptInvitation(invA.token, "ConviteT21a!987-Aa"), (err) => (err as { reason?: string }).reason === "invalid_or_expired_token");
      const inv = await h.admin.userInvitation.findFirst({ where: { tenant_id: a!.tenantId, user_id: a!.userId, used_at: { not: null } } });
      assert.equal(inv, null, "T-21: o convite recusado não fica marcado como usado");
      assert.equal((await login(h, a!.tenantId, f.email, escolhida)).status, 200, "T-21: a senha escolhida entra em A");
      assert.equal((await login(h, b!.tenantId, f.email, escolhida)).status, 200, "T-21: a senha escolhida entra em B");
      assert.equal((await login(h, b!.tenantId, f.email, "ConviteT21a!987-Aa")).status, 401, "T-21: a senha do convite não entra");
    }

    // (2) as duas juntas, 15 rodadas, com a trava de credenciais arbitrando.
    for (let rodada = 0; rodada < 15; rodada += 1) {
      const f = await novaFamilia(h, `scf1t21c-${rodada}`, { pairs: 2 });
      await tornarProvisorias(h, f);
      const [a, b] = f.orgs;
      const escolhida = `Escolhida21C${rodada}!987-Aa`;
      const doConvite = `Convite21C${rodada}!987-Aa`;

      await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
      const invA = s.sent.find((item) => item.purpose === "invitation" && item.tenantId === a!.tenantId)!;
      const session = await login(h, b!.tenantId, f.email, f.password);

      // O aceite lança `AccountSecurityError` quando recusado; a troca devolve o status HTTP. Os dois
      // correm juntos e as credenciais travadas arbitram: quem vencer, o outro é recusado (nunca os dois).
      const aceite = captureSettled(s.service.acceptInvitation(invA.token, doConvite));
      const troca = await trocarSenha(h, String(session.body.data.access_token), f.password, escolhida);

      if (troca.status === 200) {
        // A troca da própria senha venceu: a escolhida entra em A e B. O aceite pode ter vencido a
        // trava e concluído ANTES da escrita da troca (neste caso a prova da senha atual, fora da
        // transação, já tinha passado) ou ter sido recusado ao ver a credencial já não-provisória; em
        // ambos os casos o convite NUNCA apaga a senha escolhida (CA-18).
        await aceite;
        assert.equal((await login(h, a!.tenantId, f.email, escolhida)).status, 200, `T-21 rodada ${rodada}: a escolhida está em A`);
        assert.equal((await login(h, b!.tenantId, f.email, escolhida)).status, 200, `T-21 rodada ${rodada}: a escolhida está em B`);
        assert.equal((await login(h, a!.tenantId, f.email, doConvite)).status, 401, `T-21 rodada ${rodada}: o convite não apagou a escolhida`);
      } else {
        // O aceite venceu primeiro: a senha do convite entra; a troca (com a provisória antiga) é recusada.
        const resultado = await aceite;
        assert.equal(resultado.status, "fulfilled", `T-21 rodada ${rodada}: o aceite venceu (troca ${troca.status})`);
        assert.equal((await login(h, a!.tenantId, f.email, doConvite)).status, 200, `T-21 rodada ${rodada}: a senha do convite entrou em A`);
        assert.equal((await login(h, b!.tenantId, f.email, doConvite)).status, 200, `T-21 rodada ${rodada}: a senha do convite entrou em B`);
      }
    }

    // (3) aceite antes da troca.
    {
      const f = await novaFamilia(h, "scf1t21d", { pairs: 2 });
      await tornarProvisorias(h, f);
      const [a, b] = f.orgs;
      await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
      const invA = s.sent.find((item) => item.purpose === "invitation" && item.tenantId === a!.tenantId)!;

      const doConvite = "ConviteT21d!987-Aa";
      assert.equal((await s.service.acceptInvitation(invA.token, doConvite)).tenantId, a!.tenantId, "T-21: aceite antes da troca dá 200 (a senha ainda era provisória)");
      const session = await login(h, b!.tenantId, f.email, doConvite);
      const escolhida = "EscolhidaT21d!987-Aa";
      assert.equal((await trocarSenha(h, String(session.body.data.access_token), doConvite, escolhida)).status, 200, "T-21: depois, a pessoa troca pela senha escolhida");
      assert.equal((await login(h, a!.tenantId, f.email, escolhida)).status, 200, "T-21: a escolhida entra em A");
      assert.equal((await login(h, b!.tenantId, f.email, escolhida)).status, 200, "T-21: a escolhida entra em B");
    }
  });

  // -----------------------------------------------------------------------------------------------
  test("T-22 entrar em outra organizacao nao zera o limite", async () => {
    const h = await harness();

    // (a) 4ª organização de identificador MENOR.
    {
      const f = await novaFamilia(h, "scf1t22a", { pairs: 3 });
      const s = await armazenar(h);
      for (let i = 0; i < 3; i += 1) {
        await s.service.requestPasswordRecovery(f.orgs[i % 3]!.tenantId, f.email, `t22a-${i}`);
      }
      assert.equal(s.sent.length, 3, "T-22(a): 3 e-mails gastos na hora");
      await anexarPar(h, f, "00000000-0000-4000-8000-000000000001");
      for (let i = 0; i < 6; i += 1) {
        await s.service.requestPasswordRecovery(f.orgs[i % 3]!.tenantId, f.email, `t22a-m-${i}`);
      }
      assert.equal(s.sent.length, 3, "T-22(a): entrar numa 4ª organização menor não zera o limite");
    }

    // (b) 4ª organização de identificador MAIOR.
    {
      const f = await novaFamilia(h, "scf1t22b", { pairs: 3 });
      const s = await armazenar(h);
      for (let i = 0; i < 3; i += 1) {
        await s.service.requestPasswordRecovery(f.orgs[i % 3]!.tenantId, f.email, `t22b-${i}`);
      }
      assert.equal(s.sent.length, 3, "T-22(b): 3 e-mails gastos na hora");
      await anexarPar(h, f, "ffffffff-ffff-4fff-bfff-ffffffffffff");
      for (let i = 0; i < 6; i += 1) {
        await s.service.requestPasswordRecovery(f.orgs[i % 3]!.tenantId, f.email, `t22b-m-${i}`);
      }
      assert.equal(s.sent.length, 3, "T-22(b): entrar numa 4ª organização maior não zera o limite");
    }

    // (c) pessoa sem identidade que é ligada no meio da hora.
    {
      const solo: OrgFixture = await createOrgWithUser(h.admin, {
        name: `S1 Solo ${Date.now()}`,
        slug: `scf1-solo-${Date.now().toString(16)}`,
        email: `scf1-solo-${Date.now()}@example.com`,
        password: "SenhaSolo!987-Aa",
      });
      h.tenantIds.push(solo.tenantId);
      const s = await armazenar(h);
      for (let i = 0; i < 3; i += 1) {
        await s.service.requestPasswordRecovery(solo.tenantId, solo.email, `t22c-${i}`);
      }
      assert.equal(s.sent.length, 3, "T-22(c): 3 e-mails gastos na hora sem identidade");

      const identity = await h.admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auth_identities (id, created_at) VALUES (gen_random_uuid(), now()) RETURNING id::text AS id
      `;
      await h.admin.$executeRaw`
        INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
        VALUES (${identity[0]!.id}::uuid, ${solo.tenantId}::uuid, ${solo.userId}::uuid, 'backfill')
      `;
      await anexarParComIdentity(h, identity[0]!.id, "00000000-0000-4000-8000-000000000002", solo.email);
      for (let i = 0; i < 6; i += 1) {
        await s.service.requestPasswordRecovery(solo.tenantId, solo.email, `t22c-m-${i}`);
      }
      assert.equal(s.sent.length, 3, "T-22(c): ligar outra organização no meio da hora não zera o limite");
    }
  });

  async function anexarParComIdentity(h: Arnes, identityId: string, userId: string, email: string): Promise<Pair> {
    const suffix = `scf1i-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const tenant = await h.admin.tenant.create({ data: { name: `S1 I ${suffix}`, slug: `scf1-i-${suffix}` } });
    await h.admin.user.create({
      data: { id: userId, tenant_id: tenant.id, name: `S1 I ${suffix}`, email, status: "active" },
    });
    h.tenantIds.push(tenant.id);
    await h.admin.$executeRaw`
      INSERT INTO auth_identity_links (identity_id, tenant_id, user_id, attached_via)
      VALUES (${identityId}::uuid, ${tenant.id}::uuid, ${userId}::uuid, 'concessao')
    `;
    return { tenantId: tenant.id, userId };
  }

  // -----------------------------------------------------------------------------------------------
  test("T-23 patio sem credencial recebe a mesma senha", async () => {
    const h = await harness();
    const s = await armazenar(h);

    // convite: A tem provisória, B está SEM credencial.
    {
      const f = await novaFamilia(h, "scf1t23a", { pairs: 2 });
      await tornarProvisorias(h, f);
      const [a, b] = f.orgs;
      await h.admin.localAuthCredential.delete({
        where: { tenant_id_user_id: { tenant_id: b!.tenantId, user_id: b!.userId } },
      });

      await s.service.issueInvitation(a!.tenantId, a!.userId, a!.userId);
      const invA = s.sent.find((item) => item.purpose === "invitation")!;
      const nova = "SenhaNovaT23a!987-Aa";
      assert.equal((await s.service.acceptInvitation(invA.token, nova)).tenantId, a!.tenantId, "T-23: convite conclui com irmão sem credencial");
      assert.equal((await login(h, a!.tenantId, f.email, nova)).status, 200, "T-23: a senha passa a valer em A (convite)");
      assert.equal((await login(h, b!.tenantId, f.email, nova)).status, 200, "T-23: o irmão B ganha a mesma senha (convite)");
    }

    // recuperação: A tem credencial, B está SEM credencial.
    {
      const f = await novaFamilia(h, "scf1t23b", { pairs: 2 });
      const [a, b] = f.orgs;
      await h.admin.localAuthCredential.delete({
        where: { tenant_id_user_id: { tenant_id: b!.tenantId, user_id: b!.userId } },
      });

      await s.service.requestPasswordRecovery(a!.tenantId, f.email, "t23-rec");
      const recA = s.sent.find((item) => item.purpose === "password_recovery" && item.tenantId === a!.tenantId)!;
      const nova = "SenhaNovaT23b!987-Aa";
      assert.equal((await s.service.completePasswordRecovery(recA.token, nova)).tenantId, a!.tenantId, "T-23: recuperação conclui com irmão sem credencial");
      assert.equal((await login(h, a!.tenantId, f.email, nova)).status, 200, "T-23: a senha passa a valer em A (recuperação)");
      assert.equal((await login(h, b!.tenantId, f.email, nova)).status, 200, "T-23: o irmão B ganha a mesma senha (recuperação)");
    }
  });
}