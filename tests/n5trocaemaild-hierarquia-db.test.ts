// B-USUARIO-TROCA-EMAIL (conserto, item 3 do mandato n5) — a confirmação confere DE NOVO se quem pediu ainda pode
// administrar aquela pessoa; se não pode, o pedido não vale e nada muda (nem o consumo do pedido).
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { administradorDe, desmontarSessaoReal, montarSessaoReal, novaOrganizacao, novoUsuario, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";

let h: SessaoRealHarness;
let org: { tenantId: string };
let adm: { userId: string; headers: Record<string, string> };
let chg: any;
const mails: Array<{ k: string; token: string }> = [];
const S = Math.random().toString(16).slice(2, 10);

const post = async (p: string, b: unknown) => {
  const r = await fetch(`${h.baseUrl}/api/v1${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  const t = await r.text();
  return { status: r.status, t };
};

before(async () => {
  h = await montarSessaoReal(process.env.DATABASE_URL!, { candidatosPeloAdministrador: true });
  org = await novaOrganizacao(h, "hierarquia");
  adm = await administradorDe(h, org.tenantId);
  const [{ getAccountSecurityRootSecret }, a, b] = await Promise.all([
    import("../src/config/env.js"),
    import("../src/modules/auth/services/email-change.service.js"),
    import("../src/modules/auth/repositories/email-change.repository.js"),
  ]);
  chg = new a.EmailChangeService(new b.PrismaEmailChangeRepository(h.client), { sendConfirmation: async (i: any) => { mails.push({ k: "troca", ...i }); return true; } }, getAccountSecurityRootSecret());
});

after(async () => { if (h) await desmontarSessaoReal(h); });

test("gestor que perdeu o papel entre o pedido e a confirmação não confirma: o pedido não vale e nada muda", async () => {
  const alvo = await novoUsuario(h, org.tenantId, "i3a");
  const gestor = await novoUsuario(h, org.tenantId, "i3g", "legacy_unit_manager");
  await h.admin.userAccessScope.create({ data: { tenant_id: org.tenantId, user_id: gestor.userId, scope_type: "ORGANIZATION", created_by: gestor.userId, updated_by: gestor.userId } });
  // AJUSTE-PEQUENO-SEM-EMENDA (dado, G3 do voto jtrocaemail-2612): em produção o pedido só chega ao
  // repositório pela rota, que exige users.manage EFETIVA; o teste chama o serviço direto e o papel do
  // gestor nascia nu. Ele recebe users.manage pelo mesmo idioma do administradorDe (rolePermission);
  // perder o papel entre o pedido e a confirmação leva a permissão junto — o intento do teste segue intacto.
  const papelGestor = await h.admin.role.findFirstOrThrow({ where: { tenant_id: org.tenantId, key: "legacy_unit_manager" } });
  const usersManage = await h.admin.permission.upsert({ where: { key: "users.manage" }, update: {}, create: { key: "users.manage", description: "Permissão users.manage" } });
  await h.admin.rolePermission.upsert({
    where: { role_id_permission_id: { role_id: papelGestor.id, permission_id: usersManage.id } },
    update: {},
    create: { role_id: papelGestor.id, permission_id: usersManage.id },
  });
  const novo = `i3-${S}@example.test`;
  await chg.request({ tenantId: org.tenantId, userId: alvo.userId, actorUserId: gestor.userId, newEmail: novo });
  const token = mails.filter((m) => m.k === "troca").at(-1)!.token;
  // Entre o pedido e a confirmação, o gestor perde o papel: já não pode administrar o alvo.
  await h.admin.userRoleAssignment.deleteMany({ where: { tenant_id: org.tenantId, user_id: gestor.userId } });
  const conf = await post("/auth/email-change/confirm", { token });
  assert.notEqual(conf.status, 200, `confirmação seguiu válida sem hierarquia: ${conf.status} ${conf.t}`);
  const conta = await h.admin.user.findUniqueOrThrow({ where: { id: alvo.userId } });
  assert.equal(conta.email, alvo.email, "e-mail mudou sem o pedido valer");
  const linhas = await h.admin.$queryRaw<Array<{ used_at: Date | null }>>`SELECT used_at FROM user_email_changes WHERE tenant_id = ${org.tenantId}::uuid AND user_id = ${alvo.userId}::uuid`;
  assert.equal(linhas[0]?.used_at, null, "pedido foi consumido mesmo sem valer");
});

test("administrador que pediu segue confirmando (controle: a re-conferência não bloqueia o pedido válido)", async () => {
  const alvo = await novoUsuario(h, org.tenantId, "i3ok");
  const novo = `i3ok-${S}@example.test`;
  await chg.request({ tenantId: org.tenantId, userId: alvo.userId, actorUserId: adm.userId, newEmail: novo });
  const conf = await post("/auth/email-change/confirm", { token: mails.filter((m) => m.k === "troca").at(-1)!.token });
  assert.equal(conf.status, 200, conf.t);
  const conta = await h.admin.user.findUniqueOrThrow({ where: { id: alvo.userId } });
  assert.equal(conta.email, novo);
});
