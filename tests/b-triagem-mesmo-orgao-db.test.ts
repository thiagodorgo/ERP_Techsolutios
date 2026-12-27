import "dotenv/config";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { COMPLETO, desmontarMundoTriagem, linha, linhasDa, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, pedir, pessoa, type MundoTriagem } from "./helpers/triagem-mundo.js";
import type { Pessoa } from "./helpers/work-order-yard.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";

// D-DONO-2612-MESMO-ORGAO-PODE-VER: quem enxerga o pedido lê inteiro o complemento do MESMO órgão, mesmo quando ele cai em
// pátio que a pessoa não alcança. O complemento de outro órgão, no mesmo pátio, segue contado e nunca mostrado.
let preparo: Promise<MundoTriagem> | undefined;
const mundo = () => (preparo ??= montarMundoTriagem(process.env.DATABASE_URL!));
after(async () => {
  const m = await preparo?.catch(() => undefined);
  if (m) await desmontarMundoTriagem(m);
});

// Pedido do órgão do pátio 1, passado pela gestão ao pátio 2.
async function pedidoTransferido(m: MundoTriagem) {
  const operador = await pessoa(m, "operator", { patios: [m.p2] });
  const orgao = await novaCredencial(m, m.unidade, "ORGAO-UM");
  const plate = novaPlaca();
  assert.equal((await pedir(m, orgao, { ...COMPLETO, plate })).status, 200);
  const pedido = (await linhasDa(m, orgao))[0]!;
  const troca = await noConsole(m, m.gestor, "PATCH", `/${pedido.id}/triage`, { expectedUpdatedAt: pedido.updated_at.toISOString(), yardId: m.p2 });
  assert.equal(troca.status, 200);
  return { operador, orgao, plate, id: pedido.id as string };
}

async function avisosDe(m: MundoTriagem, quem: Pessoa, plate: string) {
  const resposta = await requestJson(m.h.baseUrl, "/api/v1/notifications?limit=100", { method: "GET", headers: quem.headers } as never);
  return ((resposta.body as any).data as any[]).filter((aviso) => aviso.type === "authority.removal_new_info" && aviso.message.includes(plate));
}

test("complemento do mesmo órgão em pátio inacessível aparece inteiro, e abrir tira o sinal de novidade", async () => {
  const m = await mundo();
  const { operador, orgao, plate, id } = await pedidoTransferido(m);
  assert.equal((await pedir(m, orgao, { ...COMPLETO, plate, location: "RUA-NOVA", freeText: "COMPLEMENTO-X" })).status, 200);
  const antes = await linha(m, id);
  assert.equal(antes.yard_id, m.p2);
  assert.equal((antes.joined_entries as any[])[0].yardId, m.p1, "o complemento cai no pátio que o operador não alcança");
  assert.notEqual(antes.new_info_at, null);

  const detalhe = await noConsole(m, operador, "GET", `/${id}`);
  assert.equal(detalhe.status, 200);
  assert.match(JSON.stringify(detalhe.body), /COMPLEMENTO-X/);
  assert.equal(detalhe.body.data.joinedHiddenCount, 0);
  assert.equal((await linha(m, id)).new_info_at, null);

  const [aviso] = await avisosDe(m, operador, plate);
  assert.ok(aviso, "o aviso traz a placa do pedido que a pessoa enxerga");
  assert.equal(aviso.sourceId, id);
  assert.equal(aviso.actionUrl, "/patios/pedidos");
});

test("complemento de outro órgão no mesmo pátio inacessível é contado, nunca mostrado, e o aviso só leva ao pedido", async () => {
  const m = await mundo();
  const { operador, plate, id } = await pedidoTransferido(m);
  const outro = await novaCredencial(m, m.unidade, "ORGAO-DOIS");
  assert.equal((await pedir(m, outro, { ...COMPLETO, plate, location: "RUA-DO-OUTRO", freeText: "SEGREDO-DO-OUTRO" })).status, 200);

  const detalhe = await noConsole(m, operador, "GET", `/${id}`);
  assert.equal(detalhe.status, 200);
  assert.doesNotMatch(JSON.stringify(detalhe.body), /SEGREDO-DO-OUTRO|RUA-DO-OUTRO|ORGAO-DOIS/);
  assert.equal(detalhe.body.data.joinedHiddenCount, 1);
  assert.notEqual((await linha(m, id)).new_info_at, null, "abrir sem ler tudo preserva o sinal");

  const [aviso] = await avisosDe(m, operador, plate);
  assert.ok(aviso);
  assert.equal(aviso.sourceId, id);
  assert.equal(aviso.actionUrl, "/patios/pedidos");
  assert.doesNotMatch(JSON.stringify(aviso), new RegExp(`RUA-DO-OUTRO|ORGAO-DOIS|SEGREDO|${m.p1}`));
});
