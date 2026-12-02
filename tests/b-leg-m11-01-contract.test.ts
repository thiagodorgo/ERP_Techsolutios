import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PERMISSION_CATALOG } from "../src/modules/core-saas/permissions/catalog.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CONTRACT_DIR = fileURLToPath(new URL("../docs/migracao-legado/m11/", import.meta.url));
const SOURCE_SHA = "b378ce2cf77b1d21688af45a61be9eb6d083a13f";

type InventoryRow = {
  item_id: string;
  tipo: string;
  origem: string;
  descricao: string;
  status_erp: string;
  em_uso: string;
  modulo: string;
};

type TraceRow = {
  item_id: string;
  bloco: string;
  como_resolve: string;
};

type Contract = {
  block: string;
  sourceSha: string;
  status: string;
  activation: {
    runtimePermissions: boolean;
    apiEndpoints: boolean;
    databaseChanges: boolean;
    uiRoutes: boolean;
  };
  invariants: Record<string, boolean | string[]>;
  principalCategories: Array<{ id: string; name: string; status: string }>;
  complements: Array<{ id: string; name: string; status: string }>;
  permissionKeys: Array<{ key: string; status: string; owner: string }>;
  screens: Array<{
    legacyId: string;
    destination: string;
    routeStatus: "existing" | "proposed" | "archive" | "dependency";
  }>;
  openQuestions: Array<{ id: string; status: string; decision?: string; blockedBlocks: string[] }>;
  currentApi: Array<{ file: string; fragment: string }>;
};

