// B-USUARIO-TROCA-EMAIL (conserto do GRAVE do voto jtrocaemail-2612) — a confirmação da troca derruba, na MESMA
// transação, todo convite aberto, toda recuperação aberta e todo desafio de segundo fator aberto da pessoa, com as
// MESMAS travas e a MESMA ordem da conclusão de convite/recuperação (corrida inversa serializada). Casos S1, S1b e
// S2 trazidos das sondas do julgador para o ramo, mais a corrida inversa, o desafio de 2º fator e a re-conferência
// da hierarquia na confirmação (quem pediu ainda pode administrar o alvo; senão o pedido não vale e nada muda).
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { administradorDe, desmontarSessaoReal, montarSessaoReal, novaOrganizacao, novoUsuario, papelGlobal, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";

let h: SessaoRealHarness;
let org: { tenantId: string };
let adm: { userId: string; headers: Record<string, string> };
let chg: any;
let sec: any;
const mails: Array<{ k: string; token: string; [chave: string]: unknown }> = [];
const S = Math.random().toString(16).slice(2, 10);

const post = async (p: string, b: unknown, headers: Record<string, string> = {}, method = "POST") => {
  const r = await fetch(`${h.baseUrl}/api/v1${p}`, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(b) });
  const t = await r.text();
  return { status: r.status, t, b: t ? JSON.parse(t) : {} };
};

before(async () => {
  h = await montarSessaoReal(process.env.DATABASE_URL!, { candidatosPeloAdministrador: true });
  org = await novaOrganizacao(h, "revogtroca");
  adm = await administradorDe(h, org.tenantId);
  const [{ getAccountSecurityRootSecret }, a, b, c, d] = await Promise.all([
    import("../src/config/env.js"),
    import("../src/modules/auth/services/email-change.service.js"),
    import("../src/modules/auth/repositories/email-change.repository.js"),
    import("../src/modules/auth/services/account-security.service.js"),
    import("../src/modules/auth/repositories/account-security.repository.js"),
  ]);
  chg = new a.EmailChangeService(new b.PrismaEmailChangeRepository(h.client), { sendConfirmation: async (i: any) => { mails.push({ k: "troca", ...i }); return true; } }, getAccountSecurityRootSecret());
  sec = new c.AccountSecurityService(new d.PrismaAccountSecurityRepository(h.client), { isAvailable: () => true, deliverInvitation: async (i: any) => { mails.push({ k: "convite", ...i }); }, deliverPasswordRecovery: async (i: any) => { mails.push({ k: "recup", ...i }); } } as any, getAccountSecurityRootSecret());
});

after(async () => { if (h) await desmontarSessaoReal(h); });

const ultimo = (k: string) => mails.filter((m) => m.k === k).at(-1)!.token;
const login = (email: string, password: string, tenantId?: string) => post("/auth/login", { email, password, ...(tenantId ? { tenantId } : {}) });

test("S1: convite aberto no e-mail velho não cria senha depois da troca; novo convite entra pelo e-mail novo", async () => {
  const velho = `errado-${S}@example.test`, novo = `certo-${S}@example.test`;
  const u = await novoUsuario(h, org.tenantId, "s1", "viewer");
  await h.admin.localAuthCredential.deleteMany({ where: { user_id: u.userId } }); // pessoa convidada ainda sem senha
  await h.admin.user.update({ where: { id: u.userId }, data: { email: velho } });
  await sec.issueInvitation(org.tenantId, u.userId, adm.userId);
  const conviteVelho = ultimo("convite");
  await chg.request({ tenantId: org.tenantId, userId: u.userId, actorUserId: adm.userId, newEmail: novo });
  const conf = await post("/auth/email-change/confirm", { token: ultimo("troca") });
  assert.equal(conf.status, 200, conf.t);
  const ac = await post("/auth/invitations/accept", { token: conviteVelho, password: "SenhaDoEstranho!9" });
  assert.notEqual(ac.status, 200, `convite do e-mail antigo ainda cria senha: ${ac.status} ${ac.t}`);
  const credVelha = await h.admin.localAuthCredential.findFirst({ where: { user_id: u.userId } });
  assert.equal(credVelha, null, "convite velho recriou credencial depois da troca");
  // A pessoa certa continua tendo como entrar pelo e-mail NOVO pelo fluxo atual: novo convite.
  await sec.issueInvitation(org.tenantId, u.userId, adm.userId);
  const conviteNovo = ultimo("convite");
  assert.notEqual(conviteNovo, conviteVelho);
  const ac2 = await post("/auth/invitations/accept", { token: conviteNovo, password: "SenhaDaCerta!77" });
  assert.equal(ac2.status, 200, ac2.t);
  const cred = await h.admin.localAuthCredential.findFirst({ where: { user_id: u.userId } });
  assert.equal(cred?.email, novo, "credencial recriada com o e-mail velho");
  const entra = await login(novo, "SenhaDaCerta!77");
  assert.equal(entra.status, 200, entra.t);
  const naoEntra = await login(velho, "SenhaDaCerta!77", org.tenantId);
  assert.notEqual(naoEntra.status, 200);
});

