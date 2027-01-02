import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

import { elements, installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";

// B-PLAT-SIDEBAR-NOVA (F1) — o console da plataforma monta a MESMA sidebar do ERP (components/shell/Sidebar), com os
// itens, as permissões e os rótulos próprios dele. Modelo: marca-shell-org.test.tsx e b-plat-menu-unico.test.ts.
//   T-01  uma só sidebar (`aside.ps-sb`), um só `nav` "Menu principal", o topo mostra a caminhonete da fonte única, sem a marca antiga;
//   T-02  nenhuma segunda sidebar no código: todo layout com `<Outlet` monta a `Sidebar` da biblioteca e não tem `<aside`/`<nav`;
//   T-03  menu igual ao de `platformMenuGroups` e um só item ativo (também numa rota de detalhe);
//   T-04  recolher, sair (limpa o contexto, sai, vai para /login), cartão de quem entrou, aparência só da plataforma, com a busca e sem sino;
//   T-05  a barra de cima e a página ficam dentro do cartão (`ps-conteudo`), a página dentro de `PlatformPermissionScope`;
//   T-08  o ícone da marca não tem caixa: a regra `.ps-sb__marca` é transparente e sem borda, os tokens da caixa não existem mais,
//         e o PNG oficial tem os 4 cantos transparentes.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, []);
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router-dom");
const { PlatformLayout } = await import("../src/layouts/PlatformLayout");
const { platformMenuGroups } = await import("../src/navigation/platformNavigation");
const { PATIOSUL_CAMINHONETE } = await import("../src/brand/patiosul");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { authSessionStorageKey, setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");
const CONTEXT_KEY = "erp-techsolutions.active-context";

const FULL = {
  roles: ["Super Admin"],
  permissions: ["platform:health:read", "platform:tenants:read", "platform:cloud-cost-allocation:read", "platform:billing:read"],
} as const;

function seed(name: string | null = "Marina Exemplo") {
  dom.storage.clear();
  const user = { ...mockSession.user, permissions: [...FULL.permissions], roles: [...FULL.roles] } as Record<string, unknown>;
  if (name === null) delete user.name;
  else user.name = name;
  setStoredAuthSession({ ...mockSession, user: user as typeof mockSession.user });
}

let lastPath = "";
function PathProbe() {
  lastPath = useLocation().pathname;
  return null;
}

function tree(path: string) {
  return h(
    MemoryRouter,
    { initialEntries: [path] },
    h(
      AuthProvider,
      null,
      h(
        TenantProvider,
        null,
        h(
          PermissionProvider,
          null,
          h(PathProbe),
          h(
            Routes,
            null,
            h(Route, { path: "/login", element: h("p", { "data-rota": "login" }, "tela de login") }),
            h(Route, { element: h(PlatformLayout) }, h(Route, { path: "*", element: h("p", { "data-rota": "conteudo" }, "pagina") })),
          ),
        ),
      ),
    ),
  );
}

async function mount(path = "/platform/overview") {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(tree(path) as never));
  return {
    container: container as MiniDomElement,
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

const byTag = (root: MiniDomElement, tag: string) => elements(root, (el) => el.localName === tag);
const classOf = (el: MiniDomElement) => (el.getAttribute("class") ?? "").split(/\s+/);
const named = (el: MiniDomElement) => el.getAttribute("aria-label") ?? text(el).trim();

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, acc);
    else if (/\.(ts|tsx)$/.test(entry)) acc.push(full);
  }
  return acc;
}

test("B-PLAT-SIDEBAR-NOVA T-01: o console monta a sidebar única com a marca da fonte", async () => {
  seed();
  const view = await mount();
  try {
    const asides = byTag(view.container, "aside");
    assert.equal(asides.length, 1, "um único aside");
    assert.ok(classOf(asides[0]).includes("ps-sb"), "o aside é a sidebar da biblioteca (ps-sb)");
    const navs = byTag(view.container, "nav");
    assert.equal(navs.length, 1, "um único nav");
    assert.equal(navs[0].getAttribute("aria-label"), "Menu principal");
    const topo = elements(view.container, (el) => classOf(el).includes("ps-sb__topo"));
    assert.equal(topo.length, 1);
    // D-DONO-0101-SIDEBAR-NOME-DO-PATIO: o console não tem organização: só a caminhonete, sem nome.
    assert.equal(text(topo[0]).trim(), "", "sem nome ao lado no console");
    const logos = elements(topo[0], (el) => el.tagName.toLowerCase() === "img");
    assert.deepEqual(logos.map((el) => el.getAttribute("src")), [PATIOSUL_CAMINHONETE], "a caminhonete da fonte única");
    for (const logo of logos) assert.equal(logo.getAttribute("alt"), "");
    const body = text(view.container);
    assert.doesNotMatch(body, /TechSolutions/i);
    assert.doesNotMatch(body, /PLATAFORMA ERP/);
  } finally {
    await view.unmount();
  }
});

