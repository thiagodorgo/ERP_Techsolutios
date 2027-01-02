import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { buildPatioSulAwsStyle, awsStyleDescriptorUrl } from "../frontend/src/modules/operations/map/map/mapStyle.js";
import { parseApiBase } from "../portals/authority-portal/build-config.js";
import { buildPortalMapStyle, loadPortalMapStyle, mapStyleUrl } from "../portals/authority-portal/src/map-style.js";
import { toAuthorityCallsPageDto } from "../src/modules/authority/authority-portal.dto.js";
import { abrir, portal, settle, SESSION, type El, type Extras, type Reply, type Server } from "./helpers/authority-portal-dom.js";

// Portal da autoridade: o Início (mapa, endereço, pedido a um toque e três chamados), as fotos do pedido, o menu e o endereço do
// serviço no build. O portal é o REAL (main.ts + api.ts), num DOM mínimo.

const NOW = new Date("2027-01-02T12:00:00.000Z");
const AQUI = { latitude: -23.55, longitude: -46.63 };
/** Desloca para o norte em metros. */
const perto = (meters: number) => ({ latitude: AQUI.latitude + meters / 111_320, longitude: AQUI.longitude });
const ENDERECO = "/portal/v1/authority/location/address";
const REF = "0b6f2c1e-0d3a-4a51-9a77-0a7f5b0c9d11";

type Mundo = {
  chamados: number | Reply | Promise<Reply>;
  endereco: Reply | Promise<Reply>;
  podeFoto: boolean | undefined;
  fotos: Reply[];
  pedido: Reply;
  position: { latitude: number; longitude: number } | { code: number };
  agora: number;
};

const situations = ["waiting", "on_the_way", "arrived", "closed"] as const;
const chamado = (index: number) => ({
  callRef: `ref-${index}`, plate: `TST${index}A00`, requestedAt: new Date(NOW.getTime() - index * 60_000),
  callStatus: "OPEN", situation: situations[index % 4]!, dispatch: null, timeline: [], authorityArrivalConfirmedAt: null,
});

async function portalAberto(mudanca: Partial<Mundo> = {}, extras: Partial<Extras> = {}) {
  const mundo: Mundo = {
    chamados: 0, endereco: { data: { address: "Avenida do Porto, 1240, Centro" } }, podeFoto: true, fotos: [],
    pedido: { data: { received: true, joined: false, photoTargetRef: REF } }, position: AQUI, agora: NOW.getTime(), ...mudanca,
  };
  const mapas: { shown: unknown[]; removed: boolean }[] = [];
  const server: Server = (path, query, method) => {
    const id = path.split("/").at(-1)!;
    if (id === "challenge") return { data: { challengeId: "c", salt: "s", difficulty: 1, expiresAt: "2099-01-01T00:00:00.000Z" } };
    if (id === "login") return { data: { session: SESSION, authorityName: "Órgão", locationNoticeRequired: false } };
    if (id === "location-notice") return { data: { version: "1", notice: "Aviso.", accepted: true, locationNoticeRequired: false } };
    if (id === "queues") return { data: { queues: [{ id: "released", label: "Liberados", endpoint: "/portal/v1/authority/released" }] } };
    if (id === "yards") return { data: { items: [], defaultYardId: null, ...(mundo.podeFoto === undefined ? {} : { canUploadPhotos: mundo.podeFoto }) } };
    if (path === ENDERECO) return mundo.endereco;
    if (id === "photos" && method === "POST") return mundo.fotos.shift() ?? { data: { status: "stored", photo_ref: "x" } };
    if (id === "removals" && method === "POST") return mundo.pedido;
    if (id === "removals") {
      if (typeof mundo.chamados !== "number") return mundo.chamados;
      const rows = Array.from({ length: mundo.chamados }, (_, index) => chamado(index));
      const limit = Number(query.get("limit"));
      return { data: toAuthorityCallsPageDto({ items: rows.slice(0, limit), total: rows.length, summary: { waiting: rows.length, on_the_way: 0, arrived: 0, closed: 0 } }, { limit, offset: 0 }, NOW) };
    }
    return { status: 404 };
  };
  const tela = await abrir(server, {
    now: () => mundo.agora,
    geolocation: {
      getCurrentPosition: (ok, fail) => queueMicrotask(() => ("code" in mundo.position ? fail(mundo.position) : ok({ coords: mundo.position }))),
    },
    map: {
      openMap: async (_node: unknown, position: unknown) => {
        const mapa = { shown: [position], removed: false };
        mapas.push(mapa);
        return { show: (next: unknown) => void mapa.shown.push(next), remove: () => { mapa.removed = true; } };
      },
    },
    mapKey: "chave-publica-de-teste",
    ...extras,
  });
  return {
    ...tela, mundo, mapas,
    consultas: () => tela.calls.filter((call) => call.path === ENDERECO),
    lugar: () => tela.root.querySelector(".ini-place")!.visible,
    inicio: () => tela.press("Início"),
    mira: () => tela.press(/^Centralizar na minha posição$/),
  };
}

