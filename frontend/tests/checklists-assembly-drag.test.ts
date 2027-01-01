import assert from "node:assert/strict";
import test from "node:test";
import { addEditorComponent, buildUpdateInputFromEditorDraft, componentsInSection, moveEditorComponentTo, type ChecklistEditorDraft } from "../src/modules/checklists/checklist-editor.model";

const item = { type: "observation" as const, label: "Observações", description: "Texto", defaultConfig: {} };
const draft = (): ChecklistEditorDraft => ({
  name: "Vistoria", description: "", type: "towing_collection", sections: ["Dados", "Fotos", "Vazia"],
  components: ["a", "b", "c", "d"].map((id, i) => ({ id, componentKey: id, type: "observation", label: id, required: false, config: { sectionIndex: i < 3 ? 0 : 1 }, validationRules: {}, visibilityRules: {} })),
});

for (const [name, section, beforeId, expected] of [
  ["início", 0, "a", ["novo", "a", "b", "c"]],
  ["meio", 0, "b", ["a", "novo", "b", "c"]],
  ["fim", 0, null, ["a", "b", "c", "novo"]],
  ["outra seção", 1, "d", ["novo", "d"]],
  ["seção vazia", 2, null, ["novo"]],
] as const) {
  test(`T-posição: inserir no ${name} pelo mesmo criador do clique`, () => {
    const base = draft();
    const result = addEditorComponent(base, item, section, beforeId);
    assert.deepEqual(componentsInSection(result.draft, section).map(c => c.id === result.componentId ? "novo" : c.id), expected);
    assert.equal(base.components.length, 4);
    assert.equal(result.draft.components.length, 5);
    const saved = buildUpdateInputFromEditorDraft(result.draft, {}, "2027-01-01T00:00:00.000Z");
    assert.deepEqual(saved.components?.filter(c => c.config?.sectionIndex === section).map(c => c.componentKey === result.draft.components.find(c => c.id === result.componentId)?.componentKey ? "novo" : c.componentKey), expected);
  });
}

test("T-vazio: formulário sem campos recebe o primeiro campo", () => {
  const result = addEditorComponent({ ...draft(), components: [] }, item, 0, null);
  assert.deepEqual(componentsInSection(result.draft, 0).map(c => c.id), [result.componentId]);
});

test("T-clique: chamada sem posição continua acrescentando à seção", () => {
  const result = addEditorComponent(draft(), item, 0);
  assert.equal(componentsInSection(result.draft, 0).at(-1)?.id, result.componentId);
});

test("T-reordenar: continua movendo antes, ao fim e entre seções sem duplicar", () => {
  const base = draft();
  const moved = moveEditorComponentTo(base, "c", 0, "a");
  assert.deepEqual(componentsInSection(moved, 0).map(c => c.id), ["c", "a", "b"]);
  const other = moveEditorComponentTo(moved, "c", 2, null);
  assert.deepEqual(componentsInSection(other, 2).map(c => c.id), ["c"]);
  assert.equal(other.components.length, 4);
  assert.equal(moveEditorComponentTo(other, "c", 2, null), other);
});