test("B-PLAT-SIDEBAR-NOVA T-02: não existe segunda sidebar no código", () => {
  const files = sourceFiles(SRC);
  const layouts = files.filter((file) => /<Outlet/.test(readFileSync(file, "utf8")) && !/\/components\/shell\//.test(file.replace(/\\/g, "/")));
  const names = layouts.map((file) => relative(SRC, file).replace(/\\/g, "/")).sort();
  assert.deepEqual(names, ["layouts/AppShell.tsx", "layouts/PlatformLayout.tsx"], "os layouts com <Outlet conhecidos");
  for (const file of layouts) {
    const source = readFileSync(file, "utf8");
    assert.match(source, /<Sidebar\b/, `${file} monta a Sidebar`);
    assert.match(source, /from "\.\.\/components\/shell"/, `${file} importa a Sidebar de components/shell`);
    assert.doesNotMatch(source, /<aside\b/, `${file} não desenha <aside`);
    assert.doesNotMatch(source, /<nav\b/, `${file} não desenha <nav`);
  }
  const declaring = files
    .filter((file) => /(export\s+)?(function|const|class)\s+Sidebar\b/.test(readFileSync(file, "utf8")))
    .map((file) => relative(SRC, file).replace(/\\/g, "/"));
  assert.deepEqual(declaring, ["components/shell/Sidebar.tsx"], "só a biblioteca declara uma Sidebar");
  assert.equal(existsSync(resolve(SRC, "brand/techsolutions-logo-main.svg")), false);
});

test("B-PLAT-SIDEBAR-NOVA T-03: menu igual e um só item ativo", async () => {
  seed();
  const view = await mount("/platform/tenants/123");
  try {
    const expected = platformMenuGroups(FULL);
    const groups = elements(view.container, (el) => el.getAttribute("role") === "group");
    assert.deepEqual(
      groups.map((group) => byTag(group, "a").map((a) => [text(a).trim(), a.getAttribute("href")])),
      expected.map((group) => group.items.map((item) => [item.label, item.path])),
    );
    const current = elements(view.container, (el) => el.getAttribute("aria-current") === "page");
    assert.equal(current.length, 1, "um só item ativo");
    assert.equal(current[0].getAttribute("href"), "/platform/tenants");
  } finally {
    await view.unmount();
  }
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Super Admin"], permissions: ["platform:health:read"] } });
  const limited = await mount();
  try {
    // Só o menu: a engrenagem do cartão não é item de menu.
    const links = byTag(byTag(limited.container, "nav")[0], "a").map((a) => text(a).trim());
    assert.deepEqual(links, platformMenuGroups({ roles: ["Super Admin"], permissions: ["platform:health:read"] }).flatMap((group) => group.items.map((item) => item.label)));
    assert.ok(!links.includes("Cobrança") && !links.includes("Custo da nuvem"), "item sem permissão não aparece");
  } finally {
    await limited.unmount();
  }
});

test("B-PLAT-SIDEBAR-NOVA T-04: recolher, sair, cartão e aparência", async () => {
  seed("Marina Exemplo");
  const events: string[] = [];
  const storage = (globalThis as unknown as { window: { localStorage: { removeItem: (key: string) => void } } }).window.localStorage;
  const originalRemove = storage.removeItem;
  storage.removeItem = (key: string) => {
    events.push(`remove:${key}`);
    originalRemove(key);
  };
  const view = await mount();
  try {
    const side = byTag(view.container, "aside")[0];
    assert.equal(side.getAttribute("data-estado"), "aberta");
    const recolher = elements(view.container, (el) => el.localName === "button" && named(el) === "Recolher menu");
    assert.equal(recolher.length, 1);
    await act(async () => {
      recolher[0].click();
    });
    assert.equal(byTag(view.container, "aside")[0].getAttribute("data-estado"), "recolhida");
    const expandir = elements(view.container, (el) => el.localName === "button" && named(el) === "Expandir menu");
    assert.equal(expandir.length, 1);
    await act(async () => {
      expandir[0].click();
    });
    assert.equal(byTag(view.container, "aside")[0].getAttribute("data-estado"), "aberta");

    const usuario = elements(view.container, (el) => classOf(el).includes("ps-sb__usuario"))[0];
    assert.match(text(usuario), /Marina Exemplo/);
    assert.match(text(usuario), /Admin Plataforma/);
    assert.doesNotMatch(text(view.container), /Super-administrador/);

    assert.equal(elements(view.container, (el) => el.getAttribute("aria-label") === "Aparência das telas").length, 0, "o menu antigo saiu");

    assert.equal(elements(view.container, (el) => classOf(el).includes("ps-sb__busca")).length, 1, "a busca da sidebar existe (B-PLAT-SIDEBAR-BUSCA)");
    assert.equal(elements(view.container, (el) => classOf(el).includes("ps-sb__sino")).length, 0, "sem sino na sidebar do console");

    const sair = elements(view.container, (el) => el.localName === "button" && named(el) === "Sair");
    assert.equal(sair.length, 1, "um único botão Sair");
    events.length = 0;
    await act(async () => {
      sair[0].click();
    });
    const tenant = events.indexOf(`remove:${CONTEXT_KEY}`);
    const session = events.indexOf(`remove:${authSessionStorageKey}`);
    assert.ok(tenant >= 0, `limpa o contexto (${events.join(" → ")})`);
    assert.ok(session > tenant, `sai depois de limpar o contexto (${events.join(" → ")})`);
    assert.equal(lastPath, "/login");
  } finally {
    storage.removeItem = originalRemove;
    await view.unmount();
  }
  seed(null);
  const semNome = await mount();
  try {
    const usuario = elements(semNome.container, (el) => classOf(el).includes("ps-sb__usuario"))[0];
    assert.match(text(usuario), /Admin Plataforma/, "sem nome, o perfil");
  } finally {
    await semNome.unmount();
  }
});

test("B-PLAT-SIDEBAR-NOVA T-05: a barra de cima e a página ficam dentro do cartão", async () => {
  seed();
  const view = await mount("/platform/health");
  try {
    const cartao = elements(view.container, (el) => classOf(el).includes("ps-conteudo"));
    assert.equal(cartao.length, 1);
    const header = byTag(cartao[0], "header");
    assert.equal(header.length, 1, "a barra de cima está dentro do cartão");
    assert.match(text(header[0]), /Saúde do Sistema/);
    assert.doesNotMatch(text(header[0]), /Buscar organização, recurso, serviço…/, "sem a busca decorativa");
    assert.match(text(header[0]), /Todas as organizações/);
    const rolagem = elements(cartao[0], (el) => classOf(el).includes("ps-conteudo__rolagem"));
    assert.equal(rolagem.length, 1);
    assert.equal(elements(rolagem[0], (el) => el.getAttribute("data-rota") === "conteudo").length, 1, "a página rola dentro do cartão");
    assert.equal(byTag(view.container, "header").length, 1, "nenhuma barra de cima fora do cartão");
  } finally {
    await view.unmount();
  }
});

function pngCornersAlpha(file: string): number[] {
  const buffer = readFileSync(file);
  assert.equal(buffer.subarray(1, 4).toString("latin1"), "PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const chunks: Buffer[] = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("latin1");
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, "8 bits por canal");
      colorType = data[9];
    }
    if (type === "IDAT") chunks.push(data);
    offset += 12 + length;
  }
  assert.equal(colorType, 6, "RGBA");
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * 4 + 1;
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * stride];
    for (let x = 0; x < width * 4; x += 1) {
      const cur = raw[y * stride + 1 + x];
      const left = x >= 4 ? pixels[y * width * 4 + x - 4] : 0;
      const up = y > 0 ? pixels[(y - 1) * width * 4 + x] : 0;
      const upLeft = y > 0 && x >= 4 ? pixels[(y - 1) * width * 4 + x - 4] : 0;
      let value = cur;
      if (filter === 1) value = cur + left;
      else if (filter === 2) value = cur + up;
      else if (filter === 3) value = cur + Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value = cur + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      }
      pixels[y * width * 4 + x] = value & 255;
    }
  }
  const at = (x: number, y: number) => pixels[(y * width + x) * 4 + 3];
  return [at(0, 0), at(width - 1, 0), at(0, height - 1), at(width - 1, height - 1)];
}

