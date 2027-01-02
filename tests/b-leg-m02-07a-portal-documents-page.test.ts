import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import ts from "typescript";

// B-LEG-M02-07A — a tela "Documentos do veículo" do portal da autoridade RODANDO: as fontes do portal compiladas e
// executadas num navegador mínimo, contra um servidor de mentira que anota cada chamada. Dados sintéticos.

const DOCS = "/portal/v1/authority/custodies/processo-1/documents";

class No {
  [key: string]: unknown;
  filhos: (No | string)[] = [];
  ouvintes: Record<string, (event: unknown) => void> = {};
  attrs: Record<string, string> = {};
  className = "";
  value = "";
  style: Record<string, string> = {};
  disabled = false;
  hidden = false;
  constructor(readonly tag: string, private readonly baixados: string[] = []) {}
  append(...nodes: (No | string)[]) { this.filhos.push(...nodes); }
  prepend(...nodes: (No | string)[]) { this.filhos.unshift(...nodes); }
  replaceChildren(...nodes: (No | string)[]) { this.filhos = nodes; }
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  addEventListener(type: string, listener: (event: unknown) => void) { this.ouvintes[type] = listener; }
  focus() {}
  scrollIntoView() {}
  click() {
    if (this.tag === "a") return void this.baixados.push(String(this.download));
    this.ouvintes.click?.({});
    (this.onclick as (() => void) | undefined)?.();
  }
  get classList() {
    return { add: () => undefined, remove: () => undefined };
  }
  set textContent(value: string) { this.filhos = [value]; }
  get textContent(): string { return this.filhos.map((filho) => (typeof filho === "string" ? filho : filho.textContent)).join(" "); }
  todos(): No[] { return this.filhos.flatMap((filho) => (typeof filho === "string" ? [] : [filho, ...filho.todos()])); }
  querySelector(seletor: string) { return this.todos().find((no) => no.className.split(" ").includes(seletor.slice(1))) ?? null; }
}