function readDelimited<T>(file: string): T[] {
  const [headerLine, ...lines] = fs.readFileSync(file, "utf8").trim().split(/\r?\n/);
  assert.ok(headerLine, `Cabeçalho ausente em ${file}`);
  const parseLine = (line: string): string[] => {
    const values: string[] = [];
    let value = "";
    let quoted = false;

    for (let index = 0; index < line.length; index += 1) {
      const character = line[index]!;
      if (character === '"') {
        if (quoted && line[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = !quoted;
        }
      } else if (character === ";" && !quoted) {
        values.push(value);
        value = "";
      } else {
        value += character;
      }
    }
    assert.equal(quoted, false, `Aspas não fechadas em ${file}: ${line}`);
    values.push(value);
    return values;
  };
  const headers = parseLine(headerLine);

  return lines.map((line, index) => {
    const values = parseLine(line);
    assert.equal(
      values.length,
      headers.length,
      `Linha ${index + 2} de ${file} não respeita o contrato delimitado por ponto e vírgula`,
    );
    return Object.fromEntries(headers.map((header, column) => [header, values[column]])) as T;
  });
}

function countBy<T>(items: T[], selector: (item: T) => string): Record<string, number> {
  return items.reduce<Record<string, number>>((counts, item) => {
    const key = selector(item);
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
}

const inventoryPath = `${CONTRACT_DIR}inventario.csv`;
const tracePath = `${CONTRACT_DIR}rastreabilidade.csv`;
const contractPath = `${CONTRACT_DIR}contrato.json`;

test("B-LEG-M11-01 congela os 196 itens e o destino de cada um", () => {
  const inventory = readDelimited<InventoryRow>(inventoryPath);
  const trace = readDelimited<TraceRow>(tracePath);

  assert.equal(inventory.length, 196);
  assert.equal(trace.length, 196);
  assert.deepEqual(countBy(inventory, (row) => row.tipo), {
    FLUXO: 31,
    TELA: 21,
    ES: 10,
    COL: 28,
    CAP: 86,
    CAT: 20,
  });
  assert.deepEqual(countBy(trace, (row) => row.bloco), {
    "B-LEG-M11-07": 13,
    "B-LEG-M11-03": 112,
    "B-LEG-M11-05": 20,
    "B-LEG-M11-04": 5,
    "B-LEG-M11-06": 7,
    "B-LEG-M11-02": 28,
    "B-LEG-M11-08": 11,
  });

  const inventoryIds = inventory.map((row) => row.item_id);
  const traceIds = trace.map((row) => row.item_id);
  assert.equal(new Set(inventoryIds).size, 196, "O inventário contém item_id repetido");
  assert.equal(new Set(traceIds).size, 196, "A rastreabilidade contém item_id repetido");
  assert.deepEqual([...traceIds].sort(), [...inventoryIds].sort());
  assert.ok(inventory.every((row) => row.modulo === "M11"));
  assert.ok(trace.every((row) => row.como_resolve.trim().length > 0));
});

test("categorias, complementos e 26 chaves ficam propostos sem ativação silenciosa", () => {
  const contract = JSON.parse(fs.readFileSync(contractPath, "utf8")) as Contract;

  assert.equal(contract.block, "B-LEG-M11-01");
  assert.equal(contract.sourceSha, SOURCE_SHA);
  assert.equal(contract.status, "frozen_non_operational");
  assert.deepEqual(contract.activation, {
    runtimePermissions: false,
    apiEndpoints: false,
    databaseChanges: false,
    uiRoutes: false,
  });

  assert.equal(contract.principalCategories.length, 10);
  assert.equal(contract.complements.length, 10);
  assert.equal(contract.permissionKeys.length, 26);
  assert.equal(new Set(contract.principalCategories.map((item) => item.id)).size, 10);
  assert.equal(new Set(contract.complements.map((item) => item.id)).size, 10);
  assert.equal(new Set(contract.permissionKeys.map((item) => item.key)).size, 26);
  assert.ok(contract.principalCategories.every((item) => item.status === "proposed"));
  assert.ok(contract.complements.every((item) => item.status === "proposed"));
  assert.deepEqual(
    contract.permissionKeys.filter((item) => item.status === "active").map((item) => item.key),
    ["impound:correct_entry_date", "late_entry:grant"],
  );
  assert.ok(
    contract.permissionKeys
      .filter((item) => item.status !== "active")
      .every((item) => item.status === "planned_not_active"),
  );

  const activeCatalog = new Set<string>(PERMISSION_CATALOG);
  const activatedByOtherBlocks = contract.permissionKeys
    .filter((item) => item.status !== "active")
    .map((item) => item.key)
    .filter((key) => activeCatalog.has(key));
  assert.deepEqual(
    activatedByOtherBlocks,
    ["legacy_archive:read", "legacy_archive:read_financial"],
    "B-LEG-M11-01 não ativou as chaves planejadas; as duas legacy_archive:* foram ativadas pelo B-LEG-M14-03 (decisão do dono)",
  );
});

test("as 21 telas cruzam destino e rota no objeto julgado", () => {
  const contract = JSON.parse(fs.readFileSync(contractPath, "utf8")) as Contract;
  const inventory = readDelimited<InventoryRow>(inventoryPath);
  const app = fs.readFileSync(`${ROOT}frontend/src/App.tsx`, "utf8");
  const legacyScreenIds = inventory.filter((row) => row.tipo === "TELA").map((row) => row.item_id);

  assert.equal(contract.screens.length, 21);
  assert.deepEqual(
    contract.screens.map((screen) => screen.legacyId).sort(),
    legacyScreenIds.sort(),
  );

  for (const screen of contract.screens) {
    assert.ok(screen.destination.length > 0, `Tela ${screen.legacyId} ficou sem destino`);
    if (screen.routeStatus === "existing") {
      assert.match(app, new RegExp(`path=["']${screen.destination.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`));
    }
  }

  const proposed = contract.screens.filter((screen) => screen.routeStatus === "proposed");
  assert.deepEqual(proposed.map((screen) => screen.destination), ["/controle/usuarios/perfis"]);
  assert.doesNotMatch(app, /path=["']\/controle\/usuarios\/perfis["']/);
});

test("late_entry fica decidida, as demais perguntas seguem abertas e as invariantes falham fechado", () => {
  const contract = JSON.parse(fs.readFileSync(contractPath, "utf8")) as Contract;

  assert.equal(contract.openQuestions.length, 13);
  const lateEntry = contract.openQuestions.find((question) => question.id === "late_entry");
  assert.deepEqual(lateEntry, {
    id: "late_entry",
    status: "decided",
    decision: "daily_grant_with_reason_distinct_approver_and_effective_guard",
    blockedBlocks: [],
  });
  const questionsStillOpen = contract.openQuestions.filter((question) => question.id !== "late_entry");
  assert.equal(questionsStillOpen.length, 12);
  assert.ok(questionsStillOpen.every((question) => question.status === "open"));
  assert.ok(questionsStillOpen.every((question) => question.blockedBlocks.length > 0));
  assert.deepEqual(contract.invariants, {
    backendAuthority: true,
    denyByDefault: true,
    tenantFromAuthenticatedContext: true,
    clientScopeCannotExpand: true,
    denyOverridesAllow: true,
    oldCredentialsActivate: false,
    unresolvedStates: ["IDENTIDADE_PENDENTE", "PERMISSAO_PENDENTE"],
  });
});

test("o contrato aponta somente APIs existentes e é referenciado pelas fontes canônicas", () => {
  const contract = JSON.parse(fs.readFileSync(contractPath, "utf8")) as Contract;
  for (const endpoint of contract.currentApi) {
    const source = fs.readFileSync(`${ROOT}${endpoint.file}`, "utf8");
    assert.match(source, new RegExp(endpoint.fragment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }

  const rbac = fs.readFileSync(`${ROOT}RBAC_MATRIX.md`, "utf8");
  const api = fs.readFileSync(`${ROOT}API_CONTRACTS.md`, "utf8");
  for (const source of [rbac, api]) {
    assert.match(source, /B-LEG-M11-01/);
    assert.match(source, /docs\/migracao-legado\/m11\/contrato\.md/);
    assert.match(source, /não operacional/i);
  }
});
