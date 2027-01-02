import assert from "node:assert/strict";
import test from "node:test";

import { toPortalDashboardDto } from "../src/modules/authority/authority-portal.dto.js";
import { PORTAL_QUEUE_METADATA } from "../src/modules/authority/authority-portal-queue.service.js";
import { abrir as abrirPortal, portal, SESSION, settle, type El, type Reply, type Server } from "./helpers/authority-portal-dom.js";

// B-LEG-M10-05 (05e) — o portal REAL (main.ts + api.ts), executado num DOM mínimo com a rede dublada. As filas são as do
// servidor (PORTAL_QUEUE_METADATA), nunca uma lista escrita aqui.
const count = (id: string) => ({ "impound-queue": 21, released: 2, "other-destinations": 0, "official-justice": 1, presentations: 2 })[id] ?? 0;
const vehicle = (id: string, n: number) => ({ processId: `proc-${id}-${n}`, vehiclePlate: `ABC${n}D00`, vehicleBrand: "Marca", vehicleModel: "Modelo", enteredAt: "2026-12-01T12:00:00.000Z", yardName: "Pátio Central", status: "ACTIVE_CUSTODY", ownerName: "PROPRIETARIO-SIGILOSO", tenantId: "org-interna" });
const server: Server = (path, query) => {
  const id = path.split("/").at(-1)!;
  if (id === "challenge") return { data: { challengeId: "c", salt: "s", difficulty: 1, expiresAt: "2099-01-01T00:00:00.000Z" } };
  if (id === "login") return { data: { session: SESSION, authorityName: "Órgão", locationNoticeRequired: false } };
  if (id === "location-notice") return { data: { version: "1", notice: "Aviso.", accepted: true, locationNoticeRequired: false } };
  if (id === "queues") return { data: { queues: PORTAL_QUEUE_METADATA } };
  if (id === "dashboard") return { data: toPortalDashboardDto(PORTAL_QUEUE_METADATA.filter((meta) => meta.id !== "dashboard").map((meta) => ({ ...meta, count: count(meta.id) }))) };
  const limit = Number(query.get("limit")), offset = Number(query.get("offset"));
  const total = count(id);
  // As duas apresentações têm o MESMO prazo, já passado no relógio daqui: quem diz a situação é o servidor.
  const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => (id === "presentations"
    ? { presentationId: `ap-${i}`, vehiclePlate: `APR${i}A00`, dueAt: "2020-01-01T12:00:00.000Z", state: i === 0 ? "OPEN" : "OVERDUE" }
    : vehicle(id, offset + i)));
  return { data: { items, total, limit, offset } };
};
const abrir = (reply: Server = server) => abrirPortal(reply);

test("T-05E-01 o portal descobre as filas no servidor e abre cada uma pela rota que veio de lá", async () => {
  const tela = await abrir();
  assert.deepEqual(tela.tabs().slice(5), PORTAL_QUEUE_METADATA.map((meta) => meta.label));
  assert.equal(tela.tabs()[4], "Prestação mensal");
  for (const meta of PORTAL_QUEUE_METADATA) {
    await tela.press(meta.label);
    assert.ok(tela.calls.at(-1)!.path.startsWith(meta.endpoint), meta.id);
    assert.equal(tela.calls.at(-1)!.auth, `Bearer ${SESSION}`);
    assert.deepEqual([tela.active(), tela.title()], [meta.label, meta.label]);
  }
  const outra = await abrir((path, query) => (path.endsWith("/queues") ? { data: { queues: [{ id: "nova", label: "Fila Nova", endpoint: "/portal/v1/authority/nova" }, { id: "fora", label: "Fora", endpoint: "https://outro.test/x" }] } } : server(path, query)));
  assert.deepEqual(outra.tabs().slice(5), ["Fila Nova"], "a aba nasce do servidor, e rota de fora do portal não vira aba");
});

test("T-05E-02 o painel fecha com as filas: cada bloco abre a sua, com o mesmo total, e o filtro sai com um clique", async () => {
  const tela = await abrir();
  for (const meta of PORTAL_QUEUE_METADATA.filter((item) => item.id !== "dashboard")) {
    await tela.press("Dashboard");
    await tela.press(new RegExp(`^${meta.label}: ${count(meta.id)} `));
    assert.equal(tela.title(), meta.label);
    if (count(meta.id) > 0) assert.match(tela.root.visible, new RegExp(`de ${count(meta.id)} `));
    assert.match(tela.root.visible, new RegExp(`Aberto pelo painel: ${meta.label}`));
    await tela.press(/Tirar o filtro/);
    assert.equal(tela.title(), "Dashboard");
  }
  await tela.press("Em Pátio");
  assert.equal(tela.rows().length, 20);
  await tela.press("Próxima");
  assert.equal(tela.rows().length, 1);
  assert.match(tela.root.visible, /21–21 de 21/);
});

