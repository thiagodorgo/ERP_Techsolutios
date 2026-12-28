import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { administradorDe, completarSegundoFator, novaOrganizacao, novoUsuario } from "./helpers/users-seg-desativado-sessao.js";
import { dropDisposableGlobalRoles, ensureSharedGlobalRole, withPlatformAdminFixtureLock } from "./helpers/shared-global-roles.js";
import { call, desmontarArnes, login, montarArnes, novaFamilia, type Arnes } from "./bapporg2s_familia-helper.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
let h: Arnes; let chg: any; let sec: any; const mails: any[] = [];
const S = Math.random().toString(16).slice(2, 10);
const ultimo = (k: string) => mails.filter((m) => m.k === k).at(-1)!.token as string;
const motivo = (r: any) => `${r.status} ${r.body?.error?.reason ?? r.body?.error?.code ?? ""}`.trim();

before(async () => {
  h = await montarArnes(process.env.DATABASE_URL!);
  const [{ getAccountSecurityRootSecret }, a, b, c, d] = await Promise.all([import("../src/config/env.js"), import("../src/modules/auth/services/email-change.service.js"), import("../src/modules/auth/repositories/email-change.repository.js"), import("../src/modules/auth/services/account-security.service.js"), import("../src/modules/auth/repositories/account-security.repository.js")]);
  chg = new a.EmailChangeService(new b.PrismaEmailChangeRepository(h.client), { sendConfirmation: async (i: any) => { mails.push({ k: "troca", ...i }); return true; } }, getAccountSecurityRootSecret());
  sec = new c.AccountSecurityService(new d.PrismaAccountSecurityRepository(h.client), { isAvailable: () => true, deliverInvitation: async (i: any) => { mails.push({ k: "convite", ...i }); }, deliverPasswordRecovery: async (i: any) => { mails.push({ k: "recup", ...i }); } } as any, getAccountSecurityRootSecret());
});
after(async () => { if (h) await desmontarArnes(h); });

// Quem administra `tenantId` troca o e-mail do alvo para a caixa DELE, confirma e recupera a senha. Tudo pelas rotas,
// menos a leitura do token (o e-mail, que cairia na caixa de quem ataca).
async function tomar(tenantId: string, alvo: string, adm: { userId: string; headers: Record<string, string> }, caixa: string, senha: string) {
  const reset = await call(h, `/api/v1/auth/users/${alvo}/reset-password`, { method: "POST", headers: adm.headers, body: {} });
  const pedido = await call(h, `/api/v1/users/${alvo}/email-change`, { method: "POST", headers: adm.headers, body: { email: caixa } });
  const r: any = { controleResetSenha: motivo(reset), pedidoPelaRota: motivo(pedido) };
  if (pedido.status !== 202) return r;
  await chg.request({ tenantId, userId: alvo, actorUserId: adm.userId, newEmail: caixa });
  r.confirmar = motivo(await call(h, "/api/v1/auth/email-change/confirm", { method: "POST", body: { token: ultimo("troca") } }));
  const antes = mails.length;
  await sec.requestPasswordRecovery(tenantId, caixa);
  if (mails.length === antes) { r.recuperacao = "nenhum link"; return r; }
  r.recuperacao = motivo(await call(h, "/api/v1/auth/password-recovery/complete", { method: "POST", body: { token: ultimo("recup"), password: senha } }));
  return r;
}
async function entra(tenantId: string, email: string, senha: string) {
  const l = await login(h, tenantId, email, senha);
  if (l.status === 401 && l.body?.error?.challenge_token) {
    const f = await completarSegundoFator(h.baseUrl, email, l.body.error);
    return { login: motivo(l), depoisDo2oFator: motivo(f), entrou: f.status === 200 };
  }
  return { login: motivo(l), entrou: l.status === 200 };
}

test("P1 mesmo grupo: administrador do pátio X não toma a conta da pessoa no pátio Y, onde ela é administradora", async () => {
  const f = await novaFamilia(h, "p1", { pairs: 2 });
  const [x, y] = f.orgs as any;
  await administradorDe(h, y.tenantId);
  const papelY = await h.admin.role.findFirstOrThrow({ where: { tenant_id: y.tenantId, key: "tenant_admin" } });
  await h.admin.userRoleAssignment.create({ data: { tenant_id: y.tenantId, user_id: y.userId, role_id: papelY.id } });
  const adm = await administradorDe(h, x.tenantId);
  const antes = await login(h, y.tenantId, f.email, "SenhaDoAtacante!9");
  const r = await tomar(x.tenantId, x.userId, adm, `caixa-p1-${S}@example.test`, "SenhaDoAtacante!9");
  const e = await entra(y.tenantId, f.email, "SenhaDoAtacante!9");
  console.log("P1", JSON.stringify({ ...r, senhaDoAtacanteAntes: motivo(antes), noOutroPatio: e }));
  assert.equal(e.entrou, false, "tomou a conta de administrador em outro pátio");
});

test("P2 fora do grupo: administrador de Y não toma a conta da pessoa em X, organização sem relação", async () => {
  const f = await novaFamilia(h, "p2", { pairs: 2, inGroup: [false, false] });
  const [x, y] = f.orgs as any;
  const adm = await administradorDe(h, y.tenantId);
  const r = await tomar(y.tenantId, y.userId, adm, `caixa-p2-${S}@example.test`, "SenhaDoAtacante!9");
  const e = await entra(x.tenantId, f.email, "SenhaDoAtacante!9");
  console.log("P2", JSON.stringify({ ...r, naOutraOrganizacao: e }));
  assert.equal(e.entrou, false, "tomou a conta em outra organização");
});

