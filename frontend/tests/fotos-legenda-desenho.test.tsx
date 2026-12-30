import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { PHOTO_POSITION_DESCRIPTORS, PHOTO_STAGE_DESCRIPTORS } from "../../src/modules/impound/impound.intake.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// D-DONO-2712-FOTOS-LEGENDA-E-DESENHO.
//   T-FL-01 a legenda da miniatura e do visualizador é a posição; data e autor só na foto aberta.
//   T-FL-02 posição sem foto mostra o desenho do app, a legenda e "Sem foto"; não abre e não conta como foto.
//   T-FL-03 posição sem desenho no app: só o texto, sem imagem.
//   T-FL-04 o desenho segue o tipo do veículo; os arquivos e a tabela são os do app.

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
let blobs = 0;
URL.createObjectURL = () => `blob:foto-${++blobs}`;
URL.revokeObjectURL = () => undefined;
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => { consoleErrors.push(args.map(String).join(" ")); };
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { InspectionPhotosPanel } = await import("../src/modules/patios/processes/components/InspectionPhotosPanel");
const { LegacyPhotosSection } = await import("../src/modules/patios/processes/components/LegacyPhotosSection");
const { FotosSaidaPanelView, groupExitPhotos } = await import("../src/modules/patios/release/components/FotosSaidaPanel");
const { VehicleDrawingProvider, vehicleDrawingSide, vehicleDrawingType } = await import("../src/components/vehicle-drawing");
const { VEHICLE_DRAWING_FOLDERS, vehicleDrawingFolder, vehicleDrawingUrl } = await import("../src/components/vehicle-drawing/vehicle-drawing");
const { numberRepeatedLabels, shortPositionLabel } = await import("../src/modules/patios/processes/inspection-photos.labels");

const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let index = 0; index < 8; index++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const P = "process-test";
const photo = (id: string, stage: string, position: string, uploadedByName = "Pessoa Exemplo") => ({
  id, set: position, stage, position, status: "stored", duplicate: false, uploadedByName,
  fileUrl: `/api/v1/impound-processes/${P}/inspection/photos/${id}/download`, createdAt: "2026-12-20T13:00:00.000Z",
});
const viewWith = (photos: unknown[]) => ({
  inspection: { id: "i1" }, photos, requiredSets: ["FRONT"], complete: true,
  stages: PHOTO_STAGE_DESCRIPTORS, positions: PHOTO_POSITION_DESCRIPTORS.map((item) => ({ ...item, compareKey: item.compareKey ?? null })),
});
let failing = new Set<string>();
let legacy: unknown[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (/\/(download|file)$/.test(url)) {
    return [...failing].some((id) => url.includes(`/${id}/`)) ? json(503, { error: { message: "x" } }) : new Response(new Blob(["x"], { type: "image/jpeg" }), { status: 200 });
  }
  if (url.endsWith("/legacy-photos")) return json(200, { data: legacy });
  return json(200, { data: [] });
}) as typeof fetch;

async function mount(node: unknown, vehicleType: string | null = "sedan") {
  dom.storage.clear();
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(React.createElement(AuthProvider, null, React.createElement(VehicleDrawingProvider, { value: vehicleType }, node as never))); });
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}
const context = { permissions: ["impound:read", "screen:patios:processo:fotos:invalidar"] };
const panel = (view: unknown) => React.createElement(InspectionPhotosPanel, {
  processId: P, view, context, processSummary: { status: "ACTIVE_CUSTODY", enteredAt: null }, onChanged: () => undefined,
} as never);
const body = () => dom.doc.body as unknown as MiniDomElement;
const named = (root: MiniDomElement, name: RegExp) => elements(root, (el) => el.localName === "button" && name.test(String(propsOf(el)["aria-label"] ?? text(el))));
const images = (root: MiniDomElement) => elements(root, (el) => el.localName === "img");
const drawings = (root: MiniDomElement) => images(root).map((el) => String(propsOf(el).src)).filter((src) => src.endsWith(".png"));
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => (propsOf(el).onClick as () => void)());
  await settle();
}
// O recipiente da montagem não é do React: não tem props.
const classOf = (el: MiniDomElement) => { try { return String(propsOf(el).className ?? ""); } catch { return ""; } };
const byClass = (root: MiniDomElement, name: string) => elements(root, (el) => classOf(el).split(" ").includes(name));
const rowOf = (root: MiniDomElement, code: string) => elements(root, (el) => propsOf(el)["data-photo-position"] === code)[0];

