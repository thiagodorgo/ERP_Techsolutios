// B-SEG-PERM-NOVA-BLOQUEADA (F1, plano R7 + EMENDA R5) — chave nova nasce bloqueada para os três
// administradores (decisoes-dono.md:1144(5)); a herança só passa a chave da baseline do marco ou a chave
// com aprovação nominal (ADMIN_EXPLICIT_GRANTS). Provas sem banco:
//   T-R7-MONO   P1 (adições de perfil nominais de 01/01) e P2 (ungated − gated = ADMIN_POST_MARK_WITHDRAWN) nos três papéis;
//   T-R7-CLASS  P3 (catraca), P4 (grant vivo), P5 (tenant_admin sem platform:*);
//   T-R7-BORN   efetivo do resolvedor persistente para 6 atores, com allow individual de todas as chaves;
//   T-R7-SCREEN a derivação de tela não reabre born-block nem chave pós-marco sem aprovação;
//   T-403-REV   rota real POST /financial-entries/:id/reverse: 403 em super/platform, passa em tenant/finance.
// Os testes afirmam propriedades de conjunto, nunca tamanhos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { ADMIN_INHERITANCE_BASELINE } from "../src/modules/core-saas/permissions/admin-inheritance.baseline.js";
import {
  ADMIN_EXPLICIT_GRANTS,
  ADMIN_POST_MARK_WITHDRAWN,
  ADMIN_ROLE_PERMISSIONS_UNGATED,
  M01_ADMIN_BORN_BLOCKED,
  PERMISSION_CATALOG,
  PRESENTATION_ADMIN_BORN_BLOCKED,
  ROLE_PERMISSIONS,
  isAdminPermissionAllowedForRole,
  type AdminRole,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { createFinancialEntryRouter } from "../src/modules/financial-entries/financial-entry.routes.js";
import { SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";

const ADMINS: readonly AdminRole[] = ["super_admin", "platform_admin", "tenant_admin"];
const REVERSE = "financial_entries:reverse";
const MEDIA = "legacy_import:media_upload";
const M01 = [...M01_ADMIN_BORN_BLOCKED] as string[];
const PRESENTATION = [...PRESENTATION_ADMIN_BORN_BLOCKED] as string[];
const BASELINE = new Set<string>(ADMIN_INHERITANCE_BASELINE);
const CATALOG = new Set<string>(PERMISSION_CATALOG as readonly string[]);
const POST_MARK = [...CATALOG].filter((key) => !BASELINE.has(key)).sort();

const ungated = (role: AdminRole): Set<string> => new Set(ADMIN_ROLE_PERMISSIONS_UNGATED[role] as readonly string[]);
const gated = (role: AdminRole): Set<string> => new Set(ROLE_PERMISSIONS[role] as readonly string[]);
const withdrawnFor = (role: AdminRole): string[] =>
  ADMIN_POST_MARK_WITHDRAWN.filter((item) => item.role === role).map((item) => item.permission as string).sort();
const hasGrant = (role: AdminRole, key: string): boolean =>
  ADMIN_EXPLICIT_GRANTS.some((grant) => grant.permission === key && grant.roles.includes(role));

// Oráculo literal, independente da montagem do catálogo: D-DONO-0101-VIATURAS-E-COMPRAS-NO-PERFIL,
// COTACAO-QUEM-PEDE-E-APROVA e FROTA-TABELA-APROVADA. ROLE_PERMISSIONS inclui os padrões
// de perfil depois do filtro; ADMIN_ROLE_PERMISSIONS_UNGATED é a fonte anterior a eles.
const PROFILE_ADDITIONS: Record<AdminRole, readonly string[]> = {
  super_admin: [],
  platform_admin: [],
  tenant_admin: [
    "screen:fleet.purchase-quotes", "purchase_quotes:read", "purchase_quotes:create",
    "purchase_quotes:share", "purchase_quotes:approve", "screen:registry.vehicles",
    "screen:fleet.fuel", "screen:fleet.maintenance", "maintenance_orders:workshop",
    "screen:fleet.purchase-orders", "purchase_orders:update", "purchase_orders:receive",
    "screen:fleet.fines", "screen:fleet.insurance", "screen:fleet.damages",
    "screen:fleet.statement", "screen:fleet.statementDetail", "screen:telemetry.quilometragem",
    "screen:telemetry.rastreamento", "suppliers:workshop",
  ],
};

function assertAdminInheritance(role: AdminRole, u: Set<string>, g: Set<string>) {
  assert.deepEqual([...g].filter((key) => !u.has(key)).sort(), [...PROFILE_ADDITIONS[role]].sort(),
    `P1 ${role}: só acrescenta as chaves nominais do perfil aprovado`);
  assert.deepEqual([...u].filter((key) => !g.has(key)).sort(), withdrawnFor(role), `P2 ${role}: só retira o nominal`);
}

test("T-R7-MONO: P1 adições nominais do perfil e P2 retiradas nominais, nos três administradores", () => {
  for (const role of ADMINS) assertAdminInheritance(role, ungated(role), gated(role));
  // Instantâneo do desenho (decisoes-dono.md:1206): reverse sai de super/platform e fica no tenant_admin.
  assert.equal(gated("super_admin").has(REVERSE), false);
  assert.equal(gated("platform_admin").has(REVERSE), false);
  assert.equal(gated("tenant_admin").has(REVERSE), true);
  assert.equal((ROLE_PERMISSIONS.finance as readonly string[]).includes(REVERSE), true);
});

test("T-R7-MONO: mutações de concessão extra, perfil incompleto e retirada indevida são detectadas", () => {
  for (const role of ADMINS) {
    const extra = gated(role);
    extra.add("platform:unapproved");
    assert.throws(() => assertAdminInheritance(role, ungated(role), extra), /P1/);
    const missing = gated(role);
    missing.delete("dashboard:read");
    assert.ok(ungated(role).has("dashboard:read"));
    assert.throws(() => assertAdminInheritance(role, ungated(role), missing), /P2/);
  }
  const missingQuote = gated("tenant_admin");
  missingQuote.delete("screen:fleet.purchase-quotes");
  assert.throws(() => assertAdminInheritance("tenant_admin", ungated("tenant_admin"), missingQuote), /P1/);
});

test("T-R7-CLASS: P3 catraca, P4 grant vivo, P5 tenant_admin sem platform:*", () => {
  console.log(`# post_mark=${POST_MARK.length}`);
  for (const role of ADMINS) {
    const u = ungated(role);
    const withdrawn = new Set(withdrawnFor(role));
    for (const key of POST_MARK) {
      if (!u.has(key)) continue;
      assert.ok(
        hasGrant(role, key) || withdrawn.has(key),
        `P3: chave pós-marco ${key} herdada por ${role} sem aprovação nominal nem retirada`,
      );
    }
  }
  for (const grant of ADMIN_EXPLICIT_GRANTS) {
    if (!CATALOG.has(grant.permission)) continue;
    for (const role of grant.roles) {
      assert.equal(gated(role).has(grant.permission), true, `P4: grant ${grant.permission} não chega a ${role}`);
      assert.equal(isAdminPermissionAllowedForRole(role, grant.permission as Permission), true);
    }
  }
  assert.deepEqual([...gated("tenant_admin")].filter((key) => key.startsWith("platform:")), [], "P5");
});

test("T-R7-CLASS: as ações antigas não substituem a concessão nominal de cada tela financeira", () => {
  const grants = ADMIN_EXPLICIT_GRANTS as Array<(typeof ADMIN_EXPLICIT_GRANTS)[number]>;
  for (const permission of ["screen:reports.financialTitles", "screen:reports.monthlyAuthority"] as const) {
    const index = grants.findIndex((grant) => grant.permission === permission);
    const grant = grants[index];
    assert.ok(grant, permission);
    grants.splice(index, 1);
    try {
      for (const role of ADMINS) {
        assert.equal(isAdminPermissionAllowedForRole(role, "reports:read"), true);
        assert.equal(isAdminPermissionAllowedForRole(role, "reports:money:read"), true);
        assert.equal(isAdminPermissionAllowedForRole(role, permission), false, `${role} · ${permission}`);
      }
    } finally {
      grants.splice(index, 0, grant);
    }
  }
});

type Grant = { effect: "allow" | "deny"; key: string };
function persistent(roleKeys: readonly string[], grants: readonly Grant[] = [], modules?: readonly string[]) {
  const rows = roleKeys.map((key) => ({ role: { id: `role-${key}`, key } }));
  // O banco ainda guarda a herança SEM filtro (linhas antigas): é o que o portão de fonte precisa barrar.
  const dbRows = (key: string): readonly string[] =>
    (ADMINS as readonly string[]).includes(key)
      ? (ADMIN_ROLE_PERMISSIONS_UNGATED[key as AdminRole] as readonly string[])
      : ((ROLE_PERMISSIONS[key as Role] ?? []) as readonly string[]);
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => rows },
    { listPermissionsByRoleId: async (id: string) => dbRows(id.slice("role-".length)).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    {
      listByUserForTenant: async () =>
        grants.map((grant) => ({
          effect: grant.effect,
          starts_at: new Date("2026-01-01T00:00:00.000Z"),
          expires_at: null,
          revoked_at: null,
          permission: { key: grant.key },
        })),
    },
    () => new Date("2026-12-20T12:00:00.000Z"),
    modules ? async () => [...modules] : undefined,
  );
}
const resolve = (service: PersistentAuthorizationService) =>
  service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });

