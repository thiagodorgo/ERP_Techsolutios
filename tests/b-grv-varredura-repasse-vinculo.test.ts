import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { abrirArnesDoGate, TODOS_OS_MODULOS, type ArnesDoGate } from "./helpers/san3-18-gate.js";

// Complemento da varredura de dinheiro (tests/b-grv-varredura-dinheiro.test.ts): o censo só acusa rota nova; aqui a prova
// é o conteúdo. Repasse do pátio e vínculo da OS ao processo, no app real, com valor semeado, para todo papel que não vê
// valores e para o Operador de pátio. Controle: quem pode ver recebe o percentual e o valor cobrado, então o dado existe.
const CONTA = "conta-sentinela-repasse";
const PERCENTUAL = "37.41";
const VALOR_COBRADO = "1234567";
const PAPEL_DE_DEBITO = "legacy_yard_operator";

let gate: ArnesDoGate;
let papeis: string[] = [];
let permissoes: Record<string, readonly string[]> = {};
before(async () => {
  gate = await abrirArnesDoGate();
  ({ ROLE_PERMISSIONS: permissoes } = await import("../src/modules/core-saas/permissions/catalog.js"));
  papeis = Object.keys(permissoes).filter((papel) => permissoes[papel]!.includes("impound:read") && !permissoes[papel]!.includes("charging:read"));
  papeis.push(PAPEL_DE_DEBITO);
  assert.ok(papeis.length >= 3, "a lista de papéis sem valor não pode esvaziar");
});
after(async () => { await gate.fechar(); });

async function organizacao() {
  const [{ getMemoryYardRepositoryForTests }, { getMemoryUserAccessScopeStoreForTests }] = await Promise.all([
    import("../src/modules/yard/yard.service.js"), import("../src/modules/core-saas/services/user-access-scope.service.js"),
  ]);
  const org = gate.criarOrganizacao(TODOS_OS_MODULOS);
  const patio = await getMemoryYardRepositoryForTests().createYard({ tenantId: org.id, branchId: randomUUID(), name: "Pátio", address: "Endereço", timezone: "UTC" });
  const entrar = async (papel: string) => {
    const pessoa = gate.criarUsuario(org.id, [papel]);
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: org.id, userId: pessoa.id, actorUserId: pessoa.id, scopes: [{ scopeType: "YARD", resourceId: patio.id }] });
    return gate.token({ tenantId: org.id, userId: pessoa.id, email: pessoa.email, roles: [papel] });
  };
  return { org, patio, entrar };
}

test("repasse do pátio: quem não vê valores não recebe percentual, conta nem recebedor em nenhuma rota", async () => {
  const { patio, entrar } = await organizacao();
  const raiz = `/api/v1/payouts/yards/${patio.id}`;
  const financeiro = await entrar("finance");
  const recebedor = await gate.chamar("POST", `${raiz}/recipients`, { token: financeiro, body: { displayName: "Recebedor sentinela", paymentAccountRef: CONTA, effectiveFrom: "2026-01-01T00:00:00.000Z" } });
  assert.equal(recebedor.status, 201, JSON.stringify(recebedor.body));
  const id = recebedor.body.id as string;
  assert.equal((await gate.chamar("POST", `${raiz}/recipients/${id}/confirm-account`, { token: financeiro })).status, 200);
  const regra = await gate.chamar("POST", `${raiz}/rules`, { token: financeiro, body: { scope: "YARD", recipientId: id, percentage: PERCENTUAL, reason: "configuração", effectiveFrom: "2026-01-01T00:00:00.000Z" } });
  assert.equal(regra.status, 201, JSON.stringify(regra.body));
  assert.equal((await gate.chamar("POST", `${raiz}/rules/${regra.body.id}/activate`, { token: financeiro, body: { reason: "ativação" } })).status, 200);
  const controle = await gate.chamar("GET", `${raiz}/rules?scope=YARD`, { token: financeiro });
  assert.ok(JSON.stringify(controle.body).includes(PERCENTUAL), "controle: o Financeiro vê o percentual semeado");

  const rotas: ReadonlyArray<readonly [string, string, number]> = [
    ["GET", "", 404], // o caminho puro só tem camadas de sessão, sem rota própria
    ["GET", "/recipients", 403], ["GET", "/rules?scope=YARD", 403], ["POST", "/recipients", 403], ["POST", "/rules", 403],
    ["POST", `/recipients/${id}/confirm-account`, 403], ["POST", `/rules/${regra.body.id}/activate`, 403],
  ];
  for (const papel of papeis) {
    const token = await entrar(papel);
    for (const [metodo, sufixo, status] of rotas) {
      const resposta = await gate.chamar(metodo, `${raiz}${sufixo}`, { token });
      const texto = JSON.stringify(resposta.body);
      assert.equal(resposta.status, status, `${papel} ${metodo} ${sufixo}: ${texto}`);
      for (const proibido of [CONTA, PERCENTUAL, id, "Recebedor sentinela"]) assert.equal(texto.includes(proibido), false, `${papel} ${metodo} ${sufixo} trouxe ${proibido}`);
    }
  }
});

