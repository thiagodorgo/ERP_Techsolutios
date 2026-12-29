import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildRbacContract,
  buildT13Contract,
  contractPaths,
  rbacCatalogDifferences,
} from "../scripts/census-contracts.mjs";
import {
  DEFAULT_ROLES,
  PLATFORM_ROLES,
  ROLE_PERMISSIONS,
  TENANT_ASSIGNABLE_ROLES,
} from "../src/modules/core-saas/permissions/catalog.js";
import {
  evaluateRlsCensus,
  forbiddenRuntimeGrants,
  missingDmlPrivileges,
  type RlsCatalogRow,
  type TenantModel,
} from "./helpers/census-db.js";

function createRbacSupersedesFixture(events: unknown[]) {
  const root = mkdtempSync(path.join(tmpdir(), "census-rbac-supersedes-"));
  const baseFile = path.join(root, "base.json");
  const changesDirectory = path.join(root, "changes");
  mkdirSync(changesDirectory);
  writeFileSync(
    baseFile,
    JSON.stringify({
      DEFAULT_ROLES: ["manager"],
      PLATFORM_ROLES: [],
      TENANT_ASSIGNABLE_ROLES: ["manager"],
      ROLE_PERMISSIONS_KEY_ORDER: ["manager"],
      ROLE_PERMISSIONS: { manager: [] },
    }),
    "utf8",
  );
  events.forEach((event, index) => {
    writeFileSync(path.join(changesDirectory, `${index}.json`), JSON.stringify(event), "utf8");
  });
  return { baseFile, changesDirectory };
}

function rbacEvent(id: string, operations: unknown[]) {
  return { schemaVersion: 1, id, reason: "controle supersedes", decisionRef: "B-LEG-M08-05P", operations };
}

function createT13LifecycleFixture(events: unknown[]) {
  const root = mkdtempSync(path.join(tmpdir(), "census-t13-lifecycle-"));
  const baseFile = path.join(root, "base.json");
  const historyFile = path.join(root, "history.json");
  const changesDirectory = path.join(root, "changes");
  mkdirSync(changesDirectory);
  writeFileSync(baseFile, JSON.stringify({ entries: [] }), "utf8");
  writeFileSync(historyFile, JSON.stringify({ events: [] }), "utf8");
  events.forEach((event, index) => {
    writeFileSync(path.join(changesDirectory, `${index}.json`), JSON.stringify(event), "utf8");
  });
  return { baseFile, historyFile, changesDirectory };
}

function t13Event(id: string, operations: unknown[]) {
  return { schemaVersion: 1, id, reason: "controle do ciclo de vida T13", decisionRef: "EM-M0215-T13-R2", operations };
}

test("RBAC: catálogo igual ao contrato aprovado, por identidade, ordem e grants", () => {
  const expected = buildRbacContract(contractPaths.rbacBase, contractPaths.rbacChanges);
  assert.deepEqual(
    rbacCatalogDifferences(
      { DEFAULT_ROLES, PLATFORM_ROLES, TENANT_ASSIGNABLE_ROLES, ROLE_PERMISSIONS },
      expected,
    ),
    [],
  );
  assert.deepEqual([...DEFAULT_ROLES], expected.DEFAULT_ROLES);
  assert.deepEqual([...PLATFORM_ROLES], expected.PLATFORM_ROLES);
  assert.deepEqual([...TENANT_ASSIGNABLE_ROLES], expected.TENANT_ASSIGNABLE_ROLES);
  assert.deepEqual(Object.keys(ROLE_PERMISSIONS), expected.ROLE_PERMISSIONS_KEY_ORDER);
  assert.deepEqual(JSON.parse(JSON.stringify(ROLE_PERMISSIONS)), expected.ROLE_PERMISSIONS);
});

