import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { conferInitialAccessAreas, type AreaConferenceInput, type ConferenceGrant } from "../src/modules/core-saas/access-scope/initial-access-areas.js";
import { LOCATION_SCREEN_KEYS, PLATFORM_ONLY_SCREEN_KEYS } from "../src/modules/core-saas/permissions/fleet-grant-authority.js";
import { YARD_AREAS, type YardArea } from "../src/modules/navigation/yard-areas.js";

const now = new Date("2026-12-27T12:00:00Z");
const area = (kind: YardArea["class"], reach: string[], name: string): YardArea => ({ method: "GET", pattern: "/", area: name, class: kind, owner: "bloco", reach, evidence: null });
const base = (): AreaConferenceInput => ({ people: [{ id: "p1", active: true, wholeOrganization: false, permissions: ["read"] }], approvedIds: ["p1"], areas: [], telemetryEnabled: false, inheritedLocationKeys: [], grants: [], now });
const grant = (permission: string): ConferenceGrant => ({ personId: "p1", permission, effect: "allow", fromPlatform: false, startsAt: now, expiresAt: null, revokedAt: null });

test("T-29 áreas abertas barram, fechadas avisam e alcance integral não acusa", () => {
  const input = base();
  input.areas = [area("ABERTA", ["other", "read"], "aberta"), area("ABERTA", ["other", "read"], "aberta"), area("FECHADA", ["*"], "fechada"), area("ABERTA", ["other"], "inacessível")];
  const result = conferInitialAccessAreas(input);
  assert.equal(result.code, 1);
  assert.deepEqual(result.open, [{ personId: "p1", area: "aberta", owner: "bloco" }]);
  assert.deepEqual(result.closed, [{ personId: "p1", area: "fechada", owner: "bloco" }]);
  input.areas = [area("FECHADA", ["*"], "fechada")];
  assert.equal(conferInitialAccessAreas(input).code, 0);
  input.people = [{ id: "p1", active: true, wholeOrganization: true, permissions: ["read"] }];
  input.areas = [area("ABERTA", ["*"], "aberta")];
  assert.deepEqual(conferInitialAccessAreas(input).open, []);
});

test("T-29 anexos genéricos exigem as permissões do tipo na conferência", () => {
  const input = base();
  const attachments = YARD_AREAS.filter((entry) => entry.area === "anexos");
  assert.ok(attachments.length > 0);
  assert.ok(attachments.every((entry) => entry.class === "SEPARA"));
  // Simula área aberta com as combinações reais de permissões por tipo.
  input.areas = attachments.map((entry) => ({ ...entry, class: "ABERTA" as const }));
  const person = input.people![0]!;
  for (const permissions of [["financial_entries:read"], ["damages:read"], ["screen:fleet.damages"]]) {
    input.people = [{ ...person, permissions }];
    assert.deepEqual(conferInitialAccessAreas(input).open, []);
  }
  input.people = [{ ...person, permissions: ["damages:read", "screen:fleet.damages"] }];
  assert.deepEqual(conferInitialAccessAreas(input).open.map((finding) => finding.area), ["anexos"]);
});

test("T-30 pessoa ativa fora da lista barra", () => {
  const input = base(); input.approvedIds = [];
  assert.deepEqual(conferInitialAccessAreas(input).unlisted, ["p1"]);
  assert.equal(conferInitialAccessAreas(input).code, 1);
  input.people = [{ id: "p1", active: false, wholeOrganization: false, permissions: null }];
  assert.equal(conferInitialAccessAreas(input).code, 0);
});

test("T-31 telemetria ligada sem a trava da localização barra a subida", () => {
  for (const enabled of [false, true]) for (const keys of [[], [LOCATION_SCREEN_KEYS[0]], [LOCATION_SCREEN_KEYS[1]], [...LOCATION_SCREEN_KEYS]]) {
    const input = base(); input.telemetryEnabled = enabled; input.inheritedLocationKeys = keys;
    assert.equal(conferInitialAccessAreas(input).code, enabled && keys.length ? 1 : 0);
  }
});

test("T-32 liberação organizacional vigente das doze telas barra", () => {
  assert.equal(PLATFORM_ONLY_SCREEN_KEYS.length, 12); // D-DONO-0101: a tela de cotações entra na trava da concessão nominal
  for (const key of PLATFORM_ONLY_SCREEN_KEYS) {
    const input = base(); input.grants = [grant(key)];
    assert.deepEqual(conferInitialAccessAreas(input).stale, [{ personId: "p1", permission: key }]);
    assert.equal(conferInitialAccessAreas(input).code, 1);
    for (const change of [{ effect: "deny" as const }, { fromPlatform: true }, { revokedAt: now }, { expiresAt: now }, { startsAt: new Date(now.getTime() + 1) }]) {
      input.grants = [{ ...grant(key), ...change }]; assert.equal(conferInitialAccessAreas(input).code, 0);
    }
  }
});