test("vínculo da OS ao processo: a resposta tem só quatro campos, sem o valor cobrado nem outro dinheiro", async () => {
  const { org, patio, entrar } = await organizacao();
  const [{ getMemoryImpoundRepositoryForTests }, { getMemoryWorkOrderRepositoryForTests }, { getMemoryJurisdictionRepositoryForTests }, { getMemoryServiceCatalogRepositoryForTests }] = await Promise.all([
    import("../src/modules/impound/impound.service.js"), import("../src/modules/work-orders/work-order.service.js"),
    import("../src/modules/jurisdiction/jurisdiction.service.js"), import("../src/modules/service-catalog/service-catalog.service.js"),
  ]);
  const tenantId = org.id;
  const perfil = await getMemoryJurisdictionRepositoryForTests().createProfile({ tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60, auctionEdictBusinessDays: 15, dailyModel: "ROLLING_24H", dailyCap: "SIX_MONTHS", releaseRequirements: [] });
  const servico = await getMemoryServiceCatalogRepositoryForTests().create({ tenantId, name: "Remoção", requiresDestination: false, status: "active", custodyProfileId: perfil.id });
  const admin = await entrar("tenant_admin");
  let vinculados = 0;
  for (const papel of papeis) {
    const processo = await getMemoryImpoundRepositoryForTests().createProcess({ tenantId, profileId: perfil.id, yardId: patio.id, vehicleUnidentified: true, originAuthority: "Autoridade", openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL" }, occurredAt: new Date() } });
    const os = await getMemoryWorkOrderRepositoryForTests().create({ tenantId, title: "Remoção", code: randomUUID(), priority: "medium", status: "completed", yardId: patio.id, serviceCatalogId: servico.id });
    const raiz = `/api/v1/impound-processes/${processo.id}`;
    await getMemoryImpoundRepositoryForTests().appendEvent({ tenantId, processId: processo.id, event: { type: "CHARGE_ACCRUAL", payload: { quantity: "1", unitAmount: VALOR_COBRADO, totalAmount: VALOR_COBRADO, currency: "BRL" }, occurredAt: new Date() } });
    const controle = await gate.chamar("GET", `${raiz}/events`, { token: admin });
    assert.ok(JSON.stringify(controle.body).includes(VALOR_COBRADO), `controle: o administrador vê o valor cobrado: ${JSON.stringify(controle.body)}`);
    const resposta = await gate.chamar("PUT", `${raiz}/service-order-link`, { token: await entrar(papel), body: { service_order_id: os.id } });
    const texto = JSON.stringify(resposta.body);
    assert.equal(texto.includes(VALOR_COBRADO), false, papel);
    if (!permissoes[papel]!.includes("impound:update")) {
      assert.equal(resposta.status, 403, `${papel}: ${texto}`);
      continue;
    }
    assert.equal(resposta.status, 200, `${papel}: ${texto}`);
    assert.deepEqual(Object.keys(resposta.body), ["data"]);
    assert.deepEqual(Object.keys(resposta.body.data).sort(), ["linkedAt", "linkedBy", "processId", "serviceOrderId"], papel);
    vinculados += 1;
  }
  assert.ok(vinculados >= 1, "verde vazio: nenhum papel sem valor chegou a vincular");
});
