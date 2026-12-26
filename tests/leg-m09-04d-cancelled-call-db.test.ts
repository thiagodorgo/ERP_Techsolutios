import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { chamar, montarOsPatio, novaOs, novaPessoa } from "./helpers/os-patio-mundo.js";
import { novaPessoa as pessoaEmOrganizacao } from "./helpers/work-order-yard.js";
import { desmontarSessaoReal } from "./helpers/users-seg-desativado-sessao.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

// A semente de credencial segue novaCredencial de triagem-mundo; cada chamado tem OS própria.
test("T-31–T-33: cancelamento da OS e recusa das etapas de chamado cancelado", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL de banco descartável migrado é obrigatório");
  const m = await montarOsPatio(url, "cancelamento-chamado");
  try {
    const gestor = await novaPessoa(m, ["manager"], "empresa");
    const tecnico = await novaPessoa(m, ["field_technician"], "empresa");
    const outro = await novaPessoa(m, ["field_technician"], "empresa");
    const externo = await pessoaEmOrganizacao(m.h, m.outraOrg, "field_technician", "empresa");
    const credential = await m.h.admin.authorityCredential.create({ data: {
      tenant_id: m.org, username: `orgao-${randomUUID()}`, authority_name: "Órgão sintético", password_hash: "sintetico", authority_unit_id: m.unidade1,
    } });
    async function semear(statusOs: string, statusChamado: string) {
      const os = await novaOs(m, "OS sintética", { status: statusOs, yard_id: m.p1 });
      const chamada = await m.h.admin.authorityRemovalRequest.create({ data: {
        tenant_id: m.org, credential_id: credential.id, work_order_id: os, status: statusChamado, ...(statusChamado === "RECEIVED" ? { received_at: new Date(), received_by: gestor.userId } : {}), plate: `T${randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase()}`, yard_id: m.p1,
      } });
      const despacho = await m.h.admin.fieldDispatch.create({ data: {
        tenant_id: m.org, work_order_id: os, operator_user_id: tecnico.userId, status: "accepted", metadata: {},
      } });
      return { os, chamada: chamada.id, despacho: despacho.id };
    }
    async function fotografia(s: { os: string; chamada: string; despacho: string }) {
      return {
        os: await m.h.admin.workOrder.findUniqueOrThrow({ where: { id: s.os } }),
        chamada: await m.h.admin.authorityRemovalRequest.findUniqueOrThrow({ where: { id: s.chamada } }),
        despacho: await m.h.admin.fieldDispatch.findUniqueOrThrow({ where: { id: s.despacho } }),
        eventosOs: await m.h.admin.workOrderEvent.count({ where: { tenant_id: m.org, work_order_id: s.os } }),
        eventosDespacho: await m.h.admin.fieldDispatchEvent.count({ where: { tenant_id: m.org, dispatch_id: s.despacho } }),
        recibos: await m.h.admin.mobileActionReceipt.count({ where: { tenant_id: m.org } }),
      };
    }
    const cancelamento = { reason: "Motivo sintético", financial_decision: "keep" };
    const sucesso = await semear("open", "RECEIVED");
    const resposta = await chamar(m, gestor, `/work-orders/${sucesso.os}/cancel`, "POST", cancelamento);
    assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
    assert.equal((await fotografia(sucesso)).chamada.status, "CANCELLED");

    const falha = await semear("completed", "RECEIVED");
    const antesFalha = await fotografia(falha);
    const recusado = await chamar(m, gestor, `/work-orders/${falha.os}/cancel`, "POST", cancelamento);
    assert.equal(recusado.status, 422, JSON.stringify(recusado.body));
    assert.deepEqual(await fotografia(falha), antesFalha);

    // O evento é posterior à atualização do chamado; a falha deve reverter a transação inteira.
    const atomica = await semear("open", "RECEIVED");
    const antesAtomica = await fotografia(atomica);
    const sufixo = randomUUID().replaceAll("-", "");
    const funcao = `teste_cancelamento_${sufixo}`;
    const gatilho = `teste_cancelamento_${sufixo}`;
    try {
      await m.h.admin.$executeRawUnsafe(`CREATE FUNCTION ${funcao}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.work_order_id = '${atomica.os}'::uuid THEN RAISE EXCEPTION 'falha sintetica no evento'; END IF; RETURN NEW; END $$`);
      await m.h.admin.$executeRawUnsafe(`CREATE TRIGGER ${gatilho} BEFORE INSERT ON work_order_events FOR EACH ROW EXECUTE FUNCTION ${funcao}()`);
      const erro = await chamar(m, gestor, `/work-orders/${atomica.os}/cancel`, "POST", cancelamento);
      // O erro lançado pelo gatilho sai como 400 pelo contrato; o que se prova aqui é que nada ficou gravado.
      assert.equal(erro.status, 400, JSON.stringify(erro.body));
      assert.deepEqual(await fotografia(atomica), antesAtomica);
    } finally {
      await m.h.admin.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${gatilho} ON work_order_events`);
      await m.h.admin.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${funcao}()`);
    }
    // A chamada cancelada convive com despacho ativo: a guarda precisa agir antes da FSM.
    const ativo = await semear("open", "CANCELLED");
    const antes = await fotografia(ativo);
    const caminho = `/operations/dispatches/${ativo.despacho}/status`;
    const rest = await chamar(m, tecnico, caminho, "PATCH", { status: "arrived" });
    assert.deepEqual([rest.status, rest.body.error?.reason], [409, "call_cancelled"]);
    assert.deepEqual(await fotografia(ativo), antes);
    const sync = async (quem: typeof tecnico) => chamar(m, quem, "/mobile/sync/work-order-actions", "POST", {
      actions: [{ client_action_id: randomUUID(), type: "field_dispatch.status_change", payload: { dispatch_id: ativo.despacho, status: "arrived" } }],
    });
    const offline = await sync(tecnico);
    assert.equal(offline.status, 200);
    assert.equal(offline.body.data.conflicts.length, 1);
    assert.equal(offline.body.data.conflicts[0].error.reason, "call_cancelled");
    assert.deepEqual(await fotografia(ativo), antes);

    const naoDesignado = await chamar(m, outro, caminho, "PATCH", { status: "arrived" });
    assert.deepEqual([naoDesignado.status, naoDesignado.body.error?.reason], [403, "not_assigned_to_actor"]);
    const deFora = await chamar(m, externo, caminho, "PATCH", { status: "arrived" });
    assert.equal(deFora.status, 404);
    const offlineOutro = await sync(outro);
    assert.equal(offlineOutro.body.data.conflicts[0].error.reason, "not_assigned_to_actor");
    const offlineFora = await sync(externo);
    assert.equal(offlineFora.body.data.rejected[0].error.reason, "not_found");
    assert.deepEqual(await fotografia(ativo), antes);
  } finally {
    await desmontarSessaoReal(m.h);
  }
});
