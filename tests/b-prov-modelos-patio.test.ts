// B-PROV-MODELOS-PATIO — testes sem banco (U1–U5).
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, relative, sep, join, extname } from "node:path";
import test from "node:test";

import { CANONICAL_MODULE_KEYS } from "../src/modules/platform/platform-modules.service.js";
import { CHECKLIST_AUDIT_ACTIONS } from "../src/modules/checklists/checklist.audit.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import {
  YARD_MODULE_KEY,
  hasYardModule,
  buildYardTemplateRows,
} from "../src/modules/checklists/yard-checklist.provisioning.js";

// U1 — YARD_MODULE_KEY está no catálogo canônico; hasYardModule funciona.
test("U1 · YARD_MODULE_KEY no catálogo e hasYardModule", () => {
  assert.ok(CANONICAL_MODULE_KEYS.includes(YARD_MODULE_KEY));
  assert.equal(hasYardModule(["patios"]), true);
  assert.equal(hasYardModule([" patios "]), true);
  assert.equal(hasYardModule([]), false);
  assert.equal(hasYardModule(null), false);
  assert.equal(hasYardModule(["patio"]), false);
  assert.equal(hasYardModule(["dashboard"]), false);
});

// U2 — Fonte única: só o catálogo e o provisioning referenciam YARD_CHECKLIST_TEMPLATE_DEFINITIONS.
test("U2 · fonte única de YARD_CHECKLIST_TEMPLATE_DEFINITIONS", () => {
  const root = resolve(".");
  const exts = new Set([".ts"]);
  const allowed = new Set([
    "src/modules/checklists/yard-checklist.catalog.ts",
    "src/modules/checklists/yard-checklist.provisioning.ts",
    // B-GRV-VEICULO-CUSTODIA-VIRADA: a versão 1 do legado saiu do provisioning para um módulo sem auditoria/eventos,
    // para o caminho de carga do importador não alcançar fila nem job (B-LEG-M14-05 C2/C4). Mesma fonte única.
    "src/modules/checklists/yard-checklist.legacy-baseline.ts",
    // O importador legado m02.ts lê o catálogo YARD_CHECKLIST_TEMPLATE_DEFINITIONS
    // para construir as vistorias de pátio na virada do sistema antigo: consumo da
    // mesma fonte única, sem acesso direto a banco via Prisma.
    "src/modules/legacy-import/importers/m02.ts",
    // A sugestão da recepção só lê as perguntas do catálogo para reaproveitar respostas da vistoria de campo.
    "src/modules/impound/impound.entry-suggestion.ts",
  ]);
  const found: string[] = [];

  function scan(d: string) {
    let entries: ReturnType<typeof readdirSync>;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(d, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory() && !entry.name.startsWith("node_modules") && !entry.name.startsWith(".")) {
        scan(full);
      } else if (entry.isFile() && exts.has(extname(entry.name))) {
        try {
          const content = readFileSync(full, "utf8");
          if (content.includes("YARD_CHECKLIST_TEMPLATE_DEFINITIONS")) {
            found.push(relative(root, full).replaceAll(sep, "/"));
          }
        } catch { /* skip unreadable */ }
      }
    }
  }

  const dirs = ["src", "scripts"];
  try { scan(join(root, "prisma")); } catch { /* dir may not exist */ }
  for (const dir of dirs) {
    scan(join(root, dir));
  }

  assert.deepEqual(found.sort(), [...allowed].sort());
});

// U3 — seed não contém mais as operações diretas de modelo.
test("U3 · seed usa provisionYardChecklistTemplates e não opera direto", () => {
  const seed = readFileSync(resolve("prisma/seed.ts"), "utf8");
  assert.ok(seed.includes("provisionYardChecklistTemplates("));
  assert.ok(!seed.includes("checklistTemplate.create("));
  assert.ok(!seed.includes("checklistTemplate.update("));
  assert.ok(!seed.includes("checklistTemplateComponent.upsert("));
  assert.ok(!seed.includes("checklistApplicabilityRule.create("));
});

// U4 — buildYardTemplateRows monta as 4 definições corretamente.
test("U4 · buildYardTemplateRows para os 4 tipos", () => {
  const expectedCounts: Record<string, number> = { CAR: 205, MOTORCYCLE: 32, TRUCK: 55, TRAILER: 19 };
  for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
    const rows = buildYardTemplateRows(definition);
    assert.equal(rows.template.name, definition.name);
    assert.deepEqual(rows.template.schema, { kind: "yard_inspection", vehicleInspectionType: definition.vehicleInspectionType });
    const expected = expectedCounts[definition.vehicleInspectionType];
    assert.equal(rows.components.length, expected, `${definition.vehicleInspectionType}: esperado ${expected}, veio ${rows.components.length}`);

    for (let i = 0; i < rows.components.length; i++) {
      assert.equal(rows.components[i]!.order_index, i, `componente ${i} de ${definition.vehicleInspectionType}: order_index errado`);
      assert.equal(rows.components[i]!.config.sourceTable, definition.components[i]!.sourceTable);
      assert.equal(rows.components[i]!.config.sourceColumn, definition.components[i]!.sourceColumn);
    }

    const keys = rows.components.map((c) => c.component_key);
    assert.equal(new Set(keys).size, keys.length, `${definition.vehicleInspectionType}: chaves repetidas`);
  }
});

// U5 — CHECKLIST_AUDIT_ACTIONS.yardDefaultsProvisioned e docs/audit.md
test("U5 · ação de auditoria e documentação", () => {
  assert.equal(CHECKLIST_AUDIT_ACTIONS.yardDefaultsProvisioned, "checklist_template.yard_defaults_provisioned");
  const auditMd = readFileSync(resolve("docs/audit.md"), "utf8");
  assert.ok(auditMd.includes("checklist_template.yard_defaults_provisioned"));
});