test("S1b: criada pela rota com convite aberto no e-mail errado — aceitar o convite velho não vale depois da troca", async () => {
  const velho = `erradob-${S}@example.test`, novo = `certob-${S}@example.test`;
  await papelGlobal(h, "viewer", "tenant");
  const cr = await post("/users", { name: "Pessoa Convidada", email: velho, cpf: "52998224725", roles: ["viewer"], scopes: [{ scope_type: "ORGANIZATION" }] }, adm.headers);
  const id = cr.b.data?.user?.id ?? cr.b.data?.id ?? cr.b.user?.id;
  assert.ok(id, `criar pela rota: ${cr.status} ${cr.t.slice(0, 300)}`);
  await sec.issueInvitation(org.tenantId, id, adm.userId);
  await chg.request({ tenantId: org.tenantId, userId: id, actorUserId: adm.userId, newEmail: novo });
  const conf = await post("/auth/email-change/confirm", { token: ultimo("troca") });
  assert.equal(conf.status, 200, conf.t);
  const ac = await post("/auth/invitations/accept", { token: ultimo("convite"), password: "SenhaDoEstranho!9" });
  assert.notEqual(ac.status, 200, `convite do e-mail antigo ainda cria senha: ${ac.status} ${ac.t}`);
  const l = await login(novo, "SenhaDoEstranho!9");
  assert.notEqual(l.status, 200, "estranho entrou com o e-mail novo e a senha que escolheu pelo link antigo");
});

test("S2: recuperação aberta no e-mail antigo não troca a senha depois da confirmação; o dono segue entrando", async () => {
  const u = await novoUsuario(h, org.tenantId, "s2", "viewer");
  const novo = `certo2-${S}@example.test`;
  await sec.requestPasswordRecovery(org.tenantId, u.email);
  const rec = ultimo("recup");
  await chg.request({ tenantId: org.tenantId, userId: u.userId, actorUserId: adm.userId, newEmail: novo });
  const conf = await post("/auth/email-change/confirm", { token: ultimo("troca") });
  assert.equal(conf.status, 200, conf.t);
  const rc = await post("/auth/password-recovery/complete", { token: rec, password: "SenhaDoEstranho!9" });
  assert.notEqual(rc.status, 200, `recuperação do e-mail antigo ainda troca a senha: ${rc.status} ${rc.t}`);
  const estranho = await login(novo, "SenhaDoEstranho!9");
  assert.notEqual(estranho.status, 200);
  const dono = await login(novo, u.password);
  assert.equal(dono.status, 200, `dono perdeu o acesso pelo e-mail novo: ${dono.status} ${dono.t}`);
});

test("desafio de segundo fator aberto antes da troca é revogado pela confirmação", async () => {
  const u = await novoUsuario(h, org.tenantId, "s2f");
  const novo = `c2f-${S}@example.test`;
  const desafio = await h.admin.mfaLoginChallenge.create({
    data: { tenant_id: org.tenantId, user_id: u.userId, token_hash: Buffer.from(`d-${S}-${u.userId}`).toString("hex").padEnd(64, "0").slice(0, 64), purpose: "verify", origin: "login", expires_at: new Date(Date.now() + 600_000) },
  });
  await chg.request({ tenantId: org.tenantId, userId: u.userId, actorUserId: adm.userId, newEmail: novo });
  assert.equal(await chg.confirm(ultimo("troca")), true);
  const depois = await h.admin.mfaLoginChallenge.findUniqueOrThrow({ where: { id: desafio.id } });
  assert.ok(depois.revoked_at, "desafio de segundo fator aberto sobreviveu à confirmação da troca");
});

test("corrida inversa: aceitar convite e confirmar ao mesmo tempo nunca deixa credencial com o e-mail velho", async () => {
  for (let i = 0; i < 3; i++) {
    const velho = `corrida-${i}-${S}@example.test`, novo = `corridan-${i}-${S}@example.test`;
    const u = await novoUsuario(h, org.tenantId, `ci${i}`);
    await h.admin.localAuthCredential.deleteMany({ where: { user_id: u.userId } });
    await h.admin.user.update({ where: { id: u.userId }, data: { email: velho } });
    await sec.issueInvitation(org.tenantId, u.userId, adm.userId);
    await chg.request({ tenantId: org.tenantId, userId: u.userId, actorUserId: adm.userId, newEmail: novo });
    const [conf, ac] = await Promise.all([
      post("/auth/email-change/confirm", { token: ultimo("troca") }),
      post("/auth/invitations/accept", { token: ultimo("convite"), password: "SenhaDaCorrida!1" }),
    ]);
    assert.equal(conf.status, 200, conf.t);
    const conta = await h.admin.user.findUniqueOrThrow({ where: { id: u.userId } });
    assert.equal(conta.email, novo);
    const cred = await h.admin.localAuthCredential.findFirst({ where: { user_id: u.userId } });
    assert.ok(cred === null || cred.email === novo, `credencial ficou com o e-mail velho: ${cred?.email} (aceite=${ac.status})`);
    const entra = await login(novo, "SenhaDaCorrida!1");
    if (ac.status === 200) assert.equal(entra.status, 200, "aceite venceu a corrida mas a senha não vale no e-mail novo");
    else assert.notEqual(entra.status, 200, `aceite recusado (${ac.status}) mas a senha entrou`);
  }
});

// A re-conferência da hierarquia na confirmação (item 3 do conserto) mora em n5trocaemaild-hierarquia-db.test.ts.
