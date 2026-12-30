import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { setTenantRlsContext } from "../src/database/rls.js";
import { createPersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { LOCATION_SCREEN_KEYS, PLATFORM_ONLY_SCREEN_KEYS } from "../src/modules/core-saas/permissions/fleet-grant-authority.js";
import { YARD_AREAS } from "../src/modules/navigation/yard-areas.js";
import { normalizeModuleKeys } from "../src/modules/platform/platform-modules.service.js";
import { lastOrgWideAdminError, TENANT_ADMIN_ROLE } from "../src/modules/core-saas/services/tenant-admin-guard.js";
import { buildImpoundAccessScopeWhere } from "../src/modules/impound/impound-prisma.repository.js";
import { normalizeLegacySourceKey } from "../src/modules/legacy-import/dictionaries/dictionary.js";
import { readEffectiveReachInTx } from "../src/modules/core-saas/access-scope/effective-reach.js";
import {
  conferInitialAccessAreas, type AreaConferenceResult, type ConferenceGrant, type ConferencePerson,
} from "../src/modules/core-saas/access-scope/initial-access-areas.js";
import {
  PLATFORM_ORG_SLUG, buildInitialAccessListing, buildInitialAccessPlan, conferenceDivergences,
  type AccessDecisionLine, type ApprovedLine, type BatchPerson, type CurrentAccess, type PlannedGrant,
} from "../src/modules/core-saas/access-scope/initial-access-batch.js";

const HEADER = ["organizacao", "pessoa", "perfis", "alcance", "recursos", "motivo", "proposta", "avisos"];
const digestOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function readCsv(bytes: Buffer): string[][] {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else field += ch;
    } else if (ch === '"' && field === "" && !closed) quoted = true;
    else if (ch === ";") { row.push(field); field = ""; closed = false; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = ""; closed = false;
    } else if (closed || ch === '"') throw new Error("formato_invalido");
    else field += ch;
  }
  if (quoted) throw new Error("formato_invalido");
  if (row.length || field || closed) { row.push(field); rows.push(row); }
  return rows;
}

/** Lê apenas os bytes aprovados, sem transformar proposta ou aviso em decisão. */
export function parseApprovedFile(bytes: Buffer, expectedOrganization: string, expectedDigest: string): AccessDecisionLine[] {
  if (!/^[a-f0-9]{64}$/.test(expectedDigest) || digestOf(bytes) !== expectedDigest) {
    throw new Error("resumo_invalido");
  }
  const rows = readCsv(bytes);
  const header = rows.shift();
  if (!header || header.length !== HEADER.length || header.some((value, i) => value !== HEADER[i])) throw new Error("formato_invalido");
  const seen = new Set<string>();
  return rows.map((cells) => {
    if (cells.length !== HEADER.length || !cells[1].trim()) throw new Error("formato_invalido");
    if (!expectedOrganization || cells[0] !== expectedOrganization) throw new Error("organizacao_invalida");
    if (seen.has(cells[1])) throw new Error("pessoa_duplicada");
    seen.add(cells[1]);
    return { personId: cells[1], reach: cells[3], resources: cells[4] ? cells[4].split(",") : [], reason: cells[5] };
  });
}


type Tx = Prisma.TransactionClient;
type DatabaseTarget = { banco: string; organizacaoEsperada: string };
type Organization = { id: string; slug: string; status: string };
type ApprovedFile = { tenantId: string; bytes: Buffer; resumo: string };
type WriteApproval = { operatorId: string; authorization: string };
const AUDIT_ACTION = "user_access_scope.initial_batch";
const UNDO_AUDIT_ACTION = "user_access_scope.initial_batch_undo";

async function confirmBank(tx: Tx, target: DatabaseTarget): Promise<Organization> {
  const [identity] = await tx.$queryRaw<{ banco: string }[]>`SELECT current_database() AS banco`;
  if (identity?.banco !== target.banco) throw new Error("banco_nao_confirmado");
  const organization = await tx.tenant.findFirst({
    where: { id: target.organizacaoEsperada, status: "active", slug: { not: PLATFORM_ORG_SLUG } },
    select: { id: true, slug: true, status: true },
  });
  if (!organization) throw new Error("organizacao_nao_confirmada");
  return organization;
}

async function readSnapshot<T>(db: PrismaClient, target: DatabaseTarget, run: (tx: Tx, org: Organization) => Promise<T>) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    return run(tx, await confirmBank(tx, target));
  }, { isolationLevel: "RepeatableRead", timeout: 60_000 });
}