const compilar = (arquivo: string) =>
  ts.transpileModule(readFileSync(new URL(`../portals/authority-portal/src/${arquivo}`, import.meta.url), "utf8").replaceAll("import.meta.url", '"http://portal.invalid/"'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
const API = compilar("api.ts");
const MAIN = compilar("main.ts");

const DOCUMENTO = {
  id: "doc-1", name: "Guia 123", documentType: "trv", fileName: "guia.pdf", contentType: "application/pdf",
  sizeBytes: 2048, status: "stored", uploadedAt: "2026-03-10T12:00:00.000Z", downloadUrl: "https://fora.invalid/x",
};

type Resposta = { readonly status: number; readonly data?: unknown; readonly code?: string };
type Chamada = { readonly url: string; readonly method: string; readonly authorization: string; readonly body: unknown };

const espera = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function abrir(documentos: Resposta[] = [{ status: 200, data: [DOCUMENTO] }], envios: Resposta[] = []) {
  const baixados: string[] = [];
  const app = new No("div");
  const chamadas: Chamada[] = [];
  const navigator = { onLine: true, permissions: { query: async () => ({ state: "granted" }) } };
  const responder = (url: string, method: string): Resposta => {
    if (url.endsWith("/challenge")) return { status: 200, data: { challengeId: "c", salt: "s", difficulty: 1 } };
    if (url.endsWith("/login")) return { status: 200, data: { session: "sessao-sintetica", authorityName: "Órgão", locationNoticeRequired: false } };
    if (url.endsWith("/location-notice")) return { status: 200, data: { version: "1", notice: "Aviso", accepted: true, locationNoticeRequired: false } };
    if (url.endsWith("/queues")) return { status: 200, data: { queues: [{ id: "custody", label: "Veículos no pátio", endpoint: "/portal/v1/authority/custody" }] } };
    if (url.startsWith("/portal/v1/authority/custody?")) {
      return { status: 200, data: { total: 1, limit: 20, offset: 0, items: [{ processId: "processo-1", vehiclePlate: "ABC1D23", vehicleBrand: null, vehicleModel: null, enteredAt: null, yardName: null, status: "IN_CUSTODY" }] } };
    }
    if (url === `${DOCS}/doc-1/download`) return { status: 200 };
    if (url === DOCS) return (method === "POST" ? envios.shift() : documentos.shift()) ?? { status: 500 };
    return { status: 500 };
  };
  class Formulario {
    campos: Record<string, unknown> = {};
    append(nome: string, valor: unknown) { this.campos[nome] = valor; }
  }
  let uuid = 0;
  const context = vm.createContext({
    document: { querySelector: () => app, createElement: (tag: string) => new No(tag, baixados), createElementNS: (_ns: string, tag: string) => new No(tag, baixados), createTextNode: (text: string) => text, documentElement: new No("html") },
    location: { hash: "", pathname: "/", search: "" },
    history: { replaceState: () => undefined },
    navigator,
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    console: { log: () => undefined, warn: () => undefined, error: () => undefined },
    window: { addEventListener: () => undefined, scrollTo: () => undefined, scrollY: 0 },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => undefined, AbortController, URLSearchParams,
    URL: Object.assign(function (caminho: string, base: string) { return new URL(caminho, base); }, { createObjectURL: () => "blob:arquivo", revokeObjectURL: () => undefined }),
    FormData: Formulario,
    crypto: { randomUUID: () => `envio-${(uuid += 1)}` },
    Worker: class {
      onmessage?: (event: unknown) => void;
      postMessage() { setImmediate(() => this.onmessage?.({ data: { ok: true, solution: "1" } })); }
      terminate() {}
    },
    fetch: async (url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
      const method = init.method ?? "GET";
      chamadas.push({ url, method, authorization: init.headers?.authorization ?? "", body: init.body });
      const resposta = responder(url, method);
      return { status: resposta.status, ok: resposta.status < 400, json: async () => ({ data: resposta.data, error: { code: resposta.code } }), blob: async () => ({ size: 2048 }) };
    },
  });
  const carregar = (codigo: string, require: (nome: string) => unknown) => {
    const module = { exports: {} as Record<string, unknown> };
    (vm.runInContext(`(function (module, exports, require) {${codigo}\n})`, context) as (...args: unknown[]) => void)(module, module.exports, require);
    return module.exports;
  };
  const api = carregar(API, () => ({}));
  carregar(MAIN, (nome) => (nome === "./api.js" ? api : {}));

  const botao = (texto: string) => app.todos().find((no) => no.tag === "button" && no.textContent.trim() === texto);
  const tocar = async (texto: string) => {
    const alvo = botao(texto);
    assert.ok(alvo, `botão "${texto}" na tela: ${app.textContent}`);
    alvo.click();
    await espera();
  };
  const linha = async (resumo: string | RegExp) => {
    const alvo = app.todos().find((no) => no.attrs["aria-label"] !== undefined && no.className.startsWith("row ") && (typeof resumo === "string" ? no.attrs["aria-label"] === resumo : resumo.test(no.attrs["aria-label"]!)));
    assert.ok(alvo, `linha ${resumo}: ${app.textContent}`);
    alvo.click();
    await espera();
  };
  const campo = (id: string) => app.todos().find((no) => no.id === id)!;

  campo("username").value = "usuario.orgao";
  campo("password").value = "senha-sintetica";
  app.todos().find((no) => no.tag === "form")!.ouvintes.submit!({ preventDefault() {} });
  await espera();
  await tocar("Veículos no pátio");
  await linha(/ABC1D23/);

  return { app, chamadas, baixados, navigator, botao, tocar, linha, campo, texto: () => app.textContent, documentos: () => chamadas.filter((c) => c.url.startsWith(DOCS)) };
}

async function enviar(tela: Awaited<ReturnType<typeof abrir>>, arquivo: unknown = { name: "guia.pdf" }) {
  tela.campo("documento-tipo").value = "trv";
  tela.campo("documento-arquivo").files = [arquivo];
  await tela.tocar("Enviar documento");
}

test("a linha do veículo abre os documentos; a lista mostra tipo, situação e detalhe, sem dado técnico", async () => {
  const tela = await abrir();
  await tela.tocar("Documentos");
  assert.match(tela.texto(), /Documentos do veículo.*ABC1D23.*Guia de recolhimento \(TRV\).*Guardado/s);
  assert.doesNotMatch(tela.texto(), /processo-1|doc-1|application\/pdf|stored|trv\b|fora\.invalid/);
  assert.deepEqual(tela.documentos().map((c) => [c.method, c.url, c.authorization]), [["GET", DOCS, "Bearer sessao-sintetica"]]);
  await tela.linha("Guia de recolhimento (TRV), Guardado");
  assert.match(tela.texto(), /Guia 123.*guia\.pdf · 2 KB/s);
});

test("baixar pede o arquivo ao próprio portal com a sessão e salva com o nome do documento", async () => {
  const tela = await abrir();
  await tela.tocar("Documentos");
  await tela.linha("Guia de recolhimento (TRV), Guardado");
  await tela.tocar("Baixar");
  assert.equal(tela.documentos().at(-1)!.url, `${DOCS}/doc-1/download`);
  assert.equal(tela.documentos().at(-1)!.authorization, "Bearer sessao-sintetica");
  assert.deepEqual(tela.baixados, ["guia.pdf"]);
});

test("enviar exige tipo e arquivo, manda o multipart e recarrega a lista", async () => {
  const tela = await abrir([{ status: 200, data: [] }, { status: 200, data: [DOCUMENTO] }], [{ status: 201, data: DOCUMENTO }]);
  await tela.tocar("Documentos");
  assert.match(tela.texto(), /Nenhum documento enviado ainda\./);
  await tela.tocar("Enviar documento");
  assert.match(tela.texto(), /Escolha o tipo do documento\./);
  tela.campo("documento-tipo").value = "trv";
  await tela.tocar("Enviar documento");
  assert.match(tela.texto(), /Escolha o arquivo antes de enviar\./);
  assert.equal(tela.documentos().length, 1);
  await enviar(tela);
  const post = tela.documentos().find((c) => c.method === "POST")!;
  assert.deepEqual(Object.keys((post.body as { campos: object }).campos), ["documentType", "clientActionId", "file"]);
  assert.match(tela.texto(), /Documento enviado\..*Guardado/s);
});

test("falha no envio mostra a causa, deixa tentar de novo com o mesmo número e não duplica", async () => {
  const tela = await abrir([{ status: 200, data: [] }, { status: 200, data: [DOCUMENTO] }], [{ status: 415 }, { status: 413 }, { status: 503 }, { status: 409 }]);
  await tela.tocar("Documentos");
  const arquivo = { name: "guia.pdf" };
  for (const frase of [/Formato não aceito/, /grande demais/, /checagem de segurança está indisponível/]) {
    await enviar(tela, arquivo);
    assert.match(tela.texto(), frase);
    assert.equal(tela.botao("Enviar documento")!.disabled, false);
  }
  await enviar(tela, arquivo);
  assert.match(tela.texto(), /já tinha sido enviado/);
  const numeros = tela.documentos().filter((c) => c.method === "POST").map((c) => (c.body as { campos: Record<string, unknown> }).campos.clientActionId);
  assert.deepEqual(numeros, ["envio-1", "envio-1", "envio-1", "envio-1"]);
});

test("sem acesso, erro com nova tentativa, sem internet e sessão vencida", async () => {
  const negado = await abrir([{ status: 404 }]);
  await negado.tocar("Documentos");
  assert.match(negado.texto(), /Acesso não permitido.*Só quem pediu a remoção/s);
  assert.equal(negado.botao("Enviar documento"), undefined);
  assert.equal(negado.botao("Tentar novamente"), undefined);

  const erro = await abrir([{ status: 500 }, { status: 200, data: [] }]);
  await erro.tocar("Documentos");
  assert.match(erro.texto(), /Não foi possível carregar os documentos/);
  await erro.tocar("Tentar novamente");
  assert.match(erro.texto(), /Nenhum documento enviado ainda\./);
  await erro.tocar("Voltar para Veículos no pátio");
  assert.ok(erro.botao("Veículos no pátio"));

  const fora = await abrir();
  fora.navigator.onLine = false;
  await fora.tocar("Documentos");
  assert.match(fora.texto(), /Você está offline/);
  assert.equal(fora.documentos().length, 0);

  const vencida = await abrir([{ status: 401 }]);
  await vencida.tocar("Documentos");
  assert.ok(vencida.campo("username"), "voltou ao acesso");
});