test("P3 alvo com papel de plataforma: administrador da organização não toma a conta", async () => {
  const org = await novaOrganizacao(h, "p3", { roleKey: "viewer" });
  const alvo = await novoUsuario(h, org.tenantId, "p3");
  await h.admin.userRoleAssignment.deleteMany({ where: { user_id: alvo.userId } });
  await withPlatformAdminFixtureLock(h.admin, async () => {
    const papel = await ensureSharedGlobalRole(h.admin, { key: "platform_admin", scope: "platform" });
    try {
      await h.admin.userRoleAssignment.create({ data: { tenant_id: org.tenantId, user_id: alvo.userId, role_id: papel.id } });
      const adm = await administradorDe(h, org.tenantId);
      const caixa = `caixa-p3-${S}@example.test`;
      const r = await tomar(org.tenantId, alvo.userId, adm, caixa, "SenhaDoAtacante!9");
      const e = await entra(org.tenantId, caixa, "SenhaDoAtacante!9");
      console.log("P3", JSON.stringify({ ...r, comoPlataforma: e }));
      assert.equal(e.entrou, false, "tomou a conta de papel de plataforma");
    } finally {
      await h.admin.userRoleAssignment.deleteMany({
        where: { tenant_id: org.tenantId, user_id: alvo.userId, role_id: papel.id },
      });
      if (papel.created) {
        const deleted = await dropDisposableGlobalRoles(h.admin, [papel.id]);
        assert.deepEqual(deleted, [papel.id], "P3 limpa o papel global descartável antes de liberar o banco");
      }
    }
  });
});

test("P4 quem pediu foi desativado antes da confirmação: o pedido não vale", async () => {
  const org = await novaOrganizacao(h, "p4", { roleKey: "viewer" });
  const alvo = await novoUsuario(h, org.tenantId, "p4");
  const adm = await administradorDe(h, org.tenantId);
  const caixa = `caixa-p4-${S}@example.test`;
  await chg.request({ tenantId: org.tenantId, userId: alvo.userId, actorUserId: adm.userId, newEmail: caixa });
  await h.admin.user.update({ where: { id: adm.userId }, data: { status: "inactive" } });
  const c = await call(h, "/api/v1/auth/email-change/confirm", { method: "POST", body: { token: ultimo("troca") } });
  const conta = await h.admin.user.findUniqueOrThrow({ where: { id: alvo.userId } });
  console.log("P4", JSON.stringify({ confirmar: motivo(c), emailMudou: conta.email === caixa }));
  assert.notEqual(conta.email, caixa, "pedido de administrador desativado valeu");
});

test("P5 quem pediu perdeu users.manage (negação individual) antes da confirmação: o pedido não vale", async () => {
  const org = await novaOrganizacao(h, "p5", { roleKey: "viewer" });
  const alvo = await novoUsuario(h, org.tenantId, "p5");
  const adm = await administradorDe(h, org.tenantId);
  const caixa = `caixa-p5-${S}@example.test`;
  await chg.request({ tenantId: org.tenantId, userId: alvo.userId, actorUserId: adm.userId, newEmail: caixa });
  const p = await h.admin.permission.findUniqueOrThrow({ where: { key: "users.manage" } });
  await h.admin.rolePermission.deleteMany({ where: { permission_id: p.id, role: { tenant_id: org.tenantId } } });
  const c = await call(h, "/api/v1/auth/email-change/confirm", { method: "POST", body: { token: ultimo("troca") } });
  const conta = await h.admin.user.findUniqueOrThrow({ where: { id: alvo.userId } });
  console.log("P5", JSON.stringify({ confirmar: motivo(c), emailMudou: conta.email === caixa }));
  assert.notEqual(conta.email, caixa, "pedido de quem perdeu a permissão valeu");
});

test("P6 outra organização: pedir e cancelar respondem como o inexistente", async () => {
  const a = await novaOrganizacao(h, "p6a", { roleKey: "viewer" }), b = await novaOrganizacao(h, "p6b", { roleKey: "viewer" });
  const alvo = await novoUsuario(h, b.tenantId, "p6"), adm = await administradorDe(h, a.tenantId);
  const out: any = {};
  for (const [n, id] of [["outraOrg", alvo.userId], ["inexistente", "00000000-0000-4000-8000-000000000001"], ["proprio", adm.userId]] as const) {
    out[n] = [motivo(await call(h, `/api/v1/users/${id}/email-change`, { method: "POST", headers: adm.headers, body: { email: `z-${S}@example.test` } })), motivo(await call(h, `/api/v1/users/${id}/email-change`, { method: "DELETE", headers: adm.headers }))];
  }
  const n = await h.admin.$queryRaw<any[]>`SELECT count(*)::int AS n FROM user_email_changes WHERE user_id = ${alvo.userId}::uuid`;
  console.log("P6", JSON.stringify({ ...out, linhas: n[0].n }));
  assert.deepEqual(out.outraOrg, out.inexistente); assert.equal(n[0].n, 0); assert.ok(out.proprio.every((x: string) => x.startsWith("403")));
});