async function readPeople(tx: Tx, org: Organization) {
  const users = await tx.user.findMany({
    where: { tenant_id: org.id },
    select: { id: true, name: true, status: true, branch_id: true },
    orderBy: { id: "asc" },
  });
  const assignments = await tx.userRoleAssignment.findMany({
    where: { tenant_id: org.id },
    select: { user_id: true, role: { select: { key: true } } },
  });
  const profiles = new Map<string, Set<string>>();
  for (const { user_id, role } of assignments) {
    const keys = profiles.get(user_id) ?? new Set<string>();
    keys.add(role.key);
    profiles.set(user_id, keys);
  }
  return users.map((user) => ({
    id: user.id,
    name: user.name,
    tenantId: org.id,
    tenantSlug: org.slug,
    active: user.status === "active",
    hasBranch: user.branch_id !== null,
    branchId: user.branch_id,
    profiles: [...(profiles.get(user.id) ?? [])].sort(),
  }));
}

async function resourcesForTenant(tx: Tx, tenantId: string) {
  const yards = await tx.yard.findMany({
    where: { tenant_id: tenantId }, select: { id: true, name: true, branch_id: true }, orderBy: { id: "asc" },
  });
  const branches = await tx.branch.findMany({ where: { tenant_id: tenantId }, select: { id: true, name: true } });
  const teams = await tx.team.findMany({ where: { tenant_id: tenantId }, select: { id: true, name: true, is_active: true } });
  return { yards, branches, teams };
}

type Resources = Awaited<ReturnType<typeof resourcesForTenant>>;

function resourceNamesForTenant(resources: Resources) {
  return new Map<string, string>([
    ...resources.yards.map((yard) => [`YARD:${yard.id}`, yard.name] as const),
    ...resources.branches.map((branch) => [`BRANCH:${branch.id}`, branch.name] as const),
    ...resources.teams.map((team) => [`TEAM:${team.id}`, team.name] as const),
  ]);
}

function resolveResourceNames(decision: AccessDecisionLine, names: ReadonlyMap<string, string>) {
  return decision.resources.map((resource) => {
    const name = names.get(resource);
    if (name === undefined) throw new Error("recurso_fora_da_organizacao");
    return name;
  });
}

function approvedReach(decision: AccessDecisionLine, grants: readonly PlannedGrant[], resources: Resources): ApprovedLine {
  const yardIds = new Set<string>();
  const branchIds = new Set<string>();
  const teamIds = new Set<string>();
  for (const grant of grants) {
    if (grant.resourceId === null) continue;
    if (grant.scopeType === "YARD") yardIds.add(grant.resourceId);
    if (grant.scopeType === "BRANCH") branchIds.add(grant.resourceId);
    if (grant.scopeType === "TEAM") teamIds.add(grant.resourceId);
  }
  for (const yard of resources.yards) {
    if (yard.branch_id && branchIds.has(yard.branch_id)) yardIds.add(yard.id);
  }
  const reach = decision.reach;
  if (reach !== "ORGANIZACAO" && reach !== "SEM_PATIO" && reach !== "RESTRITO") throw new Error("alcance_invalido");
  return { personId: decision.personId, reach, yardIds: [...yardIds].sort(), branchIds: [...branchIds].sort(), teamIds: [...teamIds].sort() };
}

async function measurements(tx: Tx, org: Organization, people: readonly BatchPerson[]) {
  return Promise.all(people.map(async ({ id }): Promise<CurrentAccess> => {
    const reach = await readEffectiveReachInTx(tx, { tenantId: org.id, userId: id });
    return {
      personId: id, organization: reach.organizationWide, yardIds: [...reach.yardIds].sort(),
      branchIds: [...reach.branchIds].sort(), teamIds: [...reach.teamIds].sort(), authorityIds: [...reach.authorityIds].sort(),
    };
  }));
}

async function readPlan(tx: Tx, org: Organization, decisions: readonly AccessDecisionLine[]) {
  const people = (await readPeople(tx, org)).filter((person) => person.active);
  const resources = await resourcesForTenant(tx, org.id);
  const grants = buildInitialAccessPlan(people, decisions);
  const grantsByPerson = new Map<string, PlannedGrant[]>();
  for (const grant of grants) {
    const entries = grantsByPerson.get(grant.personId) ?? [];
    entries.push(grant);
    grantsByPerson.set(grant.personId, entries);
  }
  const names = resourceNamesForTenant(resources);
  for (const decision of decisions) resolveResourceNames(decision, names);
  const expected = decisions.map((decision) => approvedReach(decision, grantsByPerson.get(decision.personId) ?? [], resources));
  return { people, grants, expected, allYardIds: resources.yards.map((yard) => yard.id) };
}

async function recordedPeople(tx: Tx, tenantId: string) {
  const rows = await tx.userAccessScope.findMany({ where: { tenant_id: tenantId }, select: { user_id: true } });
  return new Set(rows.map((row) => row.user_id));
}

function countReachableProcesses(tx: Tx, tenantId: string, scope: Omit<CurrentAccess, "personId">) {
  const filter = scope.organization ? undefined : buildImpoundAccessScopeWhere({
    allowedBranchIds: scope.branchIds, allowedYardIds: scope.yardIds, allowedProfileIds: scope.authorityIds,
  });
  return tx.impoundProcess.count({ where: { tenant_id: tenantId, ...filter } });
}