const BORN_KEYS = [...PRESENTATION, MEDIA, ...M01, REVERSE];
const ACTORS: ReadonlyArray<{ label: string; roles: readonly string[] }> = [
  { label: "super_admin", roles: ["super_admin"] },
  { label: "platform_admin", roles: ["platform_admin"] },
  { label: "tenant_admin", roles: ["tenant_admin"] },
  { label: "super_admin+tenant_admin", roles: ["super_admin", "tenant_admin"] },
  { label: "tenant_admin+manager", roles: ["tenant_admin", "manager"] },
  { label: "super_admin+finance", roles: ["super_admin", "finance"] },
];
// Tabela literal de R7.6 (T-R7-BORN), na ordem de ACTORS.
const EXPECTED: Record<string, readonly boolean[]> = {
  presentation: [false, false, true, false, true, false],
  media: [false, false, true, false, true, false],
  m01: [false, false, false, false, false, false],
  reverse: [false, false, true, true, true, true],
};

test("T-R7-BORN: efetivo de 6 atores com allow individual de todas as chaves dos born-blocks e de reverse", async () => {
  const allows = BORN_KEYS.map((key) => ({ effect: "allow" as const, key }));
  for (const [index, actor] of ACTORS.entries()) {
    const effective = new Set((await resolve(persistent(actor.roles, allows))).permissions as readonly string[]);
    for (const key of PRESENTATION) assert.equal(effective.has(key), EXPECTED.presentation[index], `${actor.label} ${key}`);
    assert.equal(effective.has(MEDIA), EXPECTED.media[index], `${actor.label} ${MEDIA}`);
    for (const key of M01) assert.equal(effective.has(key), EXPECTED.m01[index], `${actor.label} ${key}`);
    assert.equal(effective.has(REVERSE), EXPECTED.reverse[index], `${actor.label} ${REVERSE}`);
  }
});

