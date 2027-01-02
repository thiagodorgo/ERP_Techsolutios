import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import ts from "typescript";

// B-LEG-M09-04b (3B) e B-RAP-REPARO-REAPRESENTACAO — o portal REAL (main.ts + api.ts) num DOM mínimo, com a rede
// dublada nas formas das rotas do servidor: /yards, /removals e /presentations/:processo/:apresentacao/repair-photos.
const portal = (file: string) => readFileSync(new URL(`../portals/authority-portal/${file}`, import.meta.url), "utf8");
const SESSION = "sessao-de-teste";
const PATIO_A = "11111111-1111-4111-8111-111111111111";
const PATIO_B = "22222222-2222-4222-8222-222222222222";

class El {
  [key: string]: unknown;
  children: (El | string)[] = [];
  attrs = new Map<string, string>();
  events = new Map<string, ((event: unknown) => void)[]>();
  style: Record<string, string> = {};
  className = "";
  value = "";
  constructor(readonly tag: string, readonly page: { focused: El | null }) {}
  get classes() { return this.className.split(/\s+/).filter(Boolean); }
  get classList() {
    return {
      add: (name: string) => { this.className = [...this.classes, name].join(" "); },
      remove: (name: string) => { this.className = this.classes.filter((item) => item !== name).join(" "); },
    };
  }
  append(...nodes: (El | string)[]) { this.children.push(...nodes); }
  prepend(...nodes: (El | string)[]) { this.children.unshift(...nodes); }
  replaceChildren(...nodes: (El | string)[]) { this.children = nodes; }
  get textContent(): string { return this.children.map((node) => (typeof node === "string" ? node : node.textContent)).join(""); }
  set textContent(value: string) { this.children = [value]; }
  /** O que se vê: o detalhe fechado (`hidden`) não conta. */
  get visible(): string { return this.hidden ? "" : this.children.map((node) => (typeof node === "string" ? node : node.visible)).join(" "); }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  all(match: (el: El) => boolean): El[] { return this.children.flatMap((node) => (typeof node === "string" ? [] : [...(match(node) ? [node] : []), ...node.all(match)])); }
  querySelector(selector: string) { return this.all((el) => (selector.startsWith(".") ? el.classes.includes(selector.slice(1)) : el.id === selector.slice(1)))[0] ?? null; }
  addEventListener(type: string, listener: (event: unknown) => void) { this.events.set(type, [...(this.events.get(type) ?? []), listener]); }
  fire(type: string, extra: object = {}) { for (const listener of this.events.get(type) ?? []) listener({ preventDefault() {}, ...extra }); }
  click() { if (this.disabled) return; (this.onclick as (() => void) | undefined)?.(); this.fire("click"); }
  focus() { this.page.focused = this; }
  scrollIntoView() {}
}