test("T-05E-03 a situação da apresentação é a do servidor, não a do relógio do aparelho", async () => {
  const tela = await abrir();
  await tela.press("Veículos a Apresentar");
  assert.deepEqual(tela.rows().map((row) => row.querySelector(".badge")!.textContent), ["No prazo", "Vencida"]);
});

test("T-05E-05 401, 403 e 404 não revelam nada, e a sessão nunca vai para a página, o armazenamento ou o registro", async () => {
  for (const status of [404, 500, 403]) {
    const tela = await abrir((path, query) => (path.endsWith("/released") ? { status, error: { code: "X", message: "fila RELEASED da unidade 42 existe" } } : server(path, query)));
    await tela.press("Em Pátio");
    await tela.press("Liberados");
    assert.match(tela.root.visible, /Não foi possível carregar/, String(status));
    assert.doesNotMatch(tela.root.textContent, /unidade 42|ABC\d|\b40[134]\b/, String(status));
  }
  const tela = await abrir((path, query) => (path.endsWith("/released") ? { status: 401, error: { message: "credencial 42 revogada" } } : server(path, query)));
  await tela.press("Em Pátio");
  assert.doesNotMatch(tela.root.textContent, /SIGILOSO|org-interna|proc-impound/, "campo a mais do servidor não vai para a tela");
  const guardado = () => JSON.stringify([...tela.stored]) + tela.logs.join() + tela.root.textContent;
  assert.ok(!guardado().includes(SESSION));
  await tela.press("Liberados");
  assert.match(tela.root.visible, /Sua sessão expirou/);
  assert.doesNotMatch(tela.root.textContent, /credencial 42|ABC\d|Liberados/);
  assert.ok(!guardado().includes(SESSION));
});

test("T-05E-05 aviso de localização que voltou a ser exigido reabre o aviso, em vez de culpar a conexão", async () => {
  let exigido = false;
  const tela = await abrir((path, query) => {
    if (path.endsWith("/location-notice")) return { data: { version: "2", notice: "Texto novo do aviso.", accepted: !exigido, locationNoticeRequired: exigido } };
    return exigido ? { status: 403, error: { code: "LOCATION_NOTICE_REQUIRED" } } : server(path, query);
  });
  exigido = true;
  await tela.press("Em Pátio");
  assert.match(tela.root.visible, /Texto novo do aviso/);
  assert.doesNotMatch(tela.root.visible, /Verifique sua conexão/);
});

test("T-05E-01 resposta atrasada da fila anterior não troca a fila aberta", async () => {
  let solta: (() => void) | undefined;
  const tela = await abrir((path, query) => (path.endsWith("/impound-queue") ? new Promise((resolve) => { solta = () => resolve(server(path, query)); }) : server(path, query)));
  await tela.press("Em Pátio");
  await tela.press("Liberados");
  solta!();
  await settle();
  assert.deepEqual([tela.title(), tela.rows().length], ["Liberados", 2]);
});

test("T-05E-06 linha é botão com um detalhe por vez, Esc fecha e devolve o foco, e o título recebe o foco ao abrir", async () => {
  const tela = await abrir();
  await tela.press("Em Pátio");
  assert.equal(tela.page.focused?.textContent, "Em Pátio");
  const [first, second] = tela.rows() as [El, El];
  assert.equal(first.tag, "button");
  first.click();
  second.click();
  assert.equal(tela.details().length, 1);
  assert.deepEqual([first.attrs.get("aria-expanded"), second.attrs.get("aria-expanded")], ["false", "true"]);
  tela.root.querySelector(".row-list")!.fire("keydown", { key: "Escape" });
  assert.equal(tela.details().length, 0);
  assert.equal(tela.page.focused, second);
});

