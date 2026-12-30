import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import React from "react";
import { renderToString } from "react-dom/server";
import { DashboardViewB } from "../src/modules/dashboard/views/DashboardViewB";
import { buildDashModel, GESTOR } from "./helpers/dashboard-aparencias.fixture";
import { GroupPanelOrganizationDetail } from "../src/modules/group-panel/components/GroupPanelOrganizationDetail";
import type { GroupPanelOrganization } from "../src/modules/group-panel/group-panel.types";
(globalThis as { React?: typeof React }).React = React;
const root = new URL("../../", import.meta.url);
const read = (p: string) => fs.readFileSync(new URL(p, root), "utf8");

test("B1: gráfico de concluídas fica fora do botão e do posicionamento dos cartões", () => {
  const html = renderToString(<DashboardViewB {...buildDashModel({}, GESTOR).model} />).replace(/<!-- -->/g, "");
  assert.match(html, /class="ondas-dashboard-concluidas"><button[^>]*>Concluídas: [^<]+<\/button><span class="apardash-spark">/);
});

test("C5: detalhe mostra totais em aberto além dos vencidos, preservando a indisponibilidade", () => {
  const organization = { id: "yard", name: "Pátio", finance: { status: "ok", summary: { receivable: { openAmount: 1234, overdueAmount: 12, overdueCount: 1 }, payable: { openAmount: 5678, overdueAmount: 34, overdueCount: 1 }, settledThisMonth: { competencia: "2026-06", inflow: 0, outflow: 0 }, cheques: { pendingReceivedAmount: 0, pendingReceivedCount: 0 }, cash: { totalBalance: 0, accountCount: 0 } }, receivedVariationPct: null, paidVariationPct: null }, operations: { status: "sem_permissao", summary: null }, staff: { status: "sem_permissao", summary: null } } as unknown as GroupPanelOrganization;
  const render = () => renderToString(<GroupPanelOrganizationDetail organization={organization} coverage={{ complete: true, included: 1, failed: [], reason: null, withoutAccess: [] }} busy={false} message={null} onShortcut={() => undefined} />);
  const html = render();
  assert.match(html, /A receber/); assert.match(html, /1\.234,00/);
  assert.match(html, /A pagar/); assert.match(html, /5\.678,00/);
  assert.match(html, /Vencidos a receber/); assert.match(html, /Vencidos a pagar/);
  organization.finance.status = "sem_permissao";
  assert.doesNotMatch(render(), /1\.234,00|5\.678,00/);
});

test("C1: estilo calculado das células convertidas vence o padrão ui-table", async () => {
  const { chromium } = createRequire(new URL("package.json", root))("playwright");
  const css = read("frontend/src/styles/ondas-web.css");
  const classes = new Set<string>();
  function visit(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(f);
      else if (f.endsWith(".tsx")) for (const cell of fs.readFileSync(f, "utf8").matchAll(/<(?:td|th)\b[^>]*className="([^"]+)"/g)) for (const c of cell[1].split(" ")) if (c.startsWith("ondas-")) classes.add(c);
    }
  }
  visit(new URL("frontend/src/modules/", root).pathname.replace(/^\/([A-Z]:)/, "$1"));
  const rules = [...classes].map(c => ({ c, declarations: css.match(new RegExp("\\." + c + "(?:,\\s*\\.ui-table \\." + c + ")?\\s*\\{([^}]+)"))?.[1] ?? "" }));
  assert.ok(rules.length > 0);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>${read("frontend/src/styles/app.css")}\n${css}</style><table class="ui-table"><thead></thead><tbody></tbody></table>`);
    const failures = await page.evaluate((rules: {c: string; declarations: string}[]) => {
      const failures: string[] = [];
      for (const {c, declarations} of rules) for (const tag of ["td", "th"]) {
        const row = document.createElement("tr");
        const actual = document.createElement(tag); const reference = document.createElement(tag);
        actual.className = c; reference.className = c; reference.style.cssText = declarations;
        row.append(actual, reference); document.querySelector(tag === "th" ? "thead" : "tbody")!.append(row);
        for (const property of reference.style) {
          const got = getComputedStyle(actual).getPropertyValue(property);
          const expected = getComputedStyle(reference).getPropertyValue(property);
          if (got !== expected) failures.push(`${c} ${tag} ${property}: ${got} != ${expected}`);
        }
      }
      return failures;
    }, rules);
    assert.deepEqual(failures, []);
  } finally { await browser.close(); }
});