// ── Início ───────────────────────────────────────────────────────────────────────────────────────────────────────
test("T-INI-01 o portal abre no Início: mapa no ponto do aparelho, endereço, botão do pedido e os três últimos chamados", async () => {
  const tela = await portalAberto({ chamados: 5 });
  assert.equal(tela.title(), "Início");
  assert.equal(tela.active(), "Início");
  assert.deepEqual(tela.mapas.map((mapa) => mapa.shown), [[AQUI]]);
  assert.match(tela.lugar(), /Você está aqui.*Avenida do Porto, 1240, Centro/);
  const itens = tela.root.all((el) => el.classes.includes("ini-call"));
  assert.deepEqual(itens.map((el) => el.children.map((child) => (child as El).textContent)), [
    ["TST0A00", "Aguardando guincho"], ["TST1A00", "Guincho a caminho"], ["TST2A00", "Guincho no local"],
  ]);
  assert.match(tela.calls.find((call) => call.path.includes("/removals?"))!.path, /limit=3&offset=0/);

  const [consulta] = tela.consultas();
  assert.equal(consulta!.method, "POST");
  assert.equal(consulta!.auth, `Bearer ${SESSION}`);
  assert.deepEqual(JSON.parse(String(consulta!.body)), AQUI);
  assert.doesNotMatch(tela.calls.map((call) => call.path).join(" ") + [...tela.stored.values()].join(" ") + tela.logs.join(" "), /23\.55|46\.63/, "a posição só vai no corpo da consulta");

  itens[1]!.click();
  await settle();
  assert.equal(tela.active(), "Meus chamados");
  assert.match(tela.details()[0]!.textContent, /Guincho a caminho/);
  assert.equal(tela.mapas[0]!.removed, true, "sair do Início desmonta o mapa");
});

test("T-INI-02 «Pedir remoção aqui» abre o pedido com o endereço preenchido e editável", async () => {
  const tela = await portalAberto();
  await tela.press("Pedir remoção aqui");
  assert.equal(tela.title(), "Solicitar remoção");
  const local = tela.root.querySelector("#location")!;
  assert.equal(local.value, "Avenida do Porto, 1240, Centro");
  assert.notEqual(local.disabled, true);
  assert.notEqual(local.readOnly, true);
  local.value = "Rua Editada, 5";
  tela.root.all((el) => el.tag === "form")[0]!.fire("submit");
  await settle();
  const corpo = String(tela.calls.filter((call) => call.path.endsWith("/removals") && call.method === "POST").at(-1)!.body);
  assert.match(corpo, /Rua Editada, 5/);
  assert.doesNotMatch(corpo, /latitude|longitude|23\.55/, "o pedido leva o endereço, não a posição");

  const direto = await portalAberto();
  await direto.press("Solicitar remoção");
  assert.equal(direto.root.querySelector("#location")!.value, "", "pelo menu, o pedido abre em branco");
});