test("leitura indisponível prevalece com código 2", () => {
  for (const change of [{ approvedIds: null }, { people: null }, { areas: null }, { telemetryEnabled: null }, { inheritedLocationKeys: null }, { grants: null }, { people: [{ id: "p1", active: true, wholeOrganization: false, permissions: null }] }]) {
    assert.equal(conferInitialAccessAreas({ ...base(), ...change }).code, 2);
  }
});

test("T-31 conferência da ferramenta barra somente a organização com telemetria e chave herdada", async () => {
  const { conferInitialAccess } = await import("../scripts/acessos-iniciais.js");
  const organizations = [
    { id: "org-a", slug: "org-a", status: "active" },
    { id: "org-b", slug: "org-b", status: "active" },
  ];
  let modules: string[] = ["telemetry"];
  let keys: readonly string[] = LOCATION_SCREEN_KEYS;
  const tx = {
    $queryRaw: async () => [{ banco: "teste" }],
    $executeRaw: async () => 0,
    tenant: {
      findFirst: async () => organizations[0],
      findMany: async () => organizations,
      findUnique: async ({ where }: { where: { id: string } }) =>
        ({ modules: where.id === "org-b" ? modules : [] }),
    },
    user: { findMany: async () => [] },
    userAccessScope: { findMany: async () => [] },
    userRoleAssignment: { findMany: async () => [] },
    rolePermission: {
      findMany: async ({ where }: { where: Prisma.RolePermissionWhereInput }) => {
        assert.deepEqual(where, {
          role: { OR: [{ tenant_id: "org-b" }, { tenant_id: null }] },
          permission: { key: { in: [...LOCATION_SCREEN_KEYS] } },
        });
        return keys.map((key) => ({ permission: { key } }));
      },
    },
    userPermissionGrant: { findMany: async () => [] },
  };
  const db = { $transaction: async (read: (client: typeof tx) => Promise<unknown>) => read(tx) };
  const confer = () => conferInitialAccess(db as unknown as PrismaClient,
    { banco: "teste", organizacaoEsperada: "org-a" }, []);

  for (const inherited of [LOCATION_SCREEN_KEYS, [LOCATION_SCREEN_KEYS[0]], [LOCATION_SCREEN_KEYS[1]], []]) {
    keys = inherited;
    const result = await confer();
    assert.equal(result.code, inherited.length ? 1 : 0);
    assert.deepEqual(result.telemetryBlockedOrganizations, inherited.length ? ["org-b"] : []);
    assert.equal(result.telemetryWarning, inherited.length ? "a localização abriria sem liberação" : undefined);
  }
  modules = [];
  keys = LOCATION_SCREEN_KEYS;
  assert.equal((await confer()).code, 0);
});

test("T-29-TX conferência e visualização leem permissões no snapshot já aberto", async (t) => {
  // Os repositórios inicializam um cliente padrão no import, mas o CLI usa apenas o snapshot abaixo.
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = "postgresql://unused@127.0.0.1:1/unused";
    t.after(() => { delete process.env.DATABASE_URL; });
  }
  const { conferInitialAccess, renderInitialAccess } = await import("../scripts/acessos-iniciais.js");
  const org = { id: "org-a", slug: "org-a", status: "active" };
  const person = { id: "p1", name: "Pessoa de teste", status: "active", branch_id: null };
  const target = { banco: "teste", organizacaoEsperada: org.id };
  const statusReads: Prisma.UserWhereInput[] = [];
  let snapshots = 0;
  const tx = {
    $transaction: async () => {
      throw new Error("o cliente do snapshot recebeu uma segunda transação");
    },
    $queryRaw: async () => [{ banco: "teste" }],
    $executeRaw: async () => 0,
    tenant: {
      findFirst: async () => org,
      findMany: async () => [org],
      findUnique: async () => ({ modules: [] }),
    },
    user: {
      findMany: async () => [person],
      findFirst: async ({ where, select }: { where: Prisma.UserWhereInput; select: Prisma.UserSelect }) => {
        if (select.status) statusReads.push(where);
        return { status: person.status, branch_id: person.branch_id, local_auth_credentials: [] };
      },
    },
    userAccessScope: { findMany: async () => [] },
    userRoleAssignment: { findMany: async () => [], count: async () => 0 },
    userPermissionGrant: { findMany: async () => [] },
    yard: { findMany: async () => [] },
    branch: { findMany: async () => [] },
    team: { findMany: async () => [] },
  };
  const db = {
    $transaction: async (read: (client: typeof tx) => Promise<unknown>) => {
      snapshots += 1;
      return read(tx);
    },
  } as unknown as PrismaClient;
  const bytes = Buffer.from([
    "organizacao;pessoa;perfis;alcance;recursos;motivo;proposta;avisos",
    "org-a;p1;;SEM_PATIO;;Decisão aprovada;;",
  ].join("\n"));

  const conference = await conferInitialAccess(db, target, []);
  assert.deepEqual(conference.divergentPeople, [person.id]);
  const preview = await renderInitialAccess(db, target, bytes);
  assert.equal(preview["Fica sem pátio nenhum"].length, 1);
  assert.equal(snapshots, 2);
  assert.deepEqual(statusReads, [
    { id: person.id, tenant_id: org.id },
    { id: person.id, tenant_id: org.id },
  ]);
});
