import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test, { after } from "node:test";

import { text } from "./helpers/mini-dom";
import { act, all, assertSemErroNoConsole, calls, h, montar, servidor, settle, type Reply } from "./helpers/pagina-viva";

const { AuditTenantPage } = await import("../src/modules/audit/pages/AuditTenantPage");
const { useTenantContext } = await import("../src/providers/TenantProvider");
const { auditActionMeta, computeAuditKpis } = await import("../src/modules/audit/audit-events.presenter");
const { adaptAuditEvents } = await import("../src/modules/audit/audit-events.adapter");
after(assertSemErroNoConsole);

const CAIO = "11111111-1111-4111-8111-111111111111";
const LIA = "22222222-2222-4222-8222-222222222222";
const PROCESS = "33333333-3333-4333-8333-333333333333";
const EVENTS = [
  { id: "e1", action: "impound.transitioned", actor_user_id: CAIO, actorName: "Caio Nunes", timestamp: "2027-01-02T14:00:00Z", processId: PROCESS },
  { id: "e2", action: "permission.denied", actor_user_id: LIA, actorName: "Lia Costa", timestamp: "2027-01-02T13:00:00Z" },
];

function auditoria(nextOffset?: number) {
  servidor((call) => call.path === "/audit-events"
    ? { body: { data: EVENTS.filter((event) => !call.query.get("actorId") || event.actor_user_id === call.query.get("actorId")), ...(nextOffset ? { nextOffset } : {}) } }
    : null);
  return montar({ page: AuditTenantPage, route: "/audit", permissions: ["audit.read"] });
}

// Nomes com o mesmo formato que não são ação da trilha: tipo de aviso do sino, ação de linha, coluna de banco e símbolo interno.
const NOT_AUDIT = new Set([
  "impound.repair_overdue", "impound.payment_review", "release.same_person_approval", "release.approval_undone",
  "release.removal_adjusted", "impound.details", "impound.inspection",
  "payout_charges.id", "payout_hold_releases.rule_snapshot",
]);