test("T-INI-03 cada falta tem o seu estado, e nenhuma impede o pedido", async () => {
  const semPermissao = await portalAberto({ position: { code: 1 } });
  assert.match(semPermissao.lugar(), /Localização sem permissão.*Libere a localização/);
  assert.equal(semPermissao.consultas().length, 0);
  assert.equal(semPermissao.mapas.length, 0);

  const semPosicao = await portalAberto({ position: { code: 3 } });
  assert.match(semPosicao.lugar(), /Posição indisponível.*Toque na mira/);
  semPosicao.mundo.position = AQUI;
  await semPosicao.mira();
  assert.match(semPosicao.lugar(), /Avenida do Porto/);

  for (const endereco of [{ data: { address: null, reason: "daily_cap" } }, { data: { address: null, reason: "disabled" } }, { status: 500 }]) {
    const tela = await portalAberto({ endereco });
    assert.equal(tela.mapas.length, 1, "o mapa e o ponto continuam");
    assert.match(tela.lugar(), /Endereço indisponível\. Digite o local ou o CEP no pedido\./);
    await tela.press("Pedir remoção aqui");
    assert.equal(tela.root.querySelector("#location")!.value, "");
    assert.ok(tela.root.querySelector("#cep"));
  }

  const semChave = await portalAberto({}, { mapKey: "" });
  assert.equal(semChave.mapas.length, 0);
  assert.match(semChave.root.visible, /Mapa indisponível/);
  assert.match(semChave.lugar(), /Avenida do Porto/, "sem mapa o endereço continua");

  const mapaFalhou = await portalAberto({}, { map: { openMap: async () => { throw new Error("x"); } } });
  assert.match(mapaFalhou.root.visible, /Mapa indisponível/);

  const semRede = await portalAberto({ chamados: 2 });
  semRede.navigator.onLine = false;
  const antes = semRede.calls.length;
  await semRede.inicio();
  assert.match(semRede.lugar(), /Você está sem internet/);
  assert.match(semRede.root.querySelector(".ini-calls")!.visible, /Sem internet/);
  assert.equal(semRede.calls.length, antes, "sem rede não consulta");
  for (const tela of [semPermissao, mapaFalhou, semRede]) assert.notEqual(tela.button("Pedir remoção aqui")!.disabled, true);
});

test("T-INI-04 chamados: carregando, vazio, falha com nova tentativa, e sessão vencida volta ao acesso", async () => {
  let libera!: (reply: Reply) => void;
  const carregando = await portalAberto({ chamados: new Promise<Reply>((resolve) => { libera = resolve; }) });
  assert.match(carregando.root.visible, /Carregando os chamados/);
  libera({ status: 500 });
  await settle();
  assert.match(carregando.root.visible, /Não foi possível carregar os chamados/);
  carregando.mundo.chamados = 1;
  await carregando.press("Tentar novamente");
  assert.match(carregando.root.visible, /TST0A00/);

  assert.match((await portalAberto()).root.visible, /Nenhuma remoção pedida até agora/);
  assert.match((await portalAberto({ chamados: { status: 401 } })).root.visible, /Sua sessão expirou/);
  assert.match((await portalAberto({ endereco: { status: 401 } })).root.visible, /Sua sessão expirou/);
});

// ── Consultas pagas ──────────────────────────────────────────────────────────────────────────────────────────────
test("T-INI-05 a consulta de endereço só se repete depois de 50 m, de 15 minutos ou do toque em centralizar", async () => {
  const tela = await portalAberto();
  assert.equal(tela.consultas().length, 1);
  for (let i = 0; i < 3; i += 1) await tela.inicio();
  assert.equal(tela.consultas().length, 1, "reabrir o Início não consulta");
  assert.match(tela.lugar(), /Avenida do Porto/);

  tela.mundo.position = perto(45);
  await tela.inicio();
  assert.equal(tela.consultas().length, 1, "45 m ainda é o mesmo lugar");
  tela.mundo.position = perto(60);
  await tela.inicio();
  assert.equal(tela.consultas().length, 2, "60 m consulta");

  tela.mundo.agora += 14 * 60_000;
  await tela.inicio();
  assert.equal(tela.consultas().length, 2);
  tela.mundo.agora += 2 * 60_000;
  await tela.inicio();
  assert.equal(tela.consultas().length, 3, "passados 15 minutos consulta");

  await tela.mira();
  assert.equal(tela.consultas().length, 4, "centralizar consulta");
  assert.deepEqual(tela.mapas.at(-1)!.shown.length, 2, "centralizar usa o mapa aberto");
});

