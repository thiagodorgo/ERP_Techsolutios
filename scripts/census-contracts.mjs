#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMMUTABLE_BASELINES = new Map([
  [path.join(repoRoot, "tests/fixtures/census-contracts/rbac/permission-catalog-base.json"), "ad4d19f8164d9e8898a1fa6733dfa9f3d23c9229290cfe9528628030a0d77a83"],
  [path.join(repoRoot, "tests/fixtures/census-contracts/t13/base.json"), "cc8cdb7bb0a8544e1a396caca6276d8477043b04db0dcad620f229dfc42c3360"],
  [path.join(repoRoot, "tests/fixtures/census-contracts/t13/history.json"), "25b8e664e0516974561a0edb4064616b1486193f2ea511655f349b04100aee2a"],
  [path.join(repoRoot, "tests/fixtures/census-contracts/t13/required-fixtures.json"), "463e2e149dbf40214013c735b866eec720390ae28f7af5661823cd914966c013"],
]);

export function readJson(file) {
  const value = JSON.parse(readFileSync(file, "utf8"));
  const expected = IMMUTABLE_BASELINES.get(path.resolve(file));
  if (expected) {
    const actual = createHash("sha256").update(JSON.stringify(value)).digest("hex");
    if (actual !== expected) throw new Error(`${path.basename(file)}: baseline histórico foi alterado`);
  }
  return value;
}

function readChanges(directory) {
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => ({ file: name, value: readJson(path.join(directory, name)) }));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