test("RBAC: grant ou autoridade sem evento são diferenças nominais", () => {
  const approved = buildRbacContract(contractPaths.rbacBase, contractPaths.rbacChanges);
  const grant = structuredClone(approved);
  grant.ROLE_PERMISSIONS.manager.push("unregistered:permission");
  assert.deepEqual(rbacCatalogDifferences(grant, approved), ["ROLE_PERMISSIONS"]);
  const authority = structuredClone(approved);
  authority.TENANT_ASSIGNABLE_ROLES = authority.TENANT_ASSIGNABLE_ROLES.filter((role: string) => role !== "manager");
  authority.PLATFORM_ROLES.push("manager");
  assert.deepEqual(rbacCatalogDifferences(authority, approved), ["PLATFORM_ROLES", "TENANT_ASSIGNABLE_ROLES"]);
});

test("RBAC: papel removido ou catálogo integral expandido sem evento são diferenças nominais", () => {
  const approved = buildRbacContract(contractPaths.rbacBase, contractPaths.rbacChanges);
  const removed = structuredClone(approved);
  removed.DEFAULT_ROLES = removed.DEFAULT_ROLES.filter((role: string) => role !== "viewer");
  assert.deepEqual(rbacCatalogDifferences(removed, approved), ["DEFAULT_ROLES"]);
  const expanded = structuredClone(approved);
  expanded.ROLE_PERMISSIONS.super_admin.push("unregistered:catalog-permission");
  assert.deepEqual(rbacCatalogDifferences(expanded, approved), ["ROLE_PERMISSIONS"]);
});

test("T-SUP-1: segundo evento no mesmo par sem supersedes continua incompatível", () => {
  const fixture = createRbacSupersedesFixture([
    rbacEvent("evento-a", [{ kind: "grant", role: "manager", permission: "parties:read" }]),
    rbacEvent("evento-b", [{ kind: "revoke", role: "manager", permission: "parties:read" }]),
  ]);
  assert.throws(() => buildRbacContract(fixture.baseFile, fixture.changesDirectory), /operação incompatível/);
});

test("T-SUP-2: revoke que supersede o grant anterior remove o par", () => {
  const fixture = createRbacSupersedesFixture([
    rbacEvent("evento-a", [{ kind: "grant", role: "manager", permission: "parties:read" }]),
    rbacEvent("evento-b", [
      { kind: "revoke", role: "manager", permission: "parties:read", supersedes: "evento-a" },
    ]),
  ]);
  const contract = buildRbacContract(fixture.baseFile, fixture.changesDirectory);
  assert.deepEqual(contract.ROLE_PERMISSIONS.manager, []);
});

test("T-SUP-3: supersedes com id diferente do último evento falha", () => {
  const fixture = createRbacSupersedesFixture([
    rbacEvent("evento-a", [{ kind: "grant", role: "manager", permission: "parties:read" }]),
    rbacEvent("evento-b", [
      { kind: "revoke", role: "manager", permission: "parties:read", supersedes: "evento-errado" },
    ]),
  ]);
  assert.throws(
    () => buildRbacContract(fixture.baseFile, fixture.changesDirectory),
    /supersedes evento-errado não corresponde a evento-a/,
  );
});

test("T-SUP-4: supersedes em par ainda não tocado falha", () => {
  const fixture = createRbacSupersedesFixture([
    rbacEvent("evento-a", [
      { kind: "grant", role: "manager", permission: "parties:read", supersedes: "evento-anterior" },
    ]),
  ]);
  assert.throws(() => buildRbacContract(fixture.baseFile, fixture.changesDirectory), /supersedes sem evento anterior/);
});

test("T13: histórico produz conjunto nominal não vazio e determinístico", () => {
  const first = buildT13Contract(contractPaths.t13Base, contractPaths.t13History, contractPaths.t13Changes);
  const second = buildT13Contract(contractPaths.t13Base, contractPaths.t13History, contractPaths.t13Changes);
  assert.ok(first.length > 0);
  assert.deepEqual(first, second);
  assert.equal(new Set(first).size, first.length);
});