test("B-PLAT-SIDEBAR-NOVA T-08: o ícone da marca não tem caixa", () => {
  const css = readFileSync(resolve(SRC, "styles/marca.css"), "utf8");
  const regra = /\.ps-sb__marca\s*\{([^}]*)\}/.exec(css);
  assert.ok(regra, "a regra .ps-sb__marca existe");
  assert.match(regra[1], /background:\s*transparent;\s*border:\s*0;/);
  assert.doesNotMatch(regra[1], /--ps-sb-marca-/);
  for (const file of ["styles/marca.css", "styles/tokens/tokens.css"]) {
    assert.doesNotMatch(readFileSync(resolve(SRC, file), "utf8"), /--ps-sb-marca-(fundo|borda)/, `${file} sem os tokens da caixa`);
  }
  assert.match(css, /\.ps-sb__caminhonete\s*\{[^}]*width:\s*\d+px;\s*height:\s*auto;/, "a caminhonete sem esticar");
  // Recolhida (D-DONO-0201): a caminhonete fica na linha do botão da borda, no meio do espaço entre a beirada e o botão.
  const px = (regex: RegExp, nome: string): number => {
    const achado = regex.exec(css);
    assert.ok(achado, `${nome} declarado`);
    return Number(achado[1]);
  };
  const botaoTopo = px(/\.ps-sb__borda\s*\{[^}]*?top:\s*(\d+)px/, "topo do botão");
  const botaoLado = px(/\.ps-sb__borda\s*\{[^}]*?width:\s*(\d+)px/, "lado do botão");
  const botaoFora = px(/\.ps-sb__borda\s*\{[^}]*?right:\s*-(\d+)px/, "quanto o botão sai do cartão");
  const cartao = px(/\.ps-sb\[data-estado="recolhida"\]\s*\{[^}]*?width:\s*(\d+)px/, "largura recolhida");
  const topo = px(/\[data-estado="recolhida"\] \.ps-sb__topo\s*\{[^}]*?padding:\s*(\d+)px/, "respiro do topo");
  const area = /\[data-estado="recolhida"\] \.ps-sb__marca\s*\{[^}]*align-self:\s*flex-start;[^}]*?width:\s*(\d+)px;\s*height:\s*(\d+)px;\s*margin-top:\s*(\d+)px/.exec(css);
  assert.ok(area, "a área recolhida da caminhonete");
  const caminhonete = px(/\[data-estado="recolhida"\] \.ps-sb__caminhonete\s*\{[^}]*?width:\s*(\d+)px/, "caminhonete recolhida");
  const espaco = cartao + botaoFora - botaoLado;
  assert.equal(topo + Number(area[3]) + Number(area[2]) / 2, botaoTopo + botaoLado / 2, "na altura do botão");
  assert.ok(Math.abs(Number(area[1]) / 2 - espaco / 2) <= 2, "no meio do espaço livre");
  assert.ok(Number(area[1]) / 2 + caminhonete / 2 + 4 <= espaco, "sem encostar no botão");
  // A versão por tema é escolhida dentro do logo (T-L18): aqui, nenhuma regra por tema, máscara ou filtro.
  const daMarca = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((match) => /\.ps-sb__marca/.test(match[1]));
  assert.equal(daMarca.length, 2, "a área e a área recolhida");
  for (const [, seletor, corpo] of daMarca) {
    assert.doesNotMatch(seletor, /data-tema/, seletor.trim());
    assert.doesNotMatch(corpo, /mask|filter|opacity|blend/, seletor.trim());
  }
  const design = readFileSync(resolve(HERE, "../../DESIGN_SYSTEM.md"), "utf8");
  assert.doesNotMatch(design, /--ps-sb-marca-(fundo|borda)/, "DESIGN_SYSTEM.md sem os tokens da caixa");
  for (const file of ["brand/patiosul-logo.png", "brand/patiosul-logo-escuro.png"]) {
    assert.deepEqual(pngCornersAlpha(resolve(SRC, file)), [0, 0, 0, 0], `${file}: os 4 cantos são transparentes`);
  }
});