test("auditoria: toda ação de pátio, liberação, cobrança, caixa, financeiro, repasse e planilha emitida no servidor tem rótulo próprio", () => {
  const source = new URL("../../src/", import.meta.url);
  const emitted = new Set<string>(["permission.denied"]);
  for (const entry of readdirSync(source, { recursive: true, encoding: "utf8" })) {
    if (!entry.endsWith(".ts")) continue;
    const code = readFileSync(new URL(entry.replaceAll("\\", "/"), source), "utf8");
    for (const match of code.matchAll(/["'`]((?:impound|release|charging|cash_in|cash_out|financial_[a-z_]+|payout_[a-z_]+|yard_price_sheet(?:_item)?)\.[a-z_.]+)(?:["'`]|(\$\{))/g)) {
      if (match[2]) {
        assert.equal(match[1], "impound.yard_transfer.", `ação montada em partes sem rótulo conferido: ${match[1]}`);
        for (const phase of ["started", "received", "cancelled"]) emitted.add(`impound.yard_transfer.${phase}`);
      } else if (!NOT_AUDIT.has(match[1]!) && !match[1]!.endsWith(".ts")) emitted.add(match[1]!);
    }
  }
  assert.ok(emitted.size > 60, `a varredura achou só ${emitted.size} ações`);
  const missing = [...emitted].filter((action) => auditActionMeta(action).label === "Atividade registrada no sistema").sort();
  assert.deepEqual(missing, []);
  const labels = [...emitted].map((action) => auditActionMeta(action).label);
  assert.equal(new Set(labels).size, labels.length, "cada ação tem um nome só dela na lista de tipos");
  for (const label of labels) assert.doesNotMatch(label, /_|\bt0\b|FSM|servidor|tenant/i);
});

test("auditoria: o detalhe abre o processo só quando o servidor manda o processo", async () => {
  const view = await auditoria();
  try {
    const [own, denied] = all(view.main(), (el) => el.localName === "tr" && el.hasAttribute("data-row-key"));
    await view.press(denied);
    assert.equal(view.button("Abrir o processo"), undefined);
    await view.press(own);
    await view.press(view.button("Abrir o processo"));
    assert.equal(view.address(), `/patios/processos/${PROCESS}`);
  } finally {
    await view.unmount();
  }
});

test("auditoria: o filtro de usuário é uma lista de nomes e envia o código da pessoa", async () => {
  const view = await auditoria();
  try {
    await view.press(view.button("Filtrar"));
    const field = () => all(view.main(), (el) => el.getAttribute("id") === "audit-filtro-usuario")[0]!;
    assert.equal(field().localName, "select");
    const options = () => all(field(), (el) => el.localName === "option").map((el) => text(el));
    assert.deepEqual(options(), ["Todos os usuários", "Caio Nunes", "Lia Costa"]);
    const values = all(field(), (el) => el.localName === "option").map((el) => el.getAttribute("value") ?? "");
    assert.deepEqual(values, ["", CAIO, LIA], "cada nome envia o código da própria pessoa");
    assert.match(view.text(), /Usuário: pessoas dos eventos já carregados/);
    const inField = all(view.main(), (el) => el.getAttribute("class") === "pat-filter-field" && all(el, (child) => child.localName === "small").length > 0);
    assert.equal(inField.length, 0, "a nota fica fora dos campos, que seguem alinhados");
    await view.change(field(), { value: CAIO });
    assert.ok(calls.some((call) => call.query.get("actorId") === CAIO));
    assert.deepEqual(options(), ["Todos os usuários", "Caio Nunes", "Lia Costa"], "a lista não encolhe ao filtrar");
    assert.doesNotMatch(view.text(), new RegExp(CAIO));
  } finally {
    await view.unmount();
  }
});

test("auditoria: ao trocar de organização, os nomes da anterior não entram no filtro", async () => {
  let context!: ReturnType<typeof useTenantContext>;
  let switched = false;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const other = { ...EVENTS[0]!, id: "e9", actor_user_id: "44444444-4444-4444-8444-444444444444", actorName: "Nina Prado" };
  servidor((call): Reply => {
    if (call.path !== "/audit-events") return null;
    return switched ? waiting.then(() => ({ body: { data: [other] } })) : { body: { data: EVENTS } };
  });
  function Page() {
    context = useTenantContext();
    return h(AuditTenantPage);
  }
  const view = await montar({ page: Page, route: "/audit", permissions: ["audit.read"] });
  try {
    await view.press(view.button("Filtrar"));
    const options = () => all(all(view.main(), (el) => el.getAttribute("id") === "audit-filtro-usuario")[0]!, (el) => el.localName === "option").map((el) => text(el));
    assert.deepEqual(options(), ["Todos os usuários", "Caio Nunes", "Lia Costa"]);
    switched = true;
    await act(async () => context.setActiveContext({ ...context.activeContext!, tenantId: "org-outra", tenantName: "Outra organização" }));
    await settle();
    assert.deepEqual(options(), ["Todos os usuários"], "enquanto a resposta não chega");
    release();
    await settle();
    assert.deepEqual(options(), ["Todos os usuários", "Nina Prado"], "só as pessoas da organização atual");
  } finally {
    release();
    await view.unmount();
  }
});

test("auditoria: com mais eventos a carregar, o cartão diz que conta só os carregados", async () => {
  const partial = await auditoria(50);
  try {
    assert.equal(partial.kpiValue("Eventos carregados"), "2");
    assert.equal(partial.kpi("Eventos no período"), undefined);
    assert.match(partial.text(), /2 eventos carregados · há mais/);
  } finally {
    await partial.unmount();
  }
  const whole = await auditoria();
  try {
    assert.equal(whole.kpiValue("Eventos no período"), "2");
  } finally {
    await whole.unmount();
  }
});

test("auditoria: recusa de permissão entra nas tentativas recusadas, não nas entradas", () => {
  const kpis = computeAuditKpis(adaptAuditEvents(EVENTS));
  assert.equal(kpis.denied, 1);
  assert.equal(kpis.deniedLogins, 0);
});
