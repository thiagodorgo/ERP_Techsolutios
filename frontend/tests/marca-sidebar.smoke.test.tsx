import assert from "node:assert/strict";
import test from "node:test";

import { Bell, CheckCircle, LayoutDashboard, MapPin } from "lucide-react";
import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// B-MARCA-LOGIN-SIDEBAR (fatia S1) — o componente `Sidebar` da biblioteca (frontend/src/components/shell/), no modelo
// aprovado (docs/claude-code-handoff/screen-refs/sidebar-patiosul.reference.html). O componente SÓ DESENHA: recebe os
// grupos, os contadores, quem entrou e as ações prontos (seção 4.4 do plano).
//   T-S1 aberta e recolhida: o botão "Recolher menu" vira "Expandir menu", com `aria-expanded` certo; a largura muda pelo
//        atributo `data-estado` (236 px e 74 px vêm da folha, não de estilo de linha);
//   T-S4 o contador: 0 não aparece; 5 mostra "5"; 120 mostra "99+"; o número exato vai no nome acessível do item; e o
//        contador aparece também na recolhida (o defeito de hoje era sumir);
//   T-S7 um único `nav`, com nome; todo item é link; na recolhida, todo item tem nome acessível (texto, não só `title`).

const { Sidebar, formatSidebarCount } = await import("../src/components/shell");

const GROUPS = [
  { label: "VISÃO GERAL", items: [{ label: "Dashboard", path: "/dashboard", icon: LayoutDashboard }] },
  {
    label: "OPERAÇÃO",
    items: [
      { label: "Mapa Operacional", path: "/operations/map", icon: MapPin },
      { label: "Aprovações", path: "/approvals", icon: CheckCircle },
    ],
  },
  { label: "ADMINISTRAÇÃO", items: [{ label: "Notificações", path: "/notifications", icon: Bell }] },
];

type Counts = Record<string, { value: number; unit: string; unitOne?: string }>;

function render({ collapsed = false, counts = {} as Counts, activePath = "/dashboard" as string | null } = {}): string {
  return renderToString(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <Sidebar
        navLabel="Menu principal"
        groups={GROUPS}
        activePath={activePath}
        counts={counts}
        userName="Usuário Exemplo"
        roleLabel="Administrador"
        collapsed={collapsed}
        onToggleCollapsed={() => undefined}
        onSignOut={() => undefined}
        onOpenSearch={() => undefined}
        bell={{ href: "/notifications", unread: counts["/notifications"]?.value ?? 0 }}
      />
    </MemoryRouter>,
  );
}

const linksIn = (html: string) => [...html.matchAll(/<a\b[^>]*>.*?<\/a>/gs)].map((match) => match[0]);
const navOf = (html: string) => /<nav\b[^>]*>.*?<\/nav>/s.exec(html)?.[0] ?? "";
const visibleText = (fragment: string) => fragment.replace(/<[^>]+>/g, "").trim();
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
const openTag = (fragment: string) => /^<[^>]+>/.exec(fragment)?.[0] ?? "";