// ── Contraste, foco e zoom, lidos do estilo entregue ─────────────────────────────────────────────────────────────
const css = portal("src/styles.css");
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };
const rule = (selector: string) => new RegExp(`(?:^|\\n)${selector.replaceAll(".", "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";

test("T-05E-06 contraste do texto e do foco nos três temas, alvo de toque e zoom liberado", () => {
  const base = Object.fromEntries([...rule(":root").matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]!.trim()]));
  for (const theme of ["", '[data-theme="dark"]', '[data-theme="contrast"]']) {
    const block = theme ? new RegExp(`:root\\${theme.replace("]", "\\]")} \\{([^}]*)\\}`).exec(css)![1]! : "";
    const token: Record<string, string> = { ...base, ...Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]!.trim()])) };
    const tab = /color: var\(--([a-z-]+)\)/.exec(rule(".nav-tab-active"))![1]!;
    for (const [front, back, min] of [["ink", "card", 4.5], ["muted", "card", 4.5], ["ink", "bg", 4.5], ["muted", "bg", 4.5], [tab, "card", 4.5], ["danger", "card", 4.5], ["foco", "card", 3], ["foco", "bg", 3]] as const) {
      assert.match(token[front]!, /^#[0-9a-f]{6}$/i, `${theme || "claro"} ${front}: cor cheia`);
      assert.ok(ratio(token[front]!, token[back]!) >= min, `${theme || "claro"}: ${front} sobre ${back} = ${ratio(token[front]!, token[back]!).toFixed(2)}`);
    }
  }
  // O amarelo da marca não se lê como texto sobre a superfície clara: a marca do cabeçalho é a imagem do selo.
  const amarelo = [...css.matchAll(/\n([^\s{}@][^{}]*) \{([^}]*)\}/g)].filter((m) => /(?:^|\s)color: var\(--brand\)/.test(m[2]!)).map((m) => m[1]);
  assert.deepEqual(amarelo, []);
  assert.match(css, /\n\.row \{[^}]*height: 44px/);
  assert.doesNotMatch(portal("index.html"), /user-scalable\s*=\s*no|maximum-scale/);
});

test("T-13-05 prestação mensal no portal: totais do servidor, bloco filtra pela data e dado pessoal não aparece", async () => {
  const month = (path: string, query: URLSearchParams): Reply | Promise<Reply> => (path.endsWith("/monthly-information")
    ? { data: { items: [{ plate: "TST7B81", make: "Ford", model: "Ka", entryDate: "01/12/2026", receivedAmount: "10,00", vehicleStatus: "ACTIVE_CUSTODY", ownerName: "PROPRIETARIO-SIGILOSO" }, { plate: "TST7B82", vehicleStatus: "Em Pátio" }, { plate: "TST7B83", vehicleStatus: "ESTADO_NOVO" }], total: 3, limit: Number(query.get("limit")), offset: 0, totals: { collected: 12, released: 7, inYard: 5, receivedAmount: "4.321,09" }, coverage: { custodyPartial: true } } }
    : server(path, query));
  const tela = await abrir(month);
  await tela.press("Prestação mensal");
  const shown = tela.root.visible;
  for (const value of ["12", "7", "4.321,09", "01/12/26", "Em Pátio", "Situação não informada", "informações incompletas"]) assert.ok(shown.includes(value), value);
  assert.doesNotMatch(shown, /PROPRIETARIO-SIGILOSO|ACTIVE_CUSTODY|ESTADO_NOVO/);
  const released = tela.root.all((el) => el.classes.includes("dash-card") && el.textContent.startsWith("Liberados"))[0]!;
  released.click();
  await settle();
  assert.match(tela.calls.at(-1)!.path, /dateMode=exit/);
});

test("T-RAP-PORTAL-01 · reenvia somente a posição com falha com o mesmo arquivo e identificador", async () => {
  const photos = new Map<string, { opaqueRef: string; position: string; capturedAt: string; status: string }>();
  const tela = await abrir((path, query, method) => {
    if (path.endsWith("/presentations")) {
      return { data: { items: [{ processId: "reparo-1", presentationId: "ap-1", vehiclePlate: "TST1A23", dueAt: "2099-01-01T12:00:00Z", state: "OPEN" }], total: 1, limit: 20, offset: 0, canUploadRepairPhotos: true } };
    }
    if (path.endsWith("/repair-photos") && method === "POST") {
      const form = tela.calls.at(-1)!.body as FormData;
      const key = String(form.get("clientActionId"));
      const photo = { opaqueRef: key, position: String(form.get("position")), capturedAt: "2026-12-30T12:00:00Z", status: "stored" };
      if (photos.has(key)) return { status: 201, data: photo };
      photos.set(key, photo);
      return { status: 503 };
    }
    if (path.endsWith("/repair-photos")) return { data: [...photos.values()], uploadAvailability: "allowed" };
    return server(path, query, method);
  });
  await tela.press("Veículos a Apresentar");
  tela.rows()[0]!.click();
  await tela.press("Fotos do reparo");
  assert.equal(tela.rows().length, 18);
  await tela.press(/Sem foto: 18 posições/);
  tela.rows()[17]!.click();
  tela.root.querySelector("#foto-PHOTO_18")!.files = [new File(["imagem"], "reparo-18.png", { type: "image/png" })];
  await tela.press("Enviar foto");
  assert.match(tela.root.visible, /checagem de segurança está indisponível/);
  await tela.press(/Tirar o filtro/);
  await tela.press(/Sem foto: 18 posições/);
  tela.rows()[17]!.click();
  await tela.press("Reenviar foto");

  const uploads = tela.calls.filter((call) => call.method === "POST" && call.path.endsWith("/repair-photos"));
  assert.equal(uploads.length, 2);
  assert.deepEqual(uploads.map((call) => (call.body as FormData).get("position")), ["PHOTO_18", "PHOTO_18"]);
  const files = uploads.map((call) => (call.body as FormData).get("file") as File);
  assert.deepEqual(await Promise.all(files.map((file) => file.text())), ["imagem", "imagem"]);
  assert.equal(photos.size, 1);
  assert.equal(tela.rows().length, 17);
  assert.match(tela.root.visible, /Foto de Reparo 18 enviada/);
});

test("T-RAP-PORTAL-02 · recusa, versão corrigida e ações ocultas sem a concessão", async () => {
  let allowed = false;
  let denyUpload = false;
  const rejected = { opaqueRef: "recusada", position: "PHOTO_01", capturedAt: "2026-12-29T12:00:00Z", status: "invalidated", rejectionReason: "Placa ilegível" };
  const corrected = { opaqueRef: "corrigida", position: "PHOTO_01", capturedAt: "2026-12-30T12:00:00Z", status: "stored" };
  const photos = [rejected];
  const tela = await abrir((path, query, method) => {
    if (path.endsWith("/presentations")) {
      return { data: { items: [{ processId: "reparo-1", presentationId: "ap-1", vehiclePlate: "TST1A23", dueAt: "2099-01-01T12:00:00Z", state: "OPEN" }], total: 1, limit: 20, offset: 0, canUploadRepairPhotos: allowed } };
    }
    if (path.endsWith("/repair-photos") && method === "POST") {
      if (denyUpload) return { status: 403, error: { code: "FORBIDDEN" } };
      photos.push(corrected);
      return { status: 201, data: corrected };
    }
    if (path.endsWith("/repair-photos")) return { data: photos, uploadAvailability: "allowed" };
    return server(path, query, method);
  });
  await tela.press("Veículos a Apresentar");
  tela.rows()[0]!.click();
  assert.equal(tela.button("Fotos do reparo"), undefined);
  allowed = true;
  await tela.press("Veículos a Apresentar");
  tela.rows()[0]!.click();
  await tela.press("Fotos do reparo");
  tela.rows()[0]!.click();
  assert.match(tela.root.visible, /Recusada.*Placa ilegível/);
  assert.equal(tela.calls.some((call) => call.path.endsWith("/recusada")), false);
  const photo = new File(["corrigida"], "reparo-01.png", { type: "image/png" });
  tela.root.querySelector("#foto-PHOTO_01")!.files = [photo];
  await tela.press("Enviar foto");
  assert.match(tela.root.visible, /Com foto 1 posição/);
  assert.match(tela.root.visible, /Foto de Reparo 1 enviada/);
  assert.equal(tela.root.querySelector(".repair-photo-strip")!.querySelectorAll("figure").length, 2);
  assert.ok(tela.calls.some((call) => call.path.endsWith("/corrigida")));
  denyUpload = true;
  tela.root.querySelector("#foto-PHOTO_01")!.files = [new File(["nova"], "nova.png", { type: "image/png" })];
  await tela.press("Enviar foto");
  assert.match(tela.root.visible, /Sua credencial não permite enviar fotos/);
  assert.equal(tela.button("Enviar foto"), undefined);
});

test("T-RAP-PORTAL-04 · a leitura do reparo atualiza a possibilidade de envio antes de oferecer a ação", async () => {
  for (const [uploadAvailability, message] of [
    ["forbidden", /Sua credencial não permite enviar fotos/],
    ["closed", /Esta reapresentação já foi encerrada/],
    [undefined, /Sua credencial não permite enviar fotos/],
  ] as const) {
    const tela = await abrir((path, query, method) => {
      if (path.endsWith("/presentations")) {
        return { data: { items: [{ processId: "reparo-1", presentationId: "ap-1", vehiclePlate: "TST1A23", dueAt: "2099-01-01T12:00:00Z", state: "OPEN" }], total: 1, limit: 20, offset: 0, canUploadRepairPhotos: true } };
      }
      if (path.endsWith("/repair-photos")) return { data: [], uploadAvailability };
      return server(path, query, method);
    });
    await tela.press("Veículos a Apresentar");
    tela.rows()[0]!.click();
    await tela.press("Fotos do reparo");
    tela.rows()[0]!.click();
    assert.match(tela.root.visible, message);
    assert.equal(tela.root.querySelector("#foto-PHOTO_01"), null);
    assert.equal(tela.button("Enviar foto"), undefined);
  }
});