test("T-FL-01 a legenda é a posição na miniatura, no título e na fila; data e autor só na foto aberta", async () => {
  failing = new Set();
  // Fora de ordem de propósito: a galeria segue a ordem das posições.
  const mounted = await mount(panel(viewWith([
    photo("teto", "ENTRY", "ROOF"), photo("esq", "ENTRY", "LEFT"), photo("frente-a", "ENTRY", "FRONT"), photo("frente-b", "ENTRY", "FRONT"), photo("painel", "ENTRY", "DASH_PANEL"),
  ])));
  try {
    await click(rowOf(mounted.container, "LEFT"));
    const thumbs = byClass(mounted.container, "inspection-photos__thumbs")[0]!;
    assert.equal(text(thumbs), "Lateral esquerda");
    await click(named(thumbs, /^Abrir foto: Lateral esquerda$/)[0]);

    const title = elements(body(), (el) => el.localName === "h2").map(text);
    assert.ok(title.includes("Lateral esquerda · Entrada"), `título: ${title.join(" | ")}`);
    assert.doesNotMatch(text(body()), /Galeria ·/);
    const queue = byClass(body(), "inspection-photos__gallery-thumbs")[0]!;
    assert.deepEqual(elements(queue, (el) => el.localName === "button").map(text), ["Frente 1", "Frente 2", "Lateral esquerda", "Teto", "Painel"]);
    assert.deepEqual(elements(queue, (el) => el.localName === "button").map((el) => propsOf(el)["aria-label"]), [
      "Abrir foto 1: Frente 1", "Abrir foto 2: Frente 2", "Abrir foto 3: Lateral esquerda", "Abrir foto 4: Teto", "Abrir foto 5: Painel",
    ]);
    assert.deepEqual(elements(queue, (el) => propsOf(el)["aria-pressed"] === true).map(text), ["Lateral esquerda"]);
    const line = byClass(body(), "inspection-photos__gallery-actions")[0]!;
    assert.match(text(line), /20\/12\/2026.*Pessoa Exemplo/);
    assert.match(text(line), /3 de 5/);
    assert.equal(images(byClass(body(), "inspection-photos__gallery")[0]!).map((el) => propsOf(el).alt).join(), "Lateral esquerda · Entrada");

    await click(named(body(), /^Próxima foto$/)[0]);
    assert.ok(elements(body(), (el) => el.localName === "h2").map(text).includes("Teto · Entrada"));
  } finally {
    await mounted.unmount();
  }
});

test("T-FL-01 rótulos curtos e numerados só quando a posição se repete", () => {
  assert.deepEqual(["Frente do veículo", "Traseira do veículo", "Lateral esquerda na saída", "Frente na saída", "Teto"].map(shortPositionLabel), ["Frente", "Traseira", "Lateral esquerda", "Frente", "Teto"]);
  assert.deepEqual(numberRepeatedLabels(["Frente", "Teto", "Frente"]), ["Frente 1", "Teto", "Frente 2"]);
});

test("T-FL-01 visualizador: fundo claro e fila com número inteiro de miniaturas", () => {
  const css = readFileSync(fileURLToPath(new URL("../src/styles/app.css", import.meta.url)), "utf8");
  const rule = (selector: string) => css.split("\n").find((line) => line.startsWith(`${selector} {`)) ?? "";
  assert.match(rule(".inspection-photos__gallery > img"), /background: var\(--surface-panel\)/);
  assert.match(rule(".inspection-photos__gallery-thumbs"), /grid-auto-columns: calc\(\(100% - \(var\(--por-vista\) - 1\) \* 8px\) \/ var\(--por-vista\)\)/);
  assert.match(rule(".inspection-photos__gallery-thumbs"), /scroll-snap-type: x mandatory/);
});

test("T-FL-02 ficha: posição sem foto mostra o desenho, a legenda e 'Sem foto'; não abre nem conta", async () => {
  failing = new Set();
  const mounted = await mount(panel(viewWith([photo("frente", "ENTRY", "FRONT")])));
  try {
    const rear = rowOf(mounted.container, "REAR")!;
    assert.match(text(rear), /Traseira do veículo.*Sem foto/);
    assert.equal(drawings(rear).length, 1);
    assert.equal(drawings(rowOf(mounted.container, "FRONT")!).length, 0, "posição com foto não leva desenho");
    await click(rear);
    const empty = byClass(byClass(mounted.container, "inspection-photos__detail")[0]!, "vehicle-empty")[0]!;
    assert.equal(text(empty), "TraseiraSem foto");
    assert.match(drawings(empty)[0]!, /\/sedan\/sedan-back\.png$/);
    assert.equal(propsOf(images(empty)[0]!).alt, "Desenho ilustrativo, não é foto: Traseira");
    assert.equal(elements(empty, (el) => el.localName === "button").length, 0, "não abre na galeria");

    const comparison = byClass(mounted.container, "inspection-photos__comparison");
    assert.equal(comparison.length, 1);
    assert.match(text(comparison[0]!), /^FrenteEntrada.*SaídaSem foto$/);
    assert.match(drawings(comparison[0]!)[0]!, /sedan-front\.png$/);

    await click(rowOf(mounted.container, "FRONT"));
    await click(named(mounted.container, /^Abrir foto: Frente$/)[0]);
    assert.match(text(byClass(body(), "inspection-photos__gallery-actions")[0]!), /1 de 1/);
  } finally {
    await mounted.unmount();
  }
});