async function previewReach(tx: Tx, tenantId: string, before: readonly CurrentAccess[], approved: readonly ApprovedLine[], allYardIds: readonly string[]) {
  const current = await Promise.all(before.map(async (scope) => ({
    ...scope,
    yardIds: scope.organization ? allYardIds : scope.yardIds,
    processos: await countReachableProcesses(tx, tenantId, scope),
  })));
  const expected = await Promise.all(approved.map(async (scope) => ({
    ...scope,
    yardIds: scope.reach === "ORGANIZACAO" ? allYardIds : scope.yardIds,
    processos: await countReachableProcesses(tx, tenantId, { ...scope, organization: scope.reach === "ORGANIZACAO", authorityIds: [] }),
    processosDoSetorEmOutrosPatiosForaDoAlcance: scope.branchIds.length
      ? await tx.impoundProcess.count({ where: {
          tenant_id: tenantId, branch_id: { in: [...scope.branchIds] }, yard_id: { not: null, notIn: [...scope.yardIds] },
        } })
      : 0,
  })));
  return { antes: current, depois: expected };
}

async function lockOrganizationAndPeople(tx: Tx, tenantId: string) {
  // Mesma ordem usada pela edição de pessoa e pela troca de alcance.
  await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid ORDER BY id FOR NO KEY UPDATE /* acessos-iniciais:trava-pessoas */`;
}

function requireOperator(people: readonly BatchPerson[], operatorId: string) {
  if (!people.some((person) => person.id === operatorId && person.active && person.profiles.includes(TENANT_ADMIN_ROLE))) {
    throw new Error("operador_nao_e_administrador_ativo");
  }
}

export async function processInitialFile(db: PrismaClient, target: DatabaseTarget, file: ApprovedFile, approval?: WriteApproval) {
  if (file.tenantId !== target.organizacaoEsperada) throw new Error("organizacao_invalida");
  if (approval && (!approval.authorization.trim() || !approval.operatorId.trim())) throw new Error("autorizacao_e_operador_obrigatorios");
  const decisions = parseApprovedFile(file.bytes, file.tenantId, file.resumo);
  const run = async (tx: Tx, org: Organization) => {
    await setTenantRlsContext(tx, org.id);
    if (approval) {
      await lockOrganizationAndPeople(tx, org.id);
      await confirmBank(tx, target);
    }
    const { people, grants, expected, allYardIds } = await readPlan(tx, org, decisions);
    if (approval) requireOperator(people, approval.operatorId);
    const existing = await recordedPeople(tx, org.id);
    const before = await measurements(tx, org, people);
    const adminIds = new Set(people.filter((person) => person.profiles.includes(TENANT_ADMIN_ROLE)).map(({ id }) => id));
    if (before.some((scope) => scope.organization && adminIds.has(scope.personId)) &&
        !expected.some((scope) => scope.reach === "ORGANIZACAO" && adminIds.has(scope.personId))) {
      throw lastOrgWideAdminError();
    }
    const divergences = new Set(conferenceDivergences(before, expected));
    for (const decision of expected) {
      if (existing.has(decision.personId) && (divergences.has(decision.personId) || decision.reach === "SEM_PATIO")) {
        throw new Error(`alcance_existente_diferente:${decision.personId}`);
      }
    }

    const planned = grants.filter((grant) => !existing.has(grant.personId));
    if (!approval) {
      return { ...(await previewReach(tx, org.id, before, expected, allYardIds)), linhasPrevistas: planned.length };
    }

    const batchId = randomUUID();
    const authorizationRef = `sha256:${digestOf(Buffer.from(approval.authorization))}`;
    for (const grant of planned) {
      const scope = await tx.userAccessScope.create({ data: {
        tenant_id: org.id, user_id: grant.personId, scope_type: grant.scopeType,
        yard_id: grant.scopeType === "YARD" ? grant.resourceId : null,
        branch_id: grant.scopeType === "BRANCH" ? grant.resourceId : null,
        team_id: grant.scopeType === "TEAM" ? grant.resourceId : null,
        created_by: approval.operatorId, updated_by: approval.operatorId,
      }, select: { id: true } });
      await tx.auditLog.create({ data: {
        tenant_id: org.id, actor_user_id: approval.operatorId, action: AUDIT_ACTION, entity: "user_access_scope", entity_id: scope.id,
        metadata: { batchId, userId: grant.personId, scopeType: grant.scopeType, authorizationRef, fileDigest: file.resumo },
      } });
    }
    const after = await measurements(tx, org, people);
    const mismatch = conferenceDivergences(after, expected);
    if (mismatch.length) throw new Error(`alcance_gravado_diverge:${mismatch.join(",")}`);
    return { lote: planned.length ? batchId : null, gravadas: planned.length };
  };

  if (!approval) return readSnapshot(db, target, run);
  return db.$transaction(async (tx) => run(tx, await confirmBank(tx, target)), {
    isolationLevel: "ReadCommitted", timeout: 60_000,
  });
}

export async function undoInitialBatch(db: PrismaClient, target: DatabaseTarget, request: { tenantId: string; batchId: string; operatorId: string }) {
  if (target.organizacaoEsperada !== request.tenantId) throw new Error("organizacao_invalida");
  return db.$transaction(async (tx) => {
    const org = await confirmBank(tx, target);
    await setTenantRlsContext(tx, org.id);
    await lockOrganizationAndPeople(tx, org.id);
    await confirmBank(tx, target);
    const people = await readPeople(tx, org);
    requireOperator(people, request.operatorId);
    const admins = people.filter((person) => person.active && person.profiles.includes(TENANT_ADMIN_ROLE));
    const hadOrgWideAdmin = (await measurements(tx, org, admins)).some((scope) => scope.organization);
    const entries = await tx.auditLog.findMany({
      where: { tenant_id: org.id, action: AUDIT_ACTION, entity: "user_access_scope", metadata: { path: ["batchId"], equals: request.batchId } },
      select: { entity_id: true, metadata: true },
    });
    const auditedRowIds = entries.flatMap((entry) => entry.entity_id ? [entry.entity_id] : []);
    const scopes = await tx.userAccessScope.findMany({
      where: { tenant_id: org.id, id: { in: auditedRowIds } },
      select: { id: true, user_id: true },
    });
    if (scopes.length === 0) return { removidas: 0 };
    const deleted = await tx.userAccessScope.deleteMany({
      where: { tenant_id: org.id, id: { in: scopes.map(({ id }) => id) } },
    });
    if (deleted.count !== scopes.length) throw new Error("lote_alterado_durante_reversao");
    if (hadOrgWideAdmin && !(await measurements(tx, org, admins)).some((scope) => scope.organization)) {
      throw lastOrgWideAdminError();
    }
    const original = entries[0]?.metadata;
    const approval = original && typeof original === "object" && !Array.isArray(original) ? original : {};
    await tx.auditLog.create({ data: {
      tenant_id: org.id, actor_user_id: request.operatorId,
      action: UNDO_AUDIT_ACTION, entity: "user_access_scope", entity_id: request.batchId,
      metadata: {
        batchId: request.batchId,
        authorizationRef: typeof approval.authorizationRef === "string" ? approval.authorizationRef : null,
        fileDigest: typeof approval.fileDigest === "string" ? approval.fileDigest : null,
        peopleCount: new Set(scopes.map(({ user_id }) => user_id)).size,
      },
    } });
    return { removidas: deleted.count };
  }, { isolationLevel: "ReadCommitted", timeout: 60_000 });
}

async function organizations(tx: Tx, includePlatform = false): Promise<Organization[]> {
  return tx.tenant.findMany({
    where: { status: "active", ...(!includePlatform && { slug: { not: PLATFORM_ORG_SLUG } }) },
    select: { id: true, slug: true, status: true },
    orderBy: { id: "asc" },
  });
}

async function conferRecordedAdminAccess(db: PrismaClient, target: DatabaseTarget) {
  return readSnapshot(db, target, async (tx, org) => {
    await setTenantRlsContext(tx, org.id);
    const admins = (await readPeople(tx, org)).filter((person) =>
      person.active && person.profiles.includes(TENANT_ADMIN_ROLE));
    const recorded = await recordedPeople(tx, org.id);
    const missing = admins.filter((person) => !recorded.has(person.id)).length;
    return {
      code: missing === 0 ? 0 : 1,
      administradoresAtivos: admins.length,
      administradoresAtivosSemAlcanceGravado: missing,
    };
  });
}

async function readAreaConference(
  tx: Tx, tenantId: string, currentAccess: readonly CurrentAccess[], approvedIds: readonly string[], now: Date,
) {
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { modules: true } });
  if (!tenant) throw new Error("organizacao_nao_confirmada");
  const telemetryEnabled = normalizeModuleKeys(tenant.modules).includes("telemetry");
  const rolePermissions = telemetryEnabled ? await tx.rolePermission.findMany({
    where: {
      role: { OR: [{ tenant_id: tenantId }, { tenant_id: null }] },
      permission: { key: { in: [...LOCATION_SCREEN_KEYS] } },
    },
    select: { permission: { select: { key: true } } },
  }) : [];
  const storedGrants = await tx.userPermissionGrant.findMany({
    where: { tenant_id: tenantId, permission: { key: { in: [...PLATFORM_ONLY_SCREEN_KEYS] } } },
    select: {
      user_id: true, effect: true, updated_by_platform: true, starts_at: true, expires_at: true,
      revoked_at: true, permission: { select: { key: true } },
    },
  });
  const grants = storedGrants.map((grant): ConferenceGrant => {
    if (grant.effect !== "allow" && grant.effect !== "deny") throw new Error("liberacao_ilegivel");
    return {
      personId: grant.user_id, permission: grant.permission.key, effect: grant.effect,
      // Uma nova liberação da plataforma conserva o criador histórico da linha.
      fromPlatform: grant.updated_by_platform !== null,
      startsAt: grant.starts_at, expiresAt: grant.expires_at, revokedAt: grant.revoked_at,
    };
  });
  const resolveAuthorization = createPersistentAuthorizationResolver({ transaction: tx });
  const people: ConferencePerson[] = [];
  for (const reach of currentAccess) {
    const permissions = reach.organization ? [] : (
      await resolveAuthorization({ tenantId, userId: reach.personId })
    ).permissions;
    people.push({ id: reach.personId, active: true, wholeOrganization: reach.organization, permissions });
  }
  return conferInitialAccessAreas({
    people, approvedIds, areas: YARD_AREAS, telemetryEnabled,
    inheritedLocationKeys: rolePermissions.map(({ permission }) => permission.key), grants, now,
  });
}

export async function conferInitialAccess(db: PrismaClient, target: DatabaseTarget, files: readonly ApprovedFile[]) {
  const parsed = new Map<string, AccessDecisionLine[]>();
  for (const file of files) {
    if (parsed.has(file.tenantId)) throw new Error("organizacao_duplicada");
    parsed.set(file.tenantId, parseApprovedFile(file.bytes, file.tenantId, file.resumo));
  }
  return readSnapshot(db, target, async (tx) => {
    const tenants = await organizations(tx);
    if ([...parsed.keys()].some((id) => !tenants.some((org) => org.id === id))) throw new Error("organizacao_invalida");
    const missingOrganizations: string[] = [];
    const divergentPeople: string[] = [];
    const openAreas: AreaConferenceResult["open"] = [];
    const closedAreas: AreaConferenceResult["closed"] = [];
    const staleGrants: AreaConferenceResult["stale"] = [];
    const telemetryBlockedOrganizations: string[] = [];
    const now = new Date();
    for (const org of tenants) {
      await setTenantRlsContext(tx, org.id);
      const decisions = parsed.get(org.id);
      const people = (await readPeople(tx, org)).filter((person) => person.active);
      const currentIds = new Set(people.map((person) => person.id));
      const currentAccess = await measurements(tx, org, people);
      const areas = await readAreaConference(tx, org.id, currentAccess,
        decisions?.map((decision) => decision.personId) ?? [...currentIds], now);
      if (areas.code === 2) throw new Error("areas_nao_medidas");
      openAreas.push(...areas.open);
      closedAreas.push(...areas.closed);
      staleGrants.push(...areas.stale);
      divergentPeople.push(...areas.unlisted);
      if (areas.telemetryBlocked) telemetryBlockedOrganizations.push(org.id);

      if (!files.length) {
        const existing = await recordedPeople(tx, org.id);
        divergentPeople.push(...people.filter((person) => person.active && !existing.has(person.id)).map((person) => person.id));
        continue;
      }
      if (!decisions) {
        missingOrganizations.push(org.id);
        continue;
      }
      // Pessoas criadas depois da aprovação são divergência, mesmo quando já têm alcance.
      const existing = await recordedPeople(tx, org.id);
      const decisionIds = new Set(decisions.map((decision) => decision.personId));
      const eligible = people.filter((person) => decisionIds.has(person.id));
      const currentDecisions = decisions.filter((decision) => currentIds.has(decision.personId));
      divergentPeople.push(...decisions.filter((decision) => !currentIds.has(decision.personId)).map((decision) => decision.personId));
      const measurable = currentDecisions.filter((decision) => decision.reach !== "SEM_PATIO" ||
        !eligible.some((person) => person.id === decision.personId && (person.hasBranch || person.profiles.includes(TENANT_ADMIN_ROLE))));
      const measurableIds = new Set(measurable.map((decision) => decision.personId));
      const grants = buildInitialAccessPlan(eligible.filter((person) => measurableIds.has(person.id)), measurable);
      const resources = await resourcesForTenant(tx, org.id);
      const names = resourceNamesForTenant(resources);
      for (const decision of measurable) resolveResourceNames(decision, names);
      const expected = measurable.map((decision) => approvedReach(decision, grants.filter((grant) => grant.personId === decision.personId), resources));
      divergentPeople.push(...conferenceDivergences(currentAccess, expected));
      for (const decision of expected) {
        if (existing.has(decision.personId) === (decision.reach === "SEM_PATIO")) divergentPeople.push(decision.personId);
      }
    }
    const divergent = [...new Set(divergentPeople)].sort();
    const blocked = missingOrganizations.length || divergent.length || openAreas.length ||
      staleGrants.length || telemetryBlockedOrganizations.length;
    return {
      code: blocked ? 1 as const : 0 as const,
      missingOrganizations, divergentPeople: divergent, openAreas, closedAreas, staleGrants, telemetryBlockedOrganizations,
      ...(telemetryBlockedOrganizations.length && { telemetryWarning: "a localização abriria sem liberação" }),
    };
  });
}

function csvLine(fields: readonly string[]): string {
  return fields.map((value) => /[;"\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join(";");
}

type Proposal = { organizacao: string; pessoa: string; proposta: string; avisos: string };
function parseProposals(bytes: Buffer): Proposal[] {
  const [header, ...rows] = readCsv(bytes);
  if (header?.join(";") !== "organizacao;pessoa;proposta;avisos" || rows.some((row) => row.length !== 4 || !row[0] || !row[1])) {
    throw new Error("propostas_invalidas");
  }
  return rows.map(([organizacao, pessoa, proposta, avisos]) => ({ organizacao, pessoa, proposta, avisos }));
}

async function legacyProposals(tx: Tx, tenantId: string, validYards: ReadonlySet<string>) {
  const links = await tx.legacyUserReconciliation.findMany({
    where: { tenant_id: tenantId, source_system: "patio_legacy", source_table: "usuarios", user_id: { not: null } },
    select: { user_id: true, historical_record: { select: { payload: true } } },
  });
  const sourceByPerson = new Map<string, Set<string>>();
  for (const link of links) {
    if (!link.user_id) continue;
    const payload = link.historical_record.payload;
    const oldYard = payload && typeof payload === "object" && !Array.isArray(payload) ? payload.us_patio : null;
    const source = typeof oldYard === "string" || typeof oldYard === "number"
      ? normalizeLegacySourceKey(String(oldYard)) : "";
    const candidates = sourceByPerson.get(link.user_id) ?? new Set<string>();
    candidates.add(source || "0");
    sourceByPerson.set(link.user_id, candidates);
  }
  const sourceKeys = [...new Set([...sourceByPerson.values()].flatMap((sources) => [...sources]))].filter((key) => key !== "0");
  const mappings = await tx.legacyRecordMap.findMany({
    where: { tenant_id: tenantId, source_system: "patio_legacy", source_table: "patios", target_model: "Yard", source_key_normalized: { in: sourceKeys } },
    select: { source_key_normalized: true, target_id: true },
  });
  const targets = new Map<string, Set<string>>();
  for (const mapping of mappings) {
    if (!validYards.has(mapping.target_id)) continue;
    const ids = targets.get(mapping.source_key_normalized) ?? new Set<string>();
    ids.add(mapping.target_id);
    targets.set(mapping.source_key_normalized, ids);
  }
  const result = new Map<string, { proposta: string; avisos: string }>();
  for (const [personId, sources] of sourceByPerson) {
    const source = sources.values().next().value;
    const ids = source ? [...(targets.get(source) ?? [])] : [];
    if (sources.size > 1 || ids.length > 1) result.set(personId, { proposta: "", avisos: "pátio antigo ambíguo" });
    else if (source === "0") result.set(personId, { proposta: "", avisos: "via todos no antigo ou tinha setor: decidir" });
    else if (ids.length === 1) result.set(personId, { proposta: `YARD:${ids[0]}`, avisos: "" });
    else result.set(personId, { proposta: "", avisos: "pátio antigo não carregado" });
  }
  return result;
}

export async function collectInitialAccess(db: PrismaClient, target: DatabaseTarget, proposals: readonly Proposal[] = []) {
  return readSnapshot(db, target, async (tx) => {
    const tenants = await organizations(tx, true);
    const people: BatchPerson[] = [];
    const suggestions = new Map<string, Proposal>();
    for (const item of proposals) {
      const key = `${item.organizacao}:${item.pessoa}`;
      if (suggestions.has(key)) throw new Error("proposta_duplicada");
      suggestions.set(key, item);
    }
    for (const tenant of tenants) {
      await setTenantRlsContext(tx, tenant.id);
      const rows = await readPeople(tx, tenant);
      people.push(...rows);
      if (tenant.slug === PLATFORM_ORG_SLUG) continue;
      const yards = await tx.yard.findMany({
        where: { tenant_id: tenant.id }, select: { id: true, branch_id: true }, orderBy: { id: "asc" },
      });
      const legacy = await legacyProposals(tx, tenant.id, new Set(yards.map((yard) => yard.id)));
      for (const person of rows) {
        if (!person.active) continue;
        const key = `${tenant.id}:${person.id}`;
        const provided = suggestions.get(key);
        const imported = legacy.get(person.id);
        const branchProposal = person.branchId ? yards.filter((yard) => yard.branch_id === person.branchId)
          .map((yard) => `YARD:${yard.id}`).join(",") : "";
        suggestions.set(key, {
          organizacao: tenant.id, pessoa: person.id,
          proposta: provided?.proposta || imported?.proposta || (!provided && !imported ? branchProposal : ""),
          avisos: [provided?.avisos, imported?.avisos].filter(Boolean).join(" · "),
        });
      }
    }
    const listing = buildInitialAccessListing(tenants.map((org) => ({ ...org, active: true })), people);
    return { ...listing, lines: listing.lines.map((line) => {
      const proposal = suggestions.get(`${line.organizacao}:${line.pessoa}`);
      return { ...line, proposta: proposal?.proposta ?? "", avisos: [line.avisos, proposal?.avisos].filter(Boolean).join(" · ") };
    }) };
  });
}

async function listInitialAccess(db: PrismaClient, target: DatabaseTarget, outputDir: string, proposals: readonly Proposal[]) {
  const result = await collectInitialAccess(db, target, proposals);
  for (const org of result.organizations) {
    const lines = result.lines.filter((line) => line.organizacao === org.id);
    const content = [csvLine(HEADER), ...lines.map((line) => csvLine([
      line.organizacao, line.pessoa, line.perfis, line.alcance, line.recursos, line.motivo, line.proposta, line.avisos,
    ]))].join("\n") + "\n";
    await writeOutput(outputDir, `${org.id}.csv`, content);
  }
  return { organizacoes: result.organizations.length, pessoas: result.lines.length, inativas: result.inactiveCount, plataforma: result.platformPeopleCount };
}

async function insideGitWorktree(outputDir: string): Promise<boolean> {
  let candidate = resolve(outputDir);
  for (;;) {
    try {
      candidate = await realpath(candidate);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(candidate);
      if (parent === candidate) throw error;
      candidate = parent;
    }
  }
  for (let directory = candidate;; directory = dirname(directory)) {
    try {
      await lstat(join(directory, ".git"));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (dirname(directory) === directory) return false;
  }
}

async function writeOutput(directory: string, name: string, content: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, name), content, { flag: "wx", mode: 0o600 });
}

export async function renderInitialAccess(db: PrismaClient, target: DatabaseTarget, bytes: Buffer) {
  const digest = digestOf(bytes);
  const decisions = parseApprovedFile(bytes, target.organizacaoEsperada, digest);
  const raw = readCsv(bytes).slice(1);
  return readSnapshot(db, target, async (tx, org) => {
    await setTenantRlsContext(tx, org.id);
    const people = new Map((await readPeople(tx, org)).filter((person) => person.active).map((person) => [person.id, person]));
    const resources = await resourcesForTenant(tx, org.id);
    const names = resourceNamesForTenant(resources);
    const sections = { RESTRITO: [], ORGANIZACAO: [], SEM_PATIO: [], "": [] } as Record<string, unknown[]>;
    const resolveAuthorization = createPersistentAuthorizationResolver({ transaction: tx });
    const now = new Date();
    const orgWide = decisions.some((decision) => decision.reach === "ORGANIZACAO");
    for (const [index, decision] of decisions.entries()) {
      const person = people.get(decision.personId);
      if (!person) throw new Error("pessoa_nao_listada");
      if (!Object.hasOwn(sections, decision.reach)) throw new Error("alcance_invalido");
      const resourceNames = resolveResourceNames(decision, names);
      const branchYards = decision.resources.flatMap((resource) => resource.startsWith("BRANCH:")
        ? resources.yards.filter((yard) => yard.branch_id === resource.slice(7)).map((yard) => yard.name) : []);
      const wouldSeeTeam = resources.teams.some((team) => team.is_active &&
        (decision.reach === "ORGANIZACAO" || decision.resources.includes(`TEAM:${team.id}`)));
      const permissions = decision.reach === "" ? [] :
        (await resolveAuthorization({ userId: person.id, tenantId: org.id })).permissions;
      const needsTeams = !wouldSeeTeam && permissions.includes("work_orders:assign");
      const areas = conferInitialAccessAreas({
        people: [{ id: person.id, active: decision.reach !== "", wholeOrganization: decision.reach === "ORGANIZACAO", permissions }],
        approvedIds: [person.id], areas: YARD_AREAS, telemetryEnabled: false, inheritedLocationKeys: [], grants: [], now,
      });
      sections[decision.reach].push({
        pessoa: person.name, perfis: person.profiles, recursos: [...resourceNames, ...branchYards],
        motivo: decision.reason, proposta: raw[index][6].split(",").map((item) => names.get(item) ?? item).join(","),
        "fica sem": [...new Set(areas.closed.map(({ area }) => area))],
        "pode ver a mais": [...new Set(areas.open.map(({ area }) => area))],
        avisos: [raw[index][7], person.hasBranch ? "tem filial no cadastro" : "",
          person.profiles.includes(TENANT_ADMIN_ROLE) && decision.reach === "RESTRITO" ? "administrador restrito" : "",
          needsTeams ? "aloca OS e não vê nenhuma equipe" : "",
          !orgWide ? "nenhuma pessoa da organização tem alcance da empresa inteira na lista" : "",
        ].filter(Boolean),
      });
    }
    return {
      "Vê estes pátios": sections.RESTRITO, "Vê a empresa inteira": sections.ORGANIZACAO,
      "Fica sem pátio nenhum": sections.SEM_PATIO, "Sem decisão ainda": sections[""], "SHA-256": digest,
    };
  });
}

async function showInitialAccess(db: PrismaClient, target: DatabaseTarget, bytes: Buffer, outputDir: string) {
  const groups = await renderInitialAccess(db, target, bytes);
  if (await insideGitWorktree(outputDir)) throw namesInsideRepository();
  await writeOutput(outputDir, `leitura-${target.organizacaoEsperada}.json`, JSON.stringify(groups, null, 2) + "\n");
}

function namesInsideRepository() { return new Error("nomes_dentro_do_repositorio"); }

const FLAGS = new Set(["--listar", "--mostrar", "--gravar", "--conferir", "--administradores-sem-alcance"]);
const VALUES = new Set(["--banco", "--organizacao-esperada", "--saida", "--propostas", "--arquivo", "--resumo", "--operador", "--autorizacao", "--desfazer", "--organizacao"]);

function parseArgs(argv: readonly string[]) {
  const args = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!FLAGS.has(key) && !VALUES.has(key)) throw new Error("argumento_desconhecido");
    const value = FLAGS.has(key) ? "" : argv[++i];
    if (value === undefined || (VALUES.has(key) && (!value.trim() || value.startsWith("--")))) throw new Error("valor_ausente");
    const previous = args.get(key) ?? [];
    if (previous.length && key !== "--arquivo" && key !== "--resumo") throw new Error("argumento_duplicado");
    args.set(key, [...previous, value]);
  }
  return args;
}

async function main(argv: readonly string[]) {
  const args = parseArgs(argv);
  const value = (key: string) => {
    const values = args.get(key);
    if (values?.length !== 1) throw new Error(`argumento_obrigatorio:${key}`);
    return values[0];
  };
  const modes = ["--listar", "--mostrar", "--conferir", "--desfazer"].filter((flag) => args.has(flag));
  const mode = modes[0] ?? "--arquivo";
  if (modes.length > 1) throw new Error("informe_um_modo");
  const allowedByMode: Record<string, string[]> = {
    "--listar": ["--saida", "--propostas"],
    "--mostrar": ["--arquivo", "--saida"],
    "--conferir": args.has("--administradores-sem-alcance") ? ["--administradores-sem-alcance"] : ["--arquivo", "--resumo"],
    "--desfazer": ["--organizacao", "--operador"],
    "--arquivo": args.has("--gravar") ? ["--gravar", "--arquivo", "--resumo", "--operador", "--autorizacao"] : ["--arquivo"],
  };
  const allowed = [mode, "--banco", "--organizacao-esperada", ...allowedByMode[mode]];
  if ([...args.keys()].some((key) => !allowed.includes(key))) throw new Error("argumento_incompativel");
  const target = { banco: value("--banco"), organizacaoEsperada: value("--organizacao-esperada") };
  if (mode === "--mostrar" && await insideGitWorktree(value("--saida"))) throw namesInsideRepository();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_obrigatorio");
  const db = createPrismaClient(url);
  try {
    if (mode === "--listar") {
      const proposals = args.has("--propostas") ? parseProposals(await readFile(value("--propostas"))) : [];
      console.log(JSON.stringify(await listInitialAccess(db, target, value("--saida"), proposals)));
    } else if (mode === "--mostrar") {
      await showInitialAccess(db, target, await readFile(value("--arquivo")), value("--saida"));
    } else if (mode === "--conferir") {
      if (args.has("--administradores-sem-alcance")) {
        const summary = await conferRecordedAdminAccess(db, target);
        console.log(JSON.stringify(summary));
        return summary.code;
      }
      const paths = args.get("--arquivo") ?? [], digests = args.get("--resumo") ?? [];
      if (paths.length !== digests.length) throw new Error("pares_arquivo_resumo_obrigatorios");
      const files = await Promise.all(paths.map(async (path, i) => {
        const bytes = await readFile(path);
        const tenantId = readCsv(bytes)[1]?.[0] ?? basename(path, ".csv");
        return { bytes, tenantId, resumo: digests[i] };
      }));
      const summary = await conferInitialAccess(db, target, files);
      console.log(JSON.stringify(summary));
      return summary.code;
    } else if (mode === "--desfazer") {
      console.log(JSON.stringify(await undoInitialBatch(db, target, { tenantId: value("--organizacao"), operatorId: value("--operador"), batchId: value("--desfazer") })));
    } else {
      const approval = args.has("--gravar") ? { operatorId: value("--operador"), authorization: value("--autorizacao") } : undefined;
      const bytes = await readFile(value("--arquivo"));
      const file = { tenantId: target.organizacaoEsperada, bytes, resumo: approval ? value("--resumo") : digestOf(bytes) };
      console.log(JSON.stringify(await processInitialFile(db, target, file, approval)));
    }
    return 0;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((status) => { process.exitCode = status; }).catch((error: unknown) => {
    // Mensagens de Prisma, do sistema de arquivos e do CSV podem conter nomes ou caminhos sensíveis.
    const message = error instanceof Error ? error.message : "";
    console.error(/^[a-z0-9_]+(?::[a-z0-9_,\-]+)?$/.test(message) ? message :
      error instanceof Error && "code" in error && typeof error.code === "string" && /^[a-z_]+$/.test(error.code)
        ? error.code : error instanceof Error && "reason" in error && error.reason === "last_org_wide_admin"
          ? error.reason : "acessos_iniciais_nao_mediu");
    process.exitCode = 2;
  });
}
