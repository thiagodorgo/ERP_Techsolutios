import assert from "node:assert/strict";
import test from "node:test";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import { suggestEntryInspection } from "../src/modules/impound/impound.entry-suggestion.js";

test("T-REC-06: quatro catálogos, respostas mistas e ausência não afirma", () => {
  for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
    const components = definition.components.map((item) => ({ componentKey: item.key, label: "rótulo alterado", type: item.type, value: null as unknown }));
    const result = suggestEntryInspection(components);
    assert.deepEqual(result, { pneus: null, equipamentosAusentes: null, lataria: null, hodometro: null, observacoes: null });
    const set = (column: string, value: unknown) => {
      const item = definition.components.find((component) => component.sourceColumn === column);
      assert.ok(item, `${definition.vehicleInspectionType}: ${column}`);
      components.find((component) => component.componentKey === item.key)!.value = value;
    };
    const tire = definition.components.find((item) => /^vi_pneu/.test(item.sourceColumn))!;
    const external = definition.components.find((item) => /^vi_(farol|lateral)/.test(item.sourceColumn))!;
    set(tire.sourceColumn, "A");
    set(external.sourceColumn, "A");
    if (definition.vehicleInspectionType !== "MOTORCYCLE") set("vi_estepe", "N");
    set("vi_obs", "observação real");
    if (definition.vehicleInspectionType !== "TRAILER") set("vi_km", 0);
    const mixed = suggestEntryInspection(components);
    assert.match(mixed.pneus!, /Avariado/);
    if (definition.vehicleInspectionType === "MOTORCYCLE") assert.equal(mixed.equipamentosAusentes, null);
    else assert.match(mixed.equipamentosAusentes!, /Estepe/);
    assert.match(mixed.lataria!, /Avariado/);
    assert.equal(mixed.observacoes, "observação real");
    assert.equal(mixed.hodometro, definition.vehicleInspectionType === "TRAILER" ? null : "0");
    set(tire.sourceColumn, "N");
    set(external.sourceColumn, "N");
    if (definition.vehicleInspectionType !== "MOTORCYCLE") set("vi_estepe", "S");
    set("vi_obs", "  ");
    const negative = suggestEntryInspection(components);
    assert.match(negative.pneus!, /Não/);
    assert.equal(negative.equipamentosAusentes, null);
    assert.equal(negative.lataria, null);
    assert.equal(negative.observacoes, null);
    set(tire.sourceColumn, "S");
    assert.equal(suggestEntryInspection(components).pneus, null);
  }
});

test("chave completa e componentes sem equivalência são ignorados", () => {
  assert.deepEqual(suggestEntryInspection([
    { componentKey: "inventada.vi_pneu_d", label: "Pneu", type: "single_choice", value: "A" },
    { componentKey: "vistoriacarro.vev_pintura", label: "Pintura", type: "single_choice", value: "A" },
    { componentKey: "vistoriacarro.vi_radio", label: "Rádio", type: "single_choice", value: "A" },
    { componentKey: "vistoriacarro.vi_assinatura", label: "Assinatura", type: "signature", value: "A" },
  ]), { pneus: null, equipamentosAusentes: null, lataria: null, hodometro: null, observacoes: null });
});

// Cobertura complementar das respostas disponíveis em cada catálogo.

test("equipamentos ausentes e respostas avariadas", () => {
  const definition = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.find((item) => item.vehicleInspectionType === "TRUCK")!;
  const columns = ["vi_estepe", "vi_triangulo", "vi_macaco", "vi_chave_rodas", "vi_extintor", "vi_farol_d", "vi_pneus_t_d"];
  const answers = columns.map((column) => {
    const item = definition.components.find((entry) => entry.sourceColumn === column)!;
    return { componentKey: item.key, label: "ignorado", type: item.type, value: "N" };
  });
  const absent = suggestEntryInspection(answers);
  for (const label of ["Estepe", "Triangulo", "Macaco", "Chave rodas", "Extintor"]) assert.ok(absent.equipamentosAusentes?.includes(label));
  assert.equal(absent.lataria, null);
  assert.match(absent.pneus!, /Não/);
  for (const answer of answers) answer.value = "A";
  const damaged = suggestEntryInspection(answers);
  assert.equal(damaged.equipamentosAusentes, null);
  assert.match(damaged.lataria!, /Farol d/);
  assert.match(damaged.pneus!, /Avariado/);
});