test("T-INI-06 sem endereço também não fica consultando, e vai uma consulta por vez", async () => {
  const teto = await portalAberto({ endereco: { data: { address: null, reason: "daily_cap" } } });
  for (let i = 0; i < 3; i += 1) await teto.inicio();
  assert.equal(teto.consultas().length, 1);

  let libera!: (reply: Reply) => void;
  const tela = await portalAberto({ endereco: new Promise<Reply>((resolve) => { libera = resolve; }) });
  assert.match(tela.lugar(), /Buscando o endereço/);
  await tela.inicio();
  await tela.mira();
  await tela.mira();
  assert.equal(tela.consultas().length, 1, "enquanto uma está em curso não sai outra");
  libera({ data: { address: "Rua Única, 1" } });
  await settle();
  assert.equal(tela.consultas().length, 1);
  assert.match(tela.lugar(), /Rua Única, 1/);
});

test("T-INI-07 sair apaga o endereço guardado: a próxima sessão consulta de novo", async () => {
  const tela = await portalAberto();
  await tela.press("Sair");
  assert.equal(tela.mapas[0]!.removed, true);
  tela.root.querySelector("#username")!.value = "outro.orgao";
  tela.root.querySelector("#password")!.value = "senha-de-teste";
  tela.root.all((el) => el.tag === "form")[0]!.fire("submit");
  await settle();
  assert.equal(tela.consultas().length, 2);
});

// ── Menu e temas ─────────────────────────────────────────────────────────────────────────────────────────────────
test("T-INI-08 menu: cinco atalhos no celular, o resto em Mais, e Escape fecha devolvendo o foco", async () => {
  const tela = await portalAberto();
  const atalhos = tela.root.all((el) => el.attrs.has("data-short")).map((el) => el.attrs.get("data-short"));
  assert.deepEqual(atalhos, ["Início", "Pedir", "Chamados", "Aprovar"]);
  const mais = tela.button("Mais")!;
  const menu = tela.root.querySelector(".nav-tabs")!;
  assert.deepEqual(tela.root.querySelector(".nav-rest-list")!.all((el) => el.tag === "button").map((el) => el.textContent), ["Prestação mensal", "Liberados", "Sair", "Claro", "Escuro", "Alto contraste"]);
  assert.equal(mais.attrs.get("aria-expanded"), "false");
  mais.click();
  assert.equal(mais.attrs.get("aria-expanded"), "true");
  assert.ok(menu.classes.includes("nav-open"));
  menu.fire("keydown", { key: "Escape" });
  assert.equal(mais.attrs.get("aria-expanded"), "false");
  assert.equal(tela.page.focused, mais);
  await tela.press("Prestação mensal");
  assert.ok(tela.button("Mais")!.classes.includes("nav-more-active"), "tela do menu Mais deixa o atalho marcado");
});

test("T-INI-09 trocar o tema não redesenha a tela nem apaga o que foi digitado", async () => {
  const tela = await portalAberto();
  await tela.press("Solicitar remoção");
  tela.root.querySelector("#plate")!.value = "ABC1D23";
  await tela.press("Alto contraste");
  assert.equal(tela.root.querySelector("#plate")!.value, "ABC1D23");
  assert.equal(tela.button("Alto contraste")!.attrs.get("aria-pressed"), "true");
  assert.equal(tela.button("Claro")!.attrs.get("aria-pressed"), "false");
});

// ── Fotos do pedido ──────────────────────────────────────────────────────────────────────────────────────────────
const foto = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/jpeg" });
type Tela = Awaited<ReturnType<typeof portalAberto>>;
const escolher = async (tela: Tela, ...names: string[]) => {
  const input = tela.root.querySelector("#photos")!;
  input.files = names.map(foto);
  input.fire("change");
  await settle();
};
const bloco = (tela: Tela) => tela.root.querySelector(".photos")!;
const miniaturas = (tela: Tela) => bloco(tela).all((el) => el.classes.includes("photo"));
const enviar = async (tela: Tela) => { tela.root.all((el) => el.tag === "form")[0]!.fire("submit"); await settle(); await settle(); };
const envios = (tela: Tela) => tela.calls.filter((call) => call.path.endsWith("/photos"));

