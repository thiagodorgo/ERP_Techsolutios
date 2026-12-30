import assert from "node:assert/strict";
import test, { after } from "node:test";

import { all, assertSemErroNoConsole, calls, montar, servidor, settle } from "./helpers/pagina-viva";
import { text } from "./helpers/mini-dom";

const { AuditTenantPage } = await import("../src/modules/audit/pages/AuditTenantPage");
after(assertSemErroNoConsole);

test("auditoria: Filtrar abre os filtros do servidor e o usuário informado vai na consulta", async () => {
  servidor((call) => call.path.startsWith("/audit") ? { body: { items: [], data: [], pagination: { limit: 25, offset: 0, total: 0 } } } : null);
  const view = await montar({ page: AuditTenantPage, route: "/controle/logs", permissions: ["audit.read"] });
  const panel = () => all(view.main(), (el) => el.getAttribute("id") === "audit-filtros")[0];
  try {
    assert.equal(panel(), undefined, "os filtros nascem recolhidos");
    await view.press(view.button("Filtrar"));
    const labels = all(panel()!, (el) => el.localName === "label").map((el) => text(el).trim());
    assert.ok(labels.includes("Tipo de evento") && labels.includes("Usuário"), labels.join(" · "));
    assert.doesNotMatch(text(panel()!), /auth\.login\.success|tenant/i);

    await view.change(all(panel()!, (el) => el.getAttribute("id") === "audit-filtro-usuario")[0], { value: "pessoa-1" });
    await new Promise((resolve) => setTimeout(resolve, 600));
    await settle();
    assert.ok(calls.some((call) => call.path.startsWith("/audit") && call.query.get("actorId") === "pessoa-1"), calls.map((call) => call.url).join(" "));
  } finally {
    await view.unmount();
  }
});