test("T-FL-02 sem vistoria: as quatro posições do app aparecem sem foto, com a orientação", async () => {
  const mounted = await mount(panel(null));
  try {
    assert.match(text(mounted.container), /Registre a vistoria de recepção/);
    assert.deepEqual(byClass(mounted.container, "vehicle-empty").map(text), ["FrenteSem foto", "TraseiraSem foto", "Lateral esquerdaSem foto", "Lateral direitaSem foto"]);
    assert.equal(drawings(mounted.container).length, 4);
  } finally {
    await mounted.unmount();
  }
});

test("T-FL-02 foto que não carrega: desenho com 'Foto não disponível', tentar de novo e ainda escolhível", async () => {
  failing = new Set(["frente"]);
  const mounted = await mount(panel(viewWith([photo("frente", "ENTRY", "FRONT")])));
  try {
    await click(rowOf(mounted.container, "FRONT"));
    const thumbs = () => byClass(mounted.container, "inspection-photos__thumbs")[0]!;
    assert.match(text(thumbs()), /^FrenteFoto não disponível/);
    assert.equal(drawings(thumbs()).length, 1);
    assert.equal(named(thumbs(), /^Abrir foto/).length, 0);
    await click(named(thumbs(), /^Selecionar foto: Frente$/)[0]);
    assert.equal(propsOf(named(thumbs(), /^Selecionar foto: Frente$/)[0]!)["aria-pressed"], true);
    failing = new Set();
    await click(named(thumbs(), /^Tentar de novo: Frente$/)[0]);
    assert.equal(named(thumbs(), /^Abrir foto: Frente$/).length, 1);
    assert.equal(drawings(thumbs()).length, 0);
  } finally {
    failing = new Set();
    await mounted.unmount();
  }
});

test("T-FL-02 sistema antigo: foto não disponível vira o desenho da posição, também na saída", async () => {
  legacy = [
    { id: "a1", stage: "ENTRY", position: "LEFT", available: false },
    { id: "a2", stage: "EXIT", position: "PHOTO_02", available: false },
    { id: "a3", stage: "EXIT", position: "PHOTO_05", available: false },
  ];
  const mounted = await mount(React.createElement(LegacyPhotosSection, { processId: P, context } as never));
  try {
    const empty = byClass(mounted.container, "vehicle-empty");
    assert.deepEqual(empty.map(text), ["Foto não disponível", "Foto não disponível", "Foto não disponível"]);
    assert.match(text(mounted.container), /Lateral esquerda.*Traseira.*Teto/, "a legenda diz a posição");
    assert.deepEqual(empty.map((el) => drawings(el).map((src) => src.split("/").pop())), [["sedan-left.png"], ["sedan-back.png"], []]);
  } finally {
    await mounted.unmount();
  }
});

const exitView = (appearance: string) => renderToStaticMarkup(React.createElement(FotosSaidaPanelView, {
  appearance, context,
  state: { status: "ready", rows: groupExitPhotos(viewWith([]) as never), stale: false, canUpload: false, canInvalidate: false, busy: false, pendingFile: null, actionError: null, selectedPosition: "PHOTO_03", expandedPhotoId: null, invalidationPhotoId: null, invalidationReason: "" },
  handlers: {},
} as never));

test("T-FL-02 e T-FL-03 Fotos de saída: desenho nas quatro posições do app; nas outras só 'Sem foto'", () => {
  for (const appearance of ["A", "B"]) {
    const html = exitView(appearance);
    for (const side of ["front", "back", "left", "right"]) assert.match(html, new RegExp(`sedan-${side}\\.png`), `${appearance}: ${side}`);
    assert.equal(html.match(/<img/g)?.length, 4, `${appearance}: nenhuma imagem fora das quatro`);
    assert.equal(html.match(/Sem foto/g)?.length, appearance === "A" ? 12 : 24, `${appearance}: todas dizem Sem foto (na B, também no title)`);
    assert.doesNotMatch(html, /lucide-image/, `${appearance}: nenhum ícone genérico`);
  }
  assert.match(exitView("C"), /sedan-left\.png/);
});