test("T-FOT-01 a foto só aparece para a credencial que pode enviar", async () => {
  for (const [podeFoto, hidden] of [[true, false], [false, true], [undefined, true]] as const) {
    const tela = await portalAberto({ podeFoto });
    await tela.press("Solicitar remoção");
    assert.equal(Boolean(bloco(tela).hidden), hidden, String(podeFoto));
  }
  const tela = await portalAberto();
  await tela.press("Solicitar remoção");
  assert.match(bloco(tela).visible, /Fotos \(opcional\)/);
  await enviar(tela);
  assert.equal(envios(tela).length, 0);
  assert.match(tela.root.visible, /Solicitação registrada/, "sem foto o pedido vai igual");
});

test("T-FOT-02 até quatro fotos, com retirada, e cada uma vai ao pedido com o seu identificador", async () => {
  const tela = await portalAberto();
  await tela.press("Solicitar remoção");
  await escolher(tela, "1.jpg", "2.jpg", "3.jpg", "4.jpg", "5.jpg");
  assert.equal(miniaturas(tela).length, 4);
  assert.match(bloco(tela).visible, /São até 4 fotos por pedido/);
  assert.equal(tela.root.querySelector(".photo-add")!.hidden, true);
  await tela.press(/^Retirar a foto 2$/);
  assert.equal(miniaturas(tela).length, 3);
  assert.equal(tela.root.querySelector(".photo-add")!.hidden, false);
  await enviar(tela);
  const enviadas = envios(tela).map((call) => ({ path: call.path, auth: call.auth, form: call.body as FormData }));
  assert.deepEqual(enviadas.map(({ form }) => (form.get("file") as File).name), ["1.jpg", "3.jpg", "4.jpg"]);
  assert.ok(enviadas.every(({ path, auth }) => path === `/portal/v1/authority/removals/${REF}/photos` && auth === `Bearer ${SESSION}`));
  assert.equal(new Set(enviadas.map(({ form }) => form.get("photo_client_action_id"))).size, 3);
  assert.match(tela.root.visible, /Fotos enviadas/);

  await tela.press("Nova solicitação");
  assert.equal(miniaturas(tela).length, 0, "o pedido seguinte começa sem foto");
});

test("T-FOT-03 foto que falha não perde o pedido: a tela diz qual, e a nova tentativa manda só ela, com o mesmo identificador", async () => {
  const tela = await portalAberto({ fotos: [{ data: { status: "stored" } }, { status: 503 }, { status: 415, error: { code: "unsupported_photo_type" } }] });
  await tela.press("Solicitar remoção");
  await escolher(tela, "a.jpg", "b.jpg", "c.jpg");
  await enviar(tela);
  assert.match(tela.root.visible, /Solicitação registrada/);
  assert.match(tela.root.visible, /O pedido está registrado, mas 2 fotos não foram/);
  const resultados = () => tela.root.all((el) => el.classes.includes("photo-result"));
  assert.deepEqual(resultados().map((el) => el.classes.includes("photo-failed")), [false, true, true]);
  const chave = (envios(tela)[1]!.body as FormData).get("photo_client_action_id");
  await tela.press("Tentar de novo");
  await settle();
  assert.equal(envios(tela).length, 4, "só a que pode ser reenviada volta");
  assert.equal((envios(tela)[3]!.body as FormData).get("photo_client_action_id"), chave);
  assert.deepEqual(resultados().map((el) => el.classes.includes("photo-failed")), [false, false, true]);
  assert.equal(tela.button("Tentar de novo"), undefined);
  assert.equal(tela.calls.filter((call) => call.path.endsWith("/removals") && call.method === "POST").length, 1, "o pedido não é refeito");
});

