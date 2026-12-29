import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

// F21 (T-70) — a regra "qual vistoria vale para qual etapa, tipo de veículo e pátio" ganha tela na aba Aplicabilidade
// do editor de modelos, e o publicar leva as regras no contrato `checklist_applicability@2026-12-26.b-cadsem-f21`.

import {
  APPLICABILITY_MISSING_MESSAGE,
  ApplicabilitySection,
  addPendingRule,
  applicabilityErrorMessage,
  lacksApplicability,
  ruleFormError,
  ruleInput,
} from "../src/modules/checklists/components/ApplicabilitySection";
import type { ApplicabilitySectionProps } from "../src/modules/checklists/components/ApplicabilitySection";
import {
  createApplicabilityRuleFromApi,
  listApplicabilityRulesFromApi,
  publishTenantChecklistFromApi,
  updateApplicabilityRuleFromApi,
} from "../src/modules/checklists/checklist.adapter";
import { ApiError } from "../src/services/api/client";

// O cliente de API lê a sessão e agenda o tempo-limite pelo `window`.
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    dispatchEvent: () => true,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  },
});

const YARD = "22222222-2222-4222-8222-222222222222";
const rule = {
  id: "rule-1",
  templateId: "chk-1",
  role: "custody_yard",
  vehicleInspectionType: "MOTORCYCLE",
  yardId: YARD,
  serviceType: null,
  serviceCatalogId: null,
  customerId: null,
  isActive: true,
} as const;

function render(overrides: Partial<ApplicabilitySectionProps> = {}): string {
  return renderToString(
    <ApplicabilitySection
      status="ready"
      rules={[rule]}
      pending={[]}
      yards={[{ id: YARD, name: "Pátio Central" }]}
      yardsFailed={false}
      templateStatus="published"
      canCreate
      canUpdate
      canPublish
      onAdd={async () => undefined}
      onChange={async () => undefined}
      onRemovePending={() => undefined}
      onReload={() => undefined}
      {...overrides}
    />,
  );
}

test("F21: a seção mostra a regra em português, com etapa, tipo de veículo e pátio", () => {
  const html = render();
  assert.match(html, /data-secao="aplicabilidade-vistoria-tipo"/);
  for (const text of ["Onde este checklist vale", "Entrada no pátio", "Moto", "Pátio Central", "Editar", "Desativar", "Adicionar regra"]) {
    assert.ok(html.includes(text), `${text} está na seção`);
  }
  assert.doesNotMatch(html, />\s*(custody_yard|MOTORCYCLE|tenant)\s*</);
});

test("F21: quem não pode editar só lê; rascunho guarda a regra até publicar", () => {
  const reader = render({ canCreate: false, canUpdate: false, canPublish: false });
  assert.ok(reader.includes("Entrada no pátio"));
  assert.doesNotMatch(reader, /<button|<select/);

  const draft = render({ templateStatus: "draft", rules: [], pending: [{ role: "collection" }] });
  for (const text of ["Grava ao publicar", "Coleta do guincho", "Qualquer tipo", "Todos os pátios", "Remover", "Adicionar regra"]) {
    assert.ok(draft.includes(text), `${text} no rascunho`);
  }
  // No rascunho quem não publica não tem como gravar a regra: nada de formulário.
  assert.doesNotMatch(render({ templateStatus: "draft", rules: [], canPublish: false }), /Adicionar regra/);
});

test("F21: estados de carregando, vazio, erro e sem permissão", () => {
  assert.match(render({ status: "loading" }), /Carregando as regras/);
  assert.match(render({ rules: [] }), /Nenhuma regra ainda/);
  assert.match(render({ status: "error" }), /Não foi possível carregar as regras[\s\S]*Tentar de novo/);
  assert.match(render({ status: "forbidden" }), /não pode ver as regras/);
});

test("F21: a regra de pátio exige o tipo de veículo; repetida não entra duas vezes; sem regra ativa há motivo", () => {
  assert.match(ruleFormError({ role: "", vehicle: "", yardId: "" }) ?? "", /etapa/);
  assert.match(ruleFormError({ role: "custody_exit", vehicle: "", yardId: "" }) ?? "", /tipo de veículo/);
  assert.equal(ruleFormError({ role: "collection", vehicle: "", yardId: "" }), null);
  assert.deepEqual(ruleInput({ role: "custody_yard", vehicle: "CAR", yardId: "" }), { role: "custody_yard", vehicleInspectionType: "CAR" });

  const one = addPendingRule([], [], { role: "collection" });
  assert.equal(addPendingRule(one, [], { role: "collection" }), one);
  assert.deepEqual(addPendingRule([], [rule], { role: "custody_yard", vehicleInspectionType: "MOTORCYCLE", yardId: YARD }), []);

  assert.equal(lacksApplicability({ status: "ready", rules: [{ ...rule, isActive: false }], pending: [] }), true);
  assert.equal(lacksApplicability({ status: "ready", rules: [rule], pending: [] }), false);
  assert.equal(lacksApplicability({ status: "ready", rules: [], pending: [{ role: "collection" }] }), false);
  assert.equal(lacksApplicability({ status: "loading", rules: [], pending: [] }), false);
  assert.match(APPLICABILITY_MISSING_MESSAGE, /aba Onde vale/);
});

test("F21: as recusas do servidor viram português simples", () => {
  const refusal = (reason: string) => applicabilityErrorMessage(new ApiError(422, "x", "CODE", reason));
  assert.match(refusal("applicability_incomplete") ?? "", /ao menos uma regra ativa/);
  assert.match(refusal("applicability_bucket_conflict") ?? "", /Outro checklist/);
  assert.match(refusal("applicability_organization_scope_required") ?? "", /pátio seu/);
  assert.equal(refusal("template_changed_since_read"), null);
  assert.equal(applicabilityErrorMessage(new Error("rede")), null);
});

test("F21: publicar leva a aplicabilidade e a seção lê e grava pela rota do servidor", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const context = { tenantId: "org-a", role: "tenant_admin", permissions: [] };
  try {
    await publishTenantChecklistFromApi(context, "chk-1", "2026-10-12T13:00:00.000Z", [{ role: "collection" }]);
    await publishTenantChecklistFromApi(context, "chk-1", "2026-10-12T13:00:00.000Z");
    await listApplicabilityRulesFromApi(context);
    await createApplicabilityRuleFromApi(context, "chk-1", { role: "custody_yard", vehicleInspectionType: "CAR", yardId: YARD });
    await updateApplicabilityRuleFromApi(context, "rule-1", { isActive: false });
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(
    calls.map((call) => [call.method, call.url.replace(/^.*\/api\/v1/, ""), call.body]),
    [
      ["POST", "/tenant/checklists/chk-1/publish", { expectedUpdatedAt: "2026-10-12T13:00:00.000Z", applicability: [{ role: "collection" }] }],
      ["POST", "/tenant/checklists/chk-1/publish", { expectedUpdatedAt: "2026-10-12T13:00:00.000Z" }],
      ["GET", "/tenant/checklists/applicability", undefined],
      ["POST", "/tenant/checklists/applicability", { role: "custody_yard", vehicleInspectionType: "CAR", yardId: YARD, templateId: "chk-1" }],
      ["PATCH", "/tenant/checklists/applicability/rule-1", { isActive: false }],
    ],
  );
});