test("T-S1 aberta e recolhida: 'Recolher menu' vira 'Expandir menu', com aria-expanded, e a largura muda pelo atributo", () => {
  const aberta = render();
  const recolhida = render({ collapsed: true });
  // D-DONO-0101-SIDEBAR-NOME-DO-PATIO: só a caminhonete; sem `placeName`, nenhum nome ao lado.
  for (const html of [aberta, recolhida]) {
    assert.match(html, /<img class="ps-sb__caminhonete" src="[^"]*patiosul-caminhonete\.png"[^>]*alt=""/, "o cabeçalho mostra a caminhonete");
    assert.doesNotMatch(html, /patiosul-logo|ps-sb__nome/, "sem o logo completo e sem nome");
  }
  const toggles = (html: string) => [...html.matchAll(/<button\b[^>]*aria-controls="[^"]+"[^>]*>/g)].map((match) => match[0]);
  assert.equal(toggles(aberta).length, 1, "um único botão de recolher");
  assert.equal(attr(toggles(aberta)[0], "aria-label"), "Recolher menu");
  assert.equal(attr(toggles(aberta)[0], "aria-expanded"), "true");
  assert.equal(toggles(recolhida).length, 1);
  assert.equal(attr(toggles(recolhida)[0], "aria-label"), "Expandir menu");
  assert.equal(attr(toggles(recolhida)[0], "aria-expanded"), "false");
  // O botão controla a própria sidebar.
  const aside = /<aside\b[^>]*>/.exec(aberta)?.[0] ?? "";
  assert.equal(attr(toggles(aberta)[0], "aria-controls"), attr(aside, "id"));
  // A largura muda por atributo: data-estado, e nenhum width em estilo de linha.
  assert.equal(attr(aside, "data-estado"), "aberta");
  assert.equal(attr(/<aside\b[^>]*>/.exec(recolhida)?.[0] ?? "", "data-estado"), "recolhida");
  assert.doesNotMatch(aside, /style=/, "a sidebar não tem estilo de linha");
  // Não sobra nenhum outro botão com esses nomes.
  for (const html of [aberta, recolhida]) {
    assert.equal((html.match(/aria-label="(Recolher|Expandir) menu"/g) ?? []).length, 1);
  }
});

test("T-S4 contador: 0 não aparece, 5 mostra '5', 120 mostra '99+', o número exato no nome acessível, e aparece também recolhida", () => {
  assert.equal(formatSidebarCount(0), null);
  assert.equal(formatSidebarCount(-3), null);
  assert.equal(formatSidebarCount(5), "5");
  assert.equal(formatSidebarCount(99), "99");
  assert.equal(formatSidebarCount(120), "99+");
  for (const collapsed of [false, true]) {
    const html = render({ collapsed, counts: { "/approvals": { value: 120, unit: "pendentes" }, "/notifications": { value: 5, unit: "não lidas" }, "/operations/map": { value: 0, unit: "x" } } });
    const nav = navOf(html);
    const link = (path: string) => linksIn(nav).find((item) => attr(openTag(item), "href") === path) ?? "";
    const approvals = link("/approvals");
    assert.match(approvals, /<span class="ps-sb__cont" aria-hidden="true">99\+<\/span>/, `${collapsed ? "recolhida" : "aberta"}: 120 mostra 99+`);
    assert.equal(attr(openTag(approvals), "aria-label"), "Aprovações, 120 pendentes", "o número exato no nome acessível");
    const notifications = link("/notifications");
    assert.match(notifications, /<span class="ps-sb__cont" aria-hidden="true">5<\/span>/);
    assert.equal(attr(openTag(notifications), "aria-label"), "Notificações, 5 não lidas");
    const map = link("/operations/map");
    assert.doesNotMatch(map, /ps-sb__cont/, "zero não aparece");
    assert.equal(attr(openTag(map), "aria-label"), null, "sem contador, o nome é o rótulo");
    // A bolha do sino segue a mesma regra.
    assert.match(html, /<span class="ps-sb__bolha" aria-hidden="true">5<\/span>/);
  }
  // 1 vai no singular, no item e no sino ("1 pendente", "1 não lida").
  const one = render({ counts: { "/approvals": { value: 1, unit: "pendentes", unitOne: "pendente" }, "/notifications": { value: 1, unit: "não lidas", unitOne: "não lida" } } });
  assert.match(one, /aria-label="Aprovações, 1 pendente"/);
  assert.match(one, /aria-label="Notificações, 1 não lida"/);
  assert.match(one, /aria-label="Abrir notificações, 1 não lida"/);
  const zero = render({ counts: {} });
  assert.doesNotMatch(zero, /ps-sb__cont|ps-sb__bolha/, "sem contagem, nenhum contador nem bolha");
});

test("T-S7 um único nav, com nome; todo item é link; recolhida, todo item tem nome acessível em texto", () => {
  for (const collapsed of [false, true]) {
    const html = render({ collapsed });
    assert.equal((html.match(/<nav\b/g) ?? []).length, 1, "um único nav");
    const nav = navOf(html);
    assert.equal(attr(openTag(nav), "aria-label"), "Menu principal");
    const items = linksIn(nav);
    assert.equal(items.length, 4, "os 4 itens dos grupos são links");
    assert.equal((nav.match(/<button\b/g) ?? []).length, 0, "nenhum botão dentro do nav");
    for (const item of items) {
      const name = attr(openTag(item), "aria-label") ?? visibleText(item);
      assert.ok(name.length > 0, `item sem nome: ${item.slice(0, 80)}`);
      assert.match(item, /<span class="ps-sb__texto">[^<]+<\/span>/, "o nome do item é texto, também recolhida");
      if (collapsed) assert.ok(attr(openTag(item), "title"), "recolhida, o item traz também o title");
    }
    // Os grupos têm nome acessível.
    const groups = [...nav.matchAll(/<div class="ps-sb__grupo" role="group" aria-labelledby="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(groups.length, 3);
    for (const id of groups) assert.match(nav, new RegExp(`id="${id}"[^>]*>[^<]+<`), `o rótulo ${id} existe`);
  }
});
