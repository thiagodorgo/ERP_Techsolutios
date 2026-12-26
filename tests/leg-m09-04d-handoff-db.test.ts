import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { chamar, montarOsPatio, novaOs, novaPessoa } from "./helpers/os-patio-mundo.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

test("T-34 handoff HTTP respeita permissão e alcance de pátio", async () => {
  assert.ok(process.env.DATABASE_URL);
  const m = await montarOsPatio(process.env.DATABASE_URL, "handoff");
  try {
    const permitido = await novaPessoa(m, ["manager"], { patios: [m.p1] });
    const outroPatio = await novaPessoa(m, ["manager"], { patios: [m.p2] });
    const semPermissao = await novaPessoa(m, ["field_technician"], { patios: [m.p1] });
    const os = await novaOs(m, "OS sintética", { yard_id: m.p1 });
    const credential = await m.h.admin.authorityCredential.create({ data: {
      tenant_id: m.org, username: `orgao-${randomUUID()}`, authority_name: "Órgão sintético", password_hash: "sintetico", authority_unit_id: m.unidade1,
    } });
    const chamado = await m.h.admin.authorityRemovalRequest.create({ data: {
      tenant_id: m.org, credential_id: credential.id, work_order_id: os, status: "RECEIVED", received_at: new Date(), received_by: permitido.userId,
      plate: `T${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`, yard_id: m.p1,
    } });
    const rota = `/authority-removals/${chamado.id}/handoff`;
    const sucesso = await chamar(m, permitido, rota);
    assert.equal(sucesso.status, 200, JSON.stringify(sucesso.body));
    assert.equal(sucesso.body.data.call.id, chamado.id);
    const fora = await chamar(m, outroPatio, rota);
    assert.equal(fora.status, 404, JSON.stringify(fora.body));
    const negado = await chamar(m, semPermissao, rota);
    assert.equal(negado.status, 403, JSON.stringify(negado.body));
  } finally {
    await desmontarSessaoReal(m.h);
  }
});