test("T-FL-03 posição sem desenho no app: só a legenda e 'Sem foto', sem imagem nem moldura", async () => {
  const mounted = await mount(panel(viewWith([])));
  try {
    const roof = rowOf(mounted.container, "ROOF")!;
    assert.match(text(roof), /Teto.*Sem foto/);
    assert.equal(images(roof).length, 0);
    await click(roof);
    const empty = byClass(mounted.container, "vehicle-empty")[0]!;
    assert.equal(text(empty), "TetoSem foto");
    assert.equal(images(empty).length, 0);
    assert.equal(byClass(empty, "vehicle-empty__drawing").length, 0);
    assert.match(String(propsOf(empty).className), /vehicle-empty--plain/);
  } finally {
    await mounted.unmount();
  }
  const css = readFileSync(fileURLToPath(new URL("../src/styles/app.css", import.meta.url)), "utf8");
  assert.match(css, /\.vehicle-empty--md\.vehicle-empty--plain \{[^}]*border: 0/);
});

test("T-FL-04 o desenho segue o tipo do veículo; enquanto o tipo não chega, nenhum desenho", async () => {
  const truck = await mount(panel(viewWith([])), "truck");
  assert.ok(drawings(truck.container).length > 0 && drawings(truck.container).every((src) => /\/truck\/truck-/.test(src)));
  await truck.unmount();
  const waiting = await mount(panel(viewWith([])), null);
  assert.equal(drawings(waiting.container).length, 0);
  await waiting.unmount();

  const cases: [string, string, string][] = [
    ["Moto de carga", "MOTORCYCLE", "motorcycle"], ["Automóvel", "CAR", "sedan"], ["Caminhonete", "CAR", "pickup"], ["Picape cabine dupla", "CAR", "pickup"],
    ["Furgão", "CAR", "van"], ["Van escolar", "CAR", "van"], ["Micro-ônibus", "TRUCK", "bus"], ["Ônibus", "TRUCK", "bus"], ["Caminhão", "TRUCK", "truck"],
    ["Carreta", "TRUCK", "truck"], ["Pesados", "TRUCK", "truck"], ["Avançado", "CAR", "sedan"], ["Tipo novo", "OUTRA", "sedan"],
  ];
  for (const [name, category, expected] of cases) assert.equal(vehicleDrawingType({ name, category }), expected, name);
  assert.equal(vehicleDrawingType(null), "sedan");
  assert.equal(vehicleDrawingSide({ code: "PHOTO_03", compareKey: "LEFT" }), "left");
  assert.equal(vehicleDrawingSide({ code: "constructor" }), null);
});

test("T-FL-04 ficha e janela do dossiê passam o tipo do cadastro aos desenhos", () => {
  for (const file of ["pages/ProcessoDossiePage.tsx", "components/VehicleDossieModal.tsx"]) {
    const source = readFileSync(fileURLToPath(new URL(`../src/modules/patios/processes/${file}`, import.meta.url)), "utf8");
    assert.match(source, /<VehicleDrawingProvider value=\{vehicleType === undefined \? null : vehicleDrawingType\(vehicleType\)\}>/, file);
    assert.match(source, /useVehicleType\(context, /, file);
  }
});

test("T-FL-04 os arquivos são cópia fiel dos do app e a tabela é a do app", () => {
  const app = new URL("../../mobile/flutter_app/", import.meta.url);
  const hash = (url: URL | string) => createHash("sha256").update(readFileSync(url)).digest("hex");
  const folders = [...new Set(Object.values(VEHICLE_DRAWING_FOLDERS))].sort();
  assert.deepEqual(readdirSync(new URL("../src/components/vehicle-drawing/images/", import.meta.url)).sort(), folders);
  let files = 0;
  for (const folder of folders) {
    for (const side of ["front", "back", "left", "right"] as const) {
      const copy = fileURLToPath(vehicleDrawingUrl(folder, side));
      assert.ok(existsSync(copy), copy);
      assert.equal(hash(copy), hash(new URL(`assets/images/${folder}/${folder}-${side}.png`, app)), `${folder}-${side}`);
      files++;
    }
  }
  assert.equal(files, 24);
  const dart = readFileSync(new URL("lib/features/checklists/ui/vehicle_asset_helper.dart", app), "utf8");
  const map = /_folderMap[^{]*\{([^}]*)\}/.exec(dart)![1]!;
  assert.deepEqual(Object.fromEntries([...map.matchAll(/'(\w+)':\s*'(\w+)'/g)].map((match) => [match[1], match[2]])), VEHICLE_DRAWING_FOLDERS);
  assert.equal(vehicleDrawingFolder("PICKUP"), "pickup");
  assert.equal(vehicleDrawingFolder("disco voador"), "sedan");
});