test("T13: add e remove em eventos distintos formam transição cronológica fechada", () => {
  const key = "L1\tsrc/modules/example.ts\t-.example\ttx.example\texample.findFirst\texamples\tPARAMETRO(tx)\t×1";
  const add = { kind: "add", key, reason: "a chave entrou no inventário" };
  const remove = { kind: "remove", key, reason: "a chave saiu do inventário" };

  const valid = createT13LifecycleFixture([
    t13Event("evento-add", [add]),
    t13Event("evento-remove", [remove]),
  ]);
  assert.deepEqual(buildT13Contract(valid.baseFile, valid.historyFile, valid.changesDirectory), []);

  const orphan = createT13LifecycleFixture([t13Event("evento-remove", [remove])]);
  assert.throws(
    () => buildT13Contract(orphan.baseFile, orphan.historyFile, orphan.changesDirectory),
    /remove inexistente/,
  );

  const repeated = createT13LifecycleFixture([
    t13Event("evento-add", [add]),
    t13Event("evento-remove", [remove]),
    t13Event("evento-remove-repetido", [remove]),
  ]);
  assert.throws(
    () => buildT13Contract(repeated.baseFile, repeated.historyFile, repeated.changesDirectory),
    /alterações incompatíveis/,
  );

  const sameEvent = createT13LifecycleFixture([t13Event("evento-duplo", [add, remove])]);
  assert.throws(
    () => buildT13Contract(sameEvent.baseFile, sameEvent.historyFile, sameEvent.changesDirectory),
    /alterações incompatíveis/,
  );

  const reintroduced = createT13LifecycleFixture([
    t13Event("evento-add", [add]),
    t13Event("evento-remove", [remove]),
    t13Event("evento-reintroduz", [add]),
  ]);
  assert.throws(
    () => buildT13Contract(reintroduced.baseFile, reintroduced.historyFile, reintroduced.changesDirectory),
    /alterações incompatíveis/,
  );
});
test("T13: chave baixada só volta com reabre apontando o evento da última baixa", () => {
  const key = "L1\tsrc/modules/example.ts\t-.example\ttx.example\texample.findFirst\texamples\tPARAMETRO(tx)\t×1";
  const add = { kind: "add", key, reason: "a chave entrou no inventário" };
  const remove = { kind: "remove", key, reason: "a chave saiu do inventário" };
  const entrada = t13Event("evento-add", [add]);
  const baixa = t13Event("evento-remove", [remove]);
  const montar = (...events: unknown[]) => {
    const fixture = createT13LifecycleFixture(events);
    return buildT13Contract(fixture.baseFile, fixture.historyFile, fixture.changesDirectory);
  };
  const volta = (reabre: string) => t13Event("evento-volta", [{ ...add, reabre }]);

  assert.deepEqual(montar(entrada, baixa, volta("evento-remove")), [key]);

  assert.throws(() => montar(entrada, baixa, t13Event("evento-volta", [add])), /alterações incompatíveis/, "sem o campo");
  assert.throws(() => montar(entrada, baixa, volta("evento-add")), /alterações incompatíveis/, "id de outro evento");
  assert.throws(() => montar(entrada, volta("evento-add")), /alterações incompatíveis/, "chave ainda presente");
  assert.throws(() => montar(volta("evento-remove")), /reabre sem baixa anterior/, "nada a reabrir");

  // Duas baixas: vale a última, não a primeira.
  const segundaBaixa = t13Event("evento-remove-2", [remove]);
  const terceira = (reabre: string) => t13Event("evento-volta-2", [{ ...add, reabre }]);
  assert.deepEqual(montar(entrada, baixa, volta("evento-remove"), segundaBaixa, terceira("evento-remove-2")), [key]);
  assert.throws(() => montar(entrada, baixa, volta("evento-remove"), segundaBaixa, terceira("evento-remove")), /alterações incompatíveis/);
});

test("censo RLS: tabela protegida sem FORCE é nominalmente identificada", () => {
  const models: TenantModel[] = [{ model: "Protected", table: "protected", tenantRequired: true }];
  const rows: RlsCatalogRow[] = [{ table: "protected", tenant_required: true, enabled: true, forced: false }];
  assert.deepEqual(evaluateRlsCensus(models, rows, new Set(), new Set()).unprotected, [
    { table: "protected", enabled: true, forced: false },
  ]);
});