test("T-FOT-04 pedido recusado devolve o formulário com as fotos escolhidas", async () => {
  const tela = await portalAberto({ pedido: { status: 429 } });
  await tela.press("Solicitar remoção");
  await escolher(tela, "a.jpg", "b.jpg");
  await enviar(tela);
  assert.match(tela.root.visible, /Muitas solicitações/);
  assert.equal(miniaturas(tela).length, 2);
  assert.equal(envios(tela).length, 0);
  tela.mundo.pedido = { data: { received: true, joined: false, photoTargetRef: REF } };
  await enviar(tela);
  assert.equal(envios(tela).length, 2);
});

// ── Endereço do serviço ──────────────────────────────────────────────────────────────────────────────────────────
test("T-API-01 a base vazia chama o próprio endereço, e a preenchida leva todas as chamadas, inclusive foto e endereço", async () => {
  const mesmo = await portalAberto();
  assert.deepEqual([...new Set(mesmo.calls.map((call) => call.origin))], ["http://portal.test"]);
  const fora = await portalAberto({}, { apiBase: "https://api.exemplo.test" });
  await fora.press("Solicitar remoção");
  await escolher(fora, "a.jpg");
  await enviar(fora);
  await fora.press("Acompanhar em Meus chamados");
  assert.deepEqual([...new Set(fora.calls.map((call) => call.origin))], ["https://api.exemplo.test"]);
  assert.ok(envios(fora).length === 1 && fora.consultas().length === 1);

  assert.equal(portal("src/api.ts").match(/\bfetch\(/g)?.length, 1, "uma porta só para a rede");
  assert.doesNotMatch(portal("src/main.ts"), /\bfetch\(|XMLHttpRequest|sendBeacon/);
});

test("T-API-02 o build só aceita a origem https, sem caminho, senha, consulta nem curinga", () => {
  assert.equal(parseApiBase(undefined), "");
  assert.equal(parseApiBase("  "), "");
  assert.equal(parseApiBase("https://api.exemplo.test"), "https://api.exemplo.test");
  assert.equal(parseApiBase("https://api.exemplo.test:8443"), "https://api.exemplo.test:8443");
  for (const errado of ["http://api.exemplo.test", "https://api.exemplo.test/", "https://api.exemplo.test/portal", "https://u:p@api.exemplo.test", "https://api.exemplo.test?x=1", "https://api.exemplo.test#x", "//api.exemplo.test", "api.exemplo.test", "*", "javascript:alert(1)"]) {
    assert.throws(() => parseApiBase(errado), /VITE_AUTHORITY_API_BASE/, errado);
  }
  assert.match(portal("vite.config.ts"), /__AUTHORITY_API_BASE__: JSON\.stringify\(parseApiBase\(/);
});

test("T-API-03 o service worker não toca em resposta do portal, da API em outro endereço nem do mapa", () => {
  const ouvintes: Record<string, (event: unknown) => void> = {};
  vm.runInNewContext(portal("public/sw.js"), {
    self: { addEventListener: (type: string, fn: (event: unknown) => void) => { ouvintes[type] = fn; }, location: { origin: "https://portal.exemplo.test" } },
    URL, caches: { open: async () => ({ match: async () => undefined, put: () => undefined }) }, fetch: async () => new Response("x"),
  });
  const intercepta = (url: string, method = "GET") => {
    let tocou = false;
    ouvintes.fetch!({ request: { url, method, mode: "cors" }, respondWith: () => { tocou = true; } });
    return tocou;
  };
  assert.equal(intercepta("https://portal.exemplo.test/assets/index.js"), true, "controle: o arquivo do portal passa");
  for (const url of [
    "https://portal.exemplo.test/portal/v1/authority/removals", "https://api.exemplo.test/portal/v1/authority/removals/x/photos/y",
    "https://api.exemplo.test/portal/v1/authority/monthly-information/export", "https://maps.geo.sa-east-1.amazonaws.com/v2/styles/Standard/descriptor?key=x",
  ]) assert.equal(intercepta(url), false, url);
  assert.equal(intercepta("https://portal.exemplo.test/portal/v1/authority/location/address", "POST"), false);
});

// ── Mapa ─────────────────────────────────────────────────────────────────────────────────────────────────────────
test("T-MAP-01 o mapa do portal é o do site: mesmo provedor, mesmas cores e mesma versão", () => {
  const layer = (id: string, type: string, paint?: object) => ({ id, type, ...(paint ? { paint } : {}) });
  const descriptor = { version: 8, sources: {}, layers: [
    layer("bg", "background", { "background-color": "#111" }),
    ...["Water", "Building", "Highway", "Road minor", "Park", "Land", "Boundary", "Outra"].map((id) => layer(id, "fill", { "fill-color": "#111", "fill-opacity": 0.5 })),
    layer("Rótulo", "symbol", { "text-color": "#111", "text-halo-color": "#111", "icon-color": "#111" }), layer("sem-pintura", "raster"),
  ] };
  assert.deepEqual(buildPortalMapStyle(descriptor as never), buildPatioSulAwsStyle(descriptor as never));
  assert.equal(mapStyleUrl("a b&c", "sa-east-1"), awsStyleDescriptorUrl("a b&c", "sa-east-1"));
  const version = (lock: string) => (JSON.parse(readFileSync(new URL(`../${lock}`, import.meta.url), "utf8")) as { packages: Record<string, { version: string }> }).packages["node_modules/maplibre-gl"]!.version;
  assert.equal(version("portals/authority-portal/package-lock.json"), version("frontend/package-lock.json"));
});

test("T-MAP-02 a falha do mapa não leva a chave nem o endereço, e o mapa só é baixado sob demanda", async () => {
  for (const fetcher of [async () => new Response("", { status: 403 }), async () => { throw new Error("https://x?key=segredo"); }]) {
    await assert.rejects(loadPortalMapStyle("segredo", "sa-east-1", fetcher as typeof fetch), (error: Error) => error.message === "map_style_unavailable");
  }
  const main = portal("src/main.ts");
  assert.match(main, /import\("\.\/map\.js"\)/);
  assert.doesNotMatch(main.replace(/import type [^;]+;/g, ""), /from "\.\/map(?:-style)?\.js"/);
});

test("T-MAP-03 o mapa ocupa o quadro: a folha da biblioteca não o deixa com altura zero", () => {
  // `.maplibregl-map { position: relative }` chega depois da nossa folha: só um seletor mais específico segura o `absolute`.
  assert.match(portal("src/styles.css"), /\.ini-view > \.ini-map \{\s*position: absolute;\s*inset: 0;/);
});

// ── Senha ────────────────────────────────────────────────────────────────────────────────────────────────────────
test("T-SEN-01 o olho mostra e esconde a senha no acesso e em Criar senha, cada campo por si", async () => {
  const acesso = await portalAberto();
  await acesso.press("Sair");
  const criar = await portalAberto({}, { hash: "#criar-senha=codigo-de-teste" });
  for (const [tela, ids] of [[acesso, ["password"]], [criar, ["new-password", "repeat-password"]]] as const) {
    const tipos = () => ids.map((id) => (tela.root.querySelector(`#${id}`) as unknown as { type: string }).type);
    const olhos = tela.root.all((el) => el.classes.includes("password-eye"));
    const rotulo = () => olhos[0]!.getAttribute("aria-label") ?? String(olhos[0]!.ariaLabel);
    assert.equal(olhos.length, ids.length);
    assert.equal(String((olhos[0] as unknown as { type: string }).type), "button", "o olho não envia o formulário");
    assert.deepEqual(tipos(), ids.map(() => "password"));
    assert.equal(rotulo(), "Mostrar senha");
    tela.root.querySelector(`#${ids[0]}`)!.value = "senha-digitada";

    olhos[0]!.click();
    assert.deepEqual(tipos(), ids.map((_, index) => (index === 0 ? "text" : "password")));
    assert.equal(rotulo(), "Ocultar senha");
    assert.equal(tela.root.querySelector(`#${ids[0]}`)!.value, "senha-digitada");

    olhos[0]!.click();
    assert.deepEqual(tipos(), ids.map(() => "password"));
    assert.equal(rotulo(), "Mostrar senha");
  }
});