const JS = ["api", "main"].map((name) => ts.transpileModule(portal(`src/${name}.ts`).replaceAll("import.meta.url", '"http://portal.test/"'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText);

type Reply = { readonly status?: number; readonly data?: unknown; readonly error?: unknown };
type Call = { readonly path: string; readonly method: string; readonly body: unknown };
const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

const QUEUE = { id: "presentations", label: "Veículos a Apresentar", endpoint: "/portal/v1/authority/presentations" };
const BASE = "/portal/v1/authority/presentations/proc-1/ap-1/repair-photos";

type Scene = {
  yards?: Reply;
  photos?: Reply;
  upload?: Reply[];
  online?: boolean;
  /** `undefined` = a credencial pode enviar; `null` = o servidor não informa. */
  canUpload?: boolean | null;
};

async function abrir(scene: Scene = {}) {
  const page: { focused: El | null } = { focused: null };
  const root = new El("div", page);
  const calls: Call[] = [];
  const navigator = { onLine: true, permissions: { query: async () => ({ state: "granted" }) } };
  const sent: unknown[] = [];
  const answer = (path: string, method: string): Reply => {
    const id = path.split("/").at(-1)!;
    if (id === "challenge") return { data: { challengeId: "c", salt: "s", difficulty: 1, expiresAt: "2099-01-01T00:00:00.000Z" } };
    if (id === "login") return { data: { session: SESSION, authorityName: "Órgão", locationNoticeRequired: false } };
    if (id === "location-notice") return { data: { version: "1", notice: "Aviso.", accepted: true, locationNoticeRequired: false } };
    if (id === "queues") return { data: { queues: [QUEUE] } };
    if (id === "yards") return scene.yards ?? { data: { items: [{ id: PATIO_A, name: "Pátio Norte" }], defaultYardId: PATIO_A } };
    if (id === "removals") return { data: { received: true, joined: false } };
    if (path === BASE && method === "POST") return scene.upload?.shift() ?? { status: 201, data: { opaqueRef: "ref-novo", position: "PHOTO_02", capturedAt: "2026-12-29T12:00:00.000Z" } };
    if (path === BASE) return scene.photos ?? { data: [...[{ opaqueRef: "ref-1", position: "PHOTO_01", capturedAt: "2026-12-28T12:00:00.000Z" }], ...sent] };
    if (path.startsWith(`${BASE}/`)) return { data: "foto" };
    return { data: { items: [{ presentationId: "ap-1", processId: "proc-1", vehiclePlate: "ABC1D00", dueAt: "2027-01-10T12:00:00.000Z", state: "OPEN" }], total: 1, limit: 20, offset: 0, ...(scene.canUpload === null ? {} : { canUploadRepairPhotos: scene.canUpload ?? true }) } };
  };
  const ambient = {
    document: { createElement: (tag: string) => new El(tag, page), createElementNS: (_ns: string, tag: string) => new El(tag, page), createTextNode: (value: string) => value, querySelector: () => root, documentElement: new El("html", page) },
    navigator,
    location: { hash: "", pathname: "/", search: "" },
    history: { replaceState() {} },
    window: { addEventListener() {} },
    localStorage: { getItem: () => null, setItem: () => undefined },
    Worker: class { onmessage?: (event: unknown) => void; terminate() {} postMessage() { queueMicrotask(() => this.onmessage?.({ data: { ok: true, solution: "1" } })); } },
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    fetch: async (url: string, init: { method?: string; body?: unknown } = {}) => {
      const { pathname } = new URL(url, "http://portal.test");
      const method = init.method ?? "GET";
      calls.push({ path: pathname, method, body: init.body });
      const reply = answer(pathname, method);
      if (reply.status === 201 || (reply.status === undefined && method === "POST" && pathname === BASE)) sent.push(reply.data);
      return new Response(JSON.stringify({ data: reply.data, error: reply.error, ...(pathname === BASE && method === "GET" ? { uploadAvailability: "allowed" } : {}) }), { status: reply.status ?? 200 });
    },
  };
  const run = (code: string, load: (name: string) => unknown) => {
    const exports = {};
    new Function("exports", "require", ...Object.keys(ambient), code)(exports, load, ...Object.values(ambient));
    return exports;
  };
  const api = run(JS[0]!, () => ({}));
  run(JS[1]!, (name) => (name === "./api.js" ? api : {}));
  root.querySelector("#username")!.value = "usuario.orgao";
  root.querySelector("#password")!.value = "senha-de-teste";
  root.all((el) => el.tag === "form")[0]!.fire("submit");
  await settle();
  navigator.onLine = scene.online ?? true;
  const button = (label: string | RegExp) => root.all((el) => el.tag === "button" && (typeof label === "string" ? el.textContent === label : label.test(el.attrs.get("aria-label") ?? "")))[0];
  const press = async (label: string | RegExp) => { const found = button(label); assert.ok(found, `botão ${label} em: ${root.visible}`); found.click(); await settle(); };
  const rows = () => root.all((el) => el.classes.includes("row"));
  const openRow = async (cell: string) => { const found = rows().find((row) => row.children.some((child) => typeof child !== "string" && child.textContent === cell)); assert.ok(found, `linha ${cell}`); found.click(); await settle(); };
  const openDetail = () => root.all((el) => el.classes.includes("row-detail") && !el.hidden)[0]!;
  const sendRemoval = async () => { root.querySelector("#plate")!.value = "ABC1D23"; root.all((el) => el.tag === "form")[0]!.fire("submit"); await settle(); return JSON.parse(String(calls.filter((call) => call.path.endsWith("/removals")).at(-1)!.body)) as Record<string, unknown>; };
  const openPhotos = async () => { await press("Veículos a Apresentar"); await openRow("ABC1D00"); await press("Fotos do reparo"); };
  const file = () => new File([new Uint8Array([1, 2, 3])], "foto.jpg", { type: "image/jpeg" });
  const choose = (position: string, chosen: File) => { const input = root.querySelector(`#foto-${position}`)!; input.files = [chosen]; };
  const uploads = () => calls.filter((call) => call.path === BASE && call.method === "POST").map((call) => call.body as FormData);
  return { root, calls, button, press, rows, openRow, openDetail, sendRemoval, openPhotos, file, choose, uploads };
}

test("T-51: no celular a ação principal fica presa ao pé do quadro do pedido", async () => {
  const tela = await abrir();
  await tela.press("Solicitar remoção");
  assert.equal(tela.root.all((el) => el.classes.includes("form-primary"))[0]?.textContent, "Solicitar remoção");
  assert.match(portal("src/styles.css"), /@media \(max-width: 600px\) \{\s*\.form-primary \{[^}]*position: sticky;[^}]*bottom: /);
});

test("pátio: um só já vai escolhido, sem pergunta, e segue no pedido", async () => {
  const tela = await abrir();
  await tela.press("Solicitar remoção");
  assert.match(tela.root.visible, /Pátio de destino\s+Pátio Norte/);
  assert.equal(tela.root.querySelector("#yard"), null);
  assert.equal((await tela.sendRemoval()).yardId, PATIO_A);
});

test("pátio: com vários vem marcado o padrão da unidade, e a troca é a que segue no pedido", async () => {
  const tela = await abrir({ yards: { data: { items: [{ id: PATIO_A, name: "Pátio Norte" }, { id: PATIO_B, name: "Pátio Sul" }], defaultYardId: PATIO_B } } });
  await tela.press("Solicitar remoção");
  const select = tela.root.querySelector("#yard")!;
  assert.equal(select.value, PATIO_B);
  assert.deepEqual(select.all((el) => el.tag === "option").map((el) => el.textContent), ["Pátio Norte", "Pátio Sul (padrão)"]);
  select.value = PATIO_A;
  select.fire("change");
  assert.equal((await tela.sendRemoval()).yardId, PATIO_A);
});

test("pátio: sem a lista (inclusive 401) a sessão continua, a tela diz e o pedido vai sem pátio", async () => {
  for (const status of [401, 500]) {
    const tela = await abrir({ yards: { status, error: { code: "X" } } });
    await tela.press("Solicitar remoção");
    assert.match(tela.root.visible, /Solicitar remoção/, String(status));
    assert.match(tela.root.visible, /Sem pátio definido/, String(status));
    assert.ok(tela.button("Carregar os pátios"));
    assert.equal("yardId" in (await tela.sendRemoval()), false);
  }
});

test("fotos: a autoridade vê as 18 posições, a situação de cada uma e filtra pelos blocos", async () => {
  const tela = await abrir();
  await tela.openPhotos();
  assert.equal(tela.rows().length, 18);
  assert.deepEqual(tela.rows().slice(0, 2).map((row) => row.querySelector(".badge")!.textContent), ["Enviada", "Sem foto"]);
  await tela.press(/^Com foto/);
  assert.equal(tela.rows().length, 1);
  await tela.press(/^Tirar o filtro$/);
  await tela.press(/^Sem foto/);
  assert.equal(tela.rows().length, 17);
  assert.equal(tela.button(/apagar|excluir|remover/i), undefined);
});

test("fotos: o envio leva posição, número do envio e arquivo, e a posição passa a Enviada", async () => {
  const tela = await abrir();
  await tela.openPhotos();
  await tela.openRow("Reparo 2");
  tela.choose("PHOTO_02", tela.file());
  await tela.press("Enviar foto");
  const [form] = tela.uploads();
  assert.equal(form!.get("position"), "PHOTO_02");
  assert.match(String(form!.get("clientActionId")), /^[0-9a-f-]{36}$/);
  assert.equal((form!.get("file") as File).name, "foto.jpg");
  assert.match(tela.root.visible, /Foto de Reparo 2 enviada/);
  assert.equal(tela.rows()[1]!.querySelector(".badge")!.textContent, "Enviada");
});

test("fotos: a recusa mostra o motivo na posição, e reenviar o mesmo arquivo usa o mesmo número", async () => {
  const tela = await abrir({ upload: [{ status: 415, error: { code: "IMPOUND_PHOTO_UNSUPPORTED_MEDIA_TYPE", message: "technical" } }, { status: 413, error: { code: "ATTACHMENT_TOO_LARGE" } }] });
  await tela.openPhotos();
  await tela.openRow("Reparo 2");
  const same = tela.file();
  tela.choose("PHOTO_02", same);
  await tela.press("Enviar foto");
  assert.equal(tela.rows()[1]!.querySelector(".badge")!.textContent, "Recusada");
  assert.match(tela.openDetail().visible, /Formato não aceito/);
  assert.doesNotMatch(tela.root.visible, /technical/);
  await tela.press("Reenviar foto");
  assert.match(tela.openDetail().visible, /grande demais/);
});

test("fotos: o mesmo arquivo reenviado na mesma tela não muda o número do envio", async () => {
  const tela = await abrir({ upload: [{ status: 500, error: {} }] });
  await tela.openPhotos();
  await tela.openRow("Reparo 2");
  const same = tela.file();
  tela.choose("PHOTO_02", same);
  const send = tela.button("Enviar foto")!;
  send.click();
  await settle();
  await tela.press("Reenviar foto");
  const ids = tela.uploads().map((form) => form.get("clientActionId"));
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
});

test("fotos: sem permissão de envio ou com a reapresentação encerrada, some o envio e a tela diz por quê", async () => {
  for (const [reply, text] of [
    [{ status: 403, error: { code: "FORBIDDEN", reason: "photo_upload_not_allowed" } }, /credencial não permite enviar fotos/],
    [{ status: 409, error: { code: "PRESENTATION_CLOSED" } }, /já foi encerrada/],
  ] as const) {
    const tela = await abrir({ upload: [reply] });
    await tela.openPhotos();
    await tela.openRow("Reparo 2");
    tela.choose("PHOTO_02", tela.file());
    await tela.press("Enviar foto");
    assert.match(tela.root.visible, text);
    assert.equal(tela.button("Enviar foto"), undefined);
  }
});

test("fotos: sem a permissão na credencial, ou sem o servidor dizer, não há entrada, botão nem envio", async () => {
  for (const canUpload of [false, null] as const) {
    const tela = await abrir({ canUpload });
    await tela.press("Veículos a Apresentar");
    await tela.openRow("ABC1D00");
    assert.match(tela.openDetail().visible, /Prazo para apresentar/);
    assert.equal(tela.button("Fotos do reparo"), undefined);
    assert.equal(tela.button("Enviar foto"), undefined);
    assert.equal(tela.calls.filter((call) => call.path.startsWith(BASE)).length, 0);
  }
});

test("fotos: fora do alcance da credencial é acesso não permitido; sem internet e falha oferecem tentar de novo", async () => {
  const fora = await abrir({ photos: { status: 404, error: { code: "NOT_FOUND" } } });
  await fora.openPhotos();
  assert.match(fora.root.visible, /Acesso não permitido/);
  assert.equal(fora.rows().length, 0);
  const falha = await abrir({ photos: { status: 500, error: {} } });
  await falha.openPhotos();
  assert.match(falha.root.visible, /Não foi possível carregar/);
  assert.ok(falha.button("Tentar novamente"));
  const vazia = await abrir({ photos: { data: [] } });
  await vazia.openPhotos();
  assert.match(vazia.root.visible, /Nenhuma foto enviada ainda/);
});

test("fotos: sessão encerrada no envio volta ao acesso sem deixar dado na tela", async () => {
  const tela = await abrir({ upload: [{ status: 401, error: {} }] });
  await tela.openPhotos();
  await tela.openRow("Reparo 2");
  tela.choose("PHOTO_02", tela.file());
  await tela.press("Enviar foto");
  assert.match(tela.root.visible, /Sua sessão expirou/);
  assert.doesNotMatch(tela.root.textContent, /ABC1D00/);
});