test("T-R7-SCREEN: com todos os módulos ativos, super/platform não recebem born-block nem pós-marco sem aprovação", async () => {
  const allModules = [...new Set(SCREEN_ACCESS_CATALOG.flatMap((entry) => entry.modules))];
  assert.ok(allModules.length > 0);
  for (const role of ["super_admin", "platform_admin"] as const) {
    const effective = (await resolve(persistent([role], [], allModules))).permissions as readonly string[];
    const forbidden = new Set<string>([
      ...PRESENTATION,
      MEDIA,
      ...M01,
      ...POST_MARK.filter((key) => !isAdminPermissionAllowedForRole(role, key as Permission)),
    ]);
    assert.deepEqual(effective.filter((key) => forbidden.has(key)).sort(), [], `${role}: vazamento por derivação de tela`);
  }
});

test("T-R7-BORN (E6): allow individual de reverse não reabre a chave para super/platform; a linha segue gravada", async () => {
  for (const role of ["super_admin", "platform_admin"] as const) {
    const result = await resolve(persistent([role], [{ effect: "allow", key: REVERSE }]));
    assert.equal((result.permissions as readonly string[]).includes(REVERSE), false, `${role} + allow reverse`);
    assert.deepEqual(result.deniedPermissions, [], "o allow não vira negação");
  }
  // O mesmo allow vale para quem não tem papel admin.
  const manager = await resolve(persistent(["manager"], [{ effect: "allow", key: REVERSE }]));
  assert.equal((manager.permissions as readonly string[]).includes(REVERSE), true);
});

// ---------- T-403-REV na rota real (camada memória; a camada persistente fica no -db) ----------
let serviceCalls = 0;
const stubService = {
  reverse: async () => {
    serviceCalls += 1;
    const error = new Error("stub: lançamento inexistente") as Error & { statusCode: number };
    error.statusCode = 404;
    throw error;
  },
};
const app = express();
app.use(express.json());
app.use("/api/v1", createFinancialEntryRouter(async () => stubService as never));
const server = app.listen(0, "127.0.0.1");
const listening = new Promise<void>((resolveListening) => server.once("listening", () => resolveListening()));
after(async () => {
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
});

async function reverseAs(role: string): Promise<{ status: number; body: unknown }> {
  await listening;
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/financial-entries/${randomUUID()}/reverse`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tenant-id": randomUUID(), "x-user-id": randomUUID(), "x-role": role },
    body: "{}",
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

test("T-403-REV: rota real — super/platform 403 sem chamar o serviço; tenant_admin e finance passam do portão", async () => {
  for (const role of ["super_admin", "platform_admin"]) {
    const before = serviceCalls;
    const reply = await reverseAs(role);
    assert.equal(reply.status, 403, `${role}: ${JSON.stringify(reply.body)}`);
    assert.equal(serviceCalls, before, `${role}: o handler não é chamado no 403`);
  }
  for (const role of ["tenant_admin", "finance"]) {
    const before = serviceCalls;
    const reply = await reverseAs(role);
    assert.notEqual(reply.status, 403, `${role}: ${JSON.stringify(reply.body)}`);
    assert.equal(serviceCalls, before + 1, `${role}: o serviço é chamado`);
  }
});
