import assert from "node:assert/strict";
import test from "node:test";

import { toAuthorityCallsPageDto, toAuthorityRemovalUnderReviewDto } from "../src/modules/authority/authority-portal.dto.js";
import { toMyRequestDto, type MyRequestRow } from "../src/modules/authority/authority-mobile-my-requests.js";
import { abrir, type Server } from "./helpers/authority-portal-dom.js";

// Book 07 (D2, D3, D4) no portal REAL (main.ts + api.ts).

async function portal(joined: boolean) {
  const server: Server = (path) => {
    const id = path.split("/").at(-1)!;
    if (id === "challenge") return { data: { challengeId: "c", salt: "s", difficulty: 1, expiresAt: "2099-01-01T00:00:00.000Z" } };
    if (id === "login") return { data: { session: "sessao-de-teste", authorityName: "Órgão", locationNoticeRequired: false } };
    if (id === "location-notice") return { data: { version: "1", notice: "Aviso.", accepted: true, locationNoticeRequired: false } };
    if (id === "queues") return { data: { queues: [] } };
    if (id === "yards") return { data: { items: [], defaultYardId: null } };
    if (id === "removals") return { data: { received: true, joined } };
    return { data: toAuthorityCallsPageDto({ items: [], total: 0, summary: { waiting: 0, on_the_way: 0, arrived: 0, closed: 0 } }, { limit: 20, offset: 0 }, new Date()) };
  };
  const tela = await abrir(server);
  await tela.press("Solicitar remoção");
  return tela;
}

async function enviar(tela: Awaited<ReturnType<typeof portal>>) {
  tela.root.all((el) => el.tag === "form")[0]!.fire("submit");
  await tela.tick(-1);
}

test("B07-D2 o portal envia o pedido sem placa e diz que a equipe completa", async () => {
  const tela = await portal(false);
  assert.match(tela.root.textContent, /Sem a placa o pedido também é aceito/);
  await enviar(tela);
  assert.match(tela.root.textContent, /Solicitação registrada.*Sem a placa, a nossa equipe completa/);
  assert.doesNotMatch(tela.root.textContent, /Já havia um pedido/);
});

test("B07-D4 o portal avisa quando o pedido foi juntado a um em andamento", async () => {
  const tela = await portal(true);
  await enviar(tela);
  assert.match(tela.root.textContent, /Já havia um pedido seu em andamento para esta placa\. As informações foram juntadas a ele\./);
});

test("B07-D3 servidor distingue em análise de aceito aguardando o guincho", () => {
  assert.equal(toAuthorityRemovalUnderReviewDto().statusLabel, "Pedido recebido, em análise");
  assert.deepEqual(
    [toAuthorityRemovalUnderReviewDto(true).status, toAuthorityRemovalUnderReviewDto(true).statusLabel],
    ["awaiting_tow", "Pedido aceito, aguardando o guincho"],
  );
  const row = (workOrderId: string | null, workOrderStatus: string | null) => toMyRequestDto({
    status: "RECEIVED", workOrderId, workOrderStatus, added: [], written: null, requestedAt: new Date(), hasCoordinates: true,
  } as unknown as MyRequestRow);
  assert.equal(row("os", "open").awaiting_tow, true);
  assert.equal(row("os", "completed").awaiting_tow, undefined);
  assert.equal(row(null, null).awaiting_tow, undefined);
});