function assertText(value, label) {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} ausente`);
}

function assertEvent(event, file, seen) {
  if (event?.schemaVersion !== 1) throw new Error(`${file}: schemaVersion precisa ser 1`);
  assertText(event.id, `${file}: id`);
  assertText(event.reason, `${file}: reason`);
  assertText(event.decisionRef, `${file}: decisionRef`);
  if (seen.has(event.id)) throw new Error(`${file}: id duplicado ${event.id}`);
  seen.add(event.id);
}

function insertAfter(list, value, after, label) {
  if (list.includes(value)) throw new Error(`${label}: item duplicado ${value}`);
  if (after === null) {
    list.unshift(value);
    return;
  }
  const index = list.indexOf(after);
  if (index < 0) throw new Error(`${label}: predecessor ausente ${after}`);
  list.splice(index + 1, 0, value);
}

export function buildRbacContract(baseFile, changesDirectory) {
  const base = structuredClone(readJson(baseFile));
  const seen = new Set();
  const touched = new Map();
  const orderSlots = new Set();
  const pendingCatalogOnly = [];
  for (const { file, value: event } of readChanges(changesDirectory)) {
    assertEvent(event, file, seen);
    for (const operation of event.operations ?? []) {
      if (operation.kind === "catalog-only") {
        assertText(operation.key, `${file}: key`);
        if (!Object.hasOwn(operation, "after")) throw new Error(`${file}: catalog-only sem after`);
        pendingCatalogOnly.push({ key: operation.key, after: operation.after, file });
        continue;
      }
      const key = operation.kind === "add-role" ? `role:${operation.role}` : `grant:${operation.role}/${operation.permission}`;
      const previousEventId = touched.get(key);
      const hasSupersedes = Object.hasOwn(operation, "supersedes");
      if (previousEventId === undefined && hasSupersedes) {
        throw new Error(`${file}: supersedes sem evento anterior ${key}`);
      }
      if (previousEventId !== undefined) {
        if (!hasSupersedes) throw new Error(`${file}: operação incompatível ${key}`);
        assertText(operation.supersedes, `${file}: supersedes`);
        if (operation.supersedes !== previousEventId) {
          throw new Error(`${file}: supersedes ${operation.supersedes} não corresponde a ${previousEventId} em ${key}`);
        }
      }
      touched.set(key, event.id);
      const role = operation.role;
      if (operation.kind === "grant") {
        if (!base.ROLE_PERMISSIONS[role]) throw new Error(`${file}: papel desconhecido ${role}`);
        if (base.ROLE_PERMISSIONS[role].includes(operation.permission)) throw new Error(`${file}: grant duplicado ${role}/${operation.permission}`);
        if (Object.hasOwn(operation, "after")) {
          insertAfter(base.ROLE_PERMISSIONS[role], operation.permission, operation.after, file);
        } else {
          base.ROLE_PERMISSIONS[role].push(operation.permission);
        }
      } else if (operation.kind === "revoke") {
        const permissions = base.ROLE_PERMISSIONS[role];
        const index = permissions?.indexOf(operation.permission) ?? -1;
        if (index < 0) throw new Error(`${file}: revoke inexistente ${role}/${operation.permission}`);
        permissions.splice(index, 1);
      } else if (operation.kind === "add-role") {
        assertText(role, `${file}: role`);
        // Papel sem chave nenhuma só entra declarado (`withoutPermissions: true`): lista vazia por esquecimento segue recusada.
        if (!Array.isArray(operation.permissions) || (operation.permissions.length === 0) !== (operation.withoutPermissions === true)) throw new Error(`${file}: permissões ausentes para ${role}`);
        if (!['platform', 'tenant'].includes(operation.authority)) throw new Error(`${file}: authority inválida para ${role}`);
        for (const slot of [`default:${operation.after ?? "<inicio>"}`, `${operation.authority}:${operation.authorityAfter ?? "<inicio>"}`]) {
          if (orderSlots.has(slot)) throw new Error(`${file}: conflito de ordem em ${slot}`);
          orderSlots.add(slot);
        }
        insertAfter(base.DEFAULT_ROLES, role, operation.after ?? null, file);
        insertAfter(base.ROLE_PERMISSIONS_KEY_ORDER, role, operation.after ?? null, file);
        base.ROLE_PERMISSIONS[role] = [...operation.permissions];
        const target = operation.authority === "platform" ? base.PLATFORM_ROLES : base.TENANT_ASSIGNABLE_ROLES;
        insertAfter(target, role, operation.authorityAfter ?? null, file);
      } else {
        throw new Error(`${file}: operação RBAC desconhecida ${operation.kind}`);
      }
    }
  }
  const catalogOrder = Array.isArray(base.ROLE_PERMISSIONS?.super_admin)
    ? [...base.ROLE_PERMISSIONS.super_admin]
    : [];
  for (const insert of pendingCatalogOnly) {
    insertAfter(catalogOrder, insert.key, insert.after, insert.file);
  }
  base.CATALOG_ORDER = catalogOrder;
  base.CATALOG_ONLY_PERMISSIONS = pendingCatalogOnly.map((insert) => insert.key);
  if (new Set(base.DEFAULT_ROLES).size !== base.DEFAULT_ROLES.length) throw new Error("RBAC: papéis duplicados");
  if (new Set(base.ROLE_PERMISSIONS_KEY_ORDER).size !== base.ROLE_PERMISSIONS_KEY_ORDER.length) throw new Error("RBAC: ordem duplicada");
  if (JSON.stringify(Object.keys(base.ROLE_PERMISSIONS)) !== JSON.stringify(base.ROLE_PERMISSIONS_KEY_ORDER)) throw new Error("RBAC: ordem das chaves divergiu");
  return base;
}

export function rbacCatalogDifferences(actual, approved) {
  const differences = [];
  for (const [label, left, right] of [
    ["DEFAULT_ROLES", actual.DEFAULT_ROLES, approved.DEFAULT_ROLES],
    ["PLATFORM_ROLES", actual.PLATFORM_ROLES, approved.PLATFORM_ROLES],
    ["TENANT_ASSIGNABLE_ROLES", actual.TENANT_ASSIGNABLE_ROLES, approved.TENANT_ASSIGNABLE_ROLES],
    ["ROLE_PERMISSIONS_KEY_ORDER", Object.keys(actual.ROLE_PERMISSIONS), approved.ROLE_PERMISSIONS_KEY_ORDER],
    ["ROLE_PERMISSIONS", actual.ROLE_PERMISSIONS, approved.ROLE_PERMISSIONS],
  ]) {
    if (JSON.stringify(left) !== JSON.stringify(right)) differences.push(label);
  }
  return differences;
}

// `exceto`: arquivos de evento que ficam fora desta montagem (quem chama os aplica depois). Nome que não existe é erro.
export function buildT13Contract(baseFile, historyFile, changesDirectory, { exceto = [] } = {}) {
  const base = readJson(baseFile);
  const entries = new Map((base.entries ?? []).map((entry) => [entry.key, entry]));
  const seen = new Set();
  const touched = new Map();
  const changes = readChanges(changesDirectory);
  for (const file of exceto) {
    if (!changes.some((change) => change.file === file)) throw new Error(`${file}: evento T13 excluído não existe`);
  }
  const events = [...(readJson(historyFile).events ?? []), ...changes.filter(({ file }) => !exceto.includes(file)).map(({ value }) => value)];
  for (const event of events) {
    assertEvent(event, event.id ?? "history", seen);
    const touchedHere = new Set();
    for (const operation of event.operations ?? []) {
      assertText(operation.key, `${event.id}: key`);
      assertText(operation.reason, `${event.id}: operation.reason`);
      if (touchedHere.has(operation.key)) throw new Error(`${event.id}: alterações incompatíveis da chave ${operation.key}`);
      touchedHere.add(operation.key);
      const previous = touched.get(operation.key);
      if (operation.kind === "add") {
        // Chave baixada só volta dizendo, em `reabre`, o id do evento que fez a última baixa.
        if (previous && (previous.kind !== "remove" || operation.reabre !== previous.eventId)) {
          throw new Error(`${event.id}: alterações incompatíveis da chave ${operation.key}`);
        }
        if (entries.has(operation.key)) throw new Error(`${event.id}: add existente ${operation.key}`);
        if (!previous && operation.reabre !== undefined) throw new Error(`${event.id}: reabre sem baixa anterior ${operation.key}`);
        entries.set(operation.key, { key: operation.key, reason: operation.reason, decisionRef: event.decisionRef });
      } else if (operation.kind === "remove") {
        if (previous && previous.kind !== "add") throw new Error(`${event.id}: alterações incompatíveis da chave ${operation.key}`);
        if (!entries.delete(operation.key)) throw new Error(`${event.id}: remove inexistente ${operation.key}`);
      } else {
        throw new Error(`${event.id}: operação T13 desconhecida ${operation.kind}`);
      }
      touched.set(operation.key, { eventId: event.id, kind: operation.kind });
    }
  }
  return [...entries.keys()].sort();
}

export const contractPaths = {
  rbacBase: path.join(repoRoot, "tests/fixtures/census-contracts/rbac/permission-catalog-base.json"),
  rbacChanges: path.join(repoRoot, "tests/fixtures/census-contracts/rbac/changes"),
  t13Base: path.join(repoRoot, "tests/fixtures/census-contracts/t13/base.json"),
  t13History: path.join(repoRoot, "tests/fixtures/census-contracts/t13/history.json"),
  t13RequiredFixtures: path.join(repoRoot, "tests/fixtures/census-contracts/t13/required-fixtures.json"),
  t13Changes: path.join(repoRoot, "tests/fixtures/census-contracts/t13/changes"),
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rbac = buildRbacContract(contractPaths.rbacBase, contractPaths.rbacChanges);
  const t13 = buildT13Contract(contractPaths.t13Base, contractPaths.t13History, contractPaths.t13Changes);
  console.log(JSON.stringify({ roles: rbac.DEFAULT_ROLES.length, tenantRoles: rbac.TENANT_ASSIGNABLE_ROLES.length, grants: Object.values(rbac.ROLE_PERMISSIONS).reduce((sum, permissions) => sum + permissions.length, 0), t13: t13.length }));
}
