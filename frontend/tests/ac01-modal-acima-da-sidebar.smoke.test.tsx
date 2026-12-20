import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// AC-01 do #995 (B-LEG-M08-10b) — o modal grande abria POR TRÁS da sidebar e cortava o título (1366×768 e 1440×900).
// Causa: o `.ui-overlay` é `position: fixed` com z 10, mas nasce dentro de `.ps-conteudo`, que é um contexto de
// empilhamento próprio (position + z 1). A sidebar `.ps-sb` é irmã do cartão, com z 2. O z 10 do overlay só vale
// DENTRO do cartão; na comparação com a sidebar conta o z do cartão (1 < 2), e a sidebar fica por cima do diálogo.
// O conserto: enquanto houver diálogo modal no cartão, o cartão sobe acima da sidebar (`:has([aria-modal="true"])`).
// Este teste refaz a comparação que o navegador faz, lendo as folhas reais, e falha quando a sidebar ganha do diálogo.

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const MARCA = strip(readFileSync(resolve(FRONTEND, "src/styles/marca.css"), "utf8"));
const APP = strip(readFileSync(resolve(FRONTEND, "src/styles/app.css"), "utf8"));
const SHELL = readFileSync(resolve(FRONTEND, "src/layouts/AppShell.tsx"), "utf8");

function rule(css: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1].replace(/\s+/g, " ").trim() ?? null;
}

function prop(body: string | null, name: string): string | null {
  return body ? (new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(body)?.[1].trim() ?? null) : null;
}

function zOf(body: string | null): number | null {
  const value = prop(body, "z-index");
  return value === null || value === "auto" ? null : Number(value);
}

test("AC-01 a sidebar e o cartão do conteúdo são irmãos no shell, a sidebar antes", () => {
  const sidebar = SHELL.indexOf("<Sidebar");
  const content = SHELL.indexOf('className="ps-conteudo"');
  assert.ok(sidebar > 0 && content > 0, "o shell monta a sidebar e o cartão");
  assert.ok(sidebar < content, "a sidebar vem antes do cartão no shell");
});

test("AC-01 sem modal, o cartão fica abaixo da sidebar (a borda da sidebar não some)", () => {
  const sidebarZ = zOf(rule(MARCA, ".ps-sb"));
  const contentZ = zOf(rule(MARCA, ".ps-conteudo"));
  assert.equal(sidebarZ, 2);
  assert.equal(contentZ, 1, "o cartão é um contexto de empilhamento (position + z) abaixo da sidebar");
});

test("AC-01 o Modal da biblioteca e o ExternalLookupLimitModal levam aria-modal=true dentro de um .ui-overlay fixo", async () => {
  const { Modal } = await import("../src/components/ui");
  const { ExternalLookupLimitModal } = await import("../src/modules/settings/components/ExternalLookupLimitModal");
  const lib = renderToStaticMarkup(<Modal title="Qualquer" open onClose={() => undefined} size="lg"><p>x</p></Modal>);
  const item = { userId: "u-1", name: "Ana", dailyLimit: 30, usedToday: 0, unsettledToday: 0, remainingToday: 30, updatedAt: "2026-12-20T00:00:00.000Z" };
  const real = renderToStaticMarkup(
    <ExternalLookupLimitModal item={item as never} open onClose={() => undefined} onSaved={() => undefined} save={async () => undefined} />,
  );
  for (const html of [lib, real]) {
    assert.match(html, /class="ui-overlay[^"]*"/);
    assert.match(html, /aria-modal="true"/, "o seletor :has([aria-modal=\"true\"]) alcança o diálogo");
  }
  assert.match(real, /ui-modal ui-modal--lg/);
  const overlay = rule(APP, ".ui-overlay");
  assert.equal(prop(overlay, "position"), "fixed");
  assert.equal(prop(overlay, "inset"), "0", "o overlay cobre a viewport inteira");
});

test("AC-01 com modal aberto, o diálogo pinta ACIMA da sidebar (comparação de contextos de empilhamento)", () => {
  const sidebarZ = zOf(rule(MARCA, ".ps-sb"));
  assert.ok(sidebarZ !== null);
  // O z que vale na comparação com a sidebar é o do ancestral que cria contexto e é irmão dela: o cartão.
  // A regra :has(...) vence a de base pela especificidade; sem ela, vale o z de base.
  const withModal = zOf(rule(MARCA, '.ps-conteudo:has([aria-modal="true"])')) ?? zOf(rule(MARCA, ".ps-conteudo"));
  assert.ok(withModal !== null, "o cartão tem z declarado");
  assert.ok(
    withModal > sidebarZ,
    `com modal aberto o cartão (z ${withModal}) precisa ficar acima da sidebar (z ${sidebarZ}); senão a sidebar intercepta o diálogo`,
  );
});