test("censo RLS: troca de identidade com mesma cardinalidade não passa", () => {
  const models: TenantModel[] = [{ model: "Expected", table: "expected", tenantRequired: true }];
  const rows: RlsCatalogRow[] = [{ table: "replacement", tenant_required: true, enabled: true, forced: true }];
  const census = evaluateRlsCensus(models, rows, new Set(), new Set());
  assert.deepEqual(census.missing, ["expected"]);
  assert.deepEqual(census.unknownTenantRequired, ["replacement"]);
});

test("censo RLS: exceção nominal pode classificar model tenant opcional, mas nunca nome inexistente", () => {
  const models: TenantModel[] = [{ model: "GlobalScoped", table: "global_scoped", tenantRequired: false }];
  assert.deepEqual(evaluateRlsCensus(models, [], new Set(["global_scoped"]), new Set()).unknownExceptions, []);
  assert.deepEqual(evaluateRlsCensus(models, [], new Set(["unknown"]), new Set()).unknownExceptions, ["unknown"]);
});

test("runtime DML: quatro privilégios por relação identificam INSERT ausente", () => {
  assert.deepEqual(
    missingDmlPrivileges([
      { relation: "public.example", privilege: "SELECT", granted: true },
      { relation: "public.example", privilege: "INSERT", granted: false },
    ]),
    ["public.example/INSERT"],
  );
});

test("runtime DML: nenhuma concessão fora do domínio identifica schema, TRUNCATE e grant option", () => {
  assert.deepEqual(
    forbiddenRuntimeGrants([
      { table_schema: "outside", table_name: "sentinel", privilege_type: "SELECT", is_grantable: "NO" },
      { table_schema: "public", table_name: "example", privilege_type: "TRUNCATE", is_grantable: "NO" },
      { table_schema: "public", table_name: "example", privilege_type: "SELECT", is_grantable: "YES" },
    ]),
    [
      "outside.sentinel/SELECT/grantable=NO",
      "public.example/SELECT/grantable=YES",
      "public.example/TRUNCATE/grantable=NO",
    ],
  );
});

test("contratos: IDs duplicados e alterações incompatíveis falham antes do produto", () => {
  const root = mkdtempSync(path.join(tmpdir(), "census-contracts-"));
  const rbacBase = path.join(root, "rbac-base.json");
  const rbacChanges = path.join(root, "rbac-changes");
  const t13Base = path.join(root, "t13-base.json");
  const t13History = path.join(root, "t13-history.json");
  const t13Changes = path.join(root, "t13-changes");
  // Os diretórios temporários são criados pelo próprio teste e não são removidos por comando destrutivo.
  mkdirSync(rbacChanges);
  mkdirSync(t13Changes);
  writeFileSync(rbacBase, readFileSync(contractPaths.rbacBase));
  writeFileSync(t13Base, readFileSync(contractPaths.t13Base));
  writeFileSync(t13History, JSON.stringify({ events: [] }), "utf8");
  const common = { schemaVersion: 1, id: "duplicate", reason: "controle", decisionRef: "D-CONTROLE", operations: [] };
  writeFileSync(path.join(rbacChanges, "a.json"), JSON.stringify(common), "utf8");
  writeFileSync(path.join(rbacChanges, "b.json"), JSON.stringify(common), "utf8");
  assert.throws(() => buildRbacContract(rbacBase, rbacChanges), /id duplicado/);

  const key = JSON.parse(readFileSync(t13Base, "utf8")).entries[0].key;
  writeFileSync(
    t13History,
    JSON.stringify({
      events: [
        { schemaVersion: 1, id: "remove", reason: "controle", decisionRef: "D-CONTROLE", operations: [{ kind: "remove", key, reason: "controle" }] },
        { schemaVersion: 1, id: "add", reason: "controle", decisionRef: "D-CONTROLE", operations: [{ kind: "add", key, reason: "controle" }] },
      ],
    }),
    "utf8",
  );
  assert.throws(() => buildT13Contract(t13Base, t13History, t13Changes), /alterações incompatíveis/);
});
