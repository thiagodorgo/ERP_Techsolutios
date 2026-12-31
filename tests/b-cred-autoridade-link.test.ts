import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { hashOpaqueValue } from "../src/modules/auth/services/account-security.crypto.js";
import type { AuthorityAccessLinkMessage } from "../src/modules/authority/authority-access-link.delivery.js";
import { InMemoryAuthorityAccessLinkRepository } from "../src/modules/authority/authority-access-link.repository.js";
import { AuthorityAccessLinkService, AUTHORITY_ACCESS_LINK_TTL_MS } from "../src/modules/authority/authority-access-link.service.js";
import { InMemoryAuthorityCredentialRepository, PrismaAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { createAuthorityCredentialRouter } from "../src/modules/authority/authority-credential.routes.js";
import { AuthorityCredentialService } from "../src/modules/authority/authority-credential.service.js";
import { AuthorityCredentialError } from "../src/modules/authority/authority-credential.types.js";
import { InMemoryAuthorityUnitRepository, PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import type { AuthorityUnit, AuthorityUnitKind } from "../src/modules/authority/authority-unit.types.js";

const FAST = { N: 2 ** 10, r: 8, p: 1, keylen: 32 };
const UNIT_PERMISSIONS = ["authority_units:create", "authority_units:update"];

type Options = {
  readonly scopes?: Array<{ scope_type: string; yard_id?: string }>;
  readonly yards?: Record<string, "active" | "inactive">;
  readonly mail?: { readonly fails?: boolean; readonly limited?: boolean } | "off";
  readonly portalUrl?: string;
};

function harness(options: Options = {}) {
  const units = new InMemoryAuthorityUnitRepository();
  const { yards } = options;
  const repository = new InMemoryAuthorityCredentialRepository({ units, ...(yards ? { yardState: (_tenant, yardId) => yards[yardId] } : {}) });
  const outbox: AuthorityAccessLinkMessage[] = [];
  const mail = options.mail ?? "off";
  const service = new AuthorityCredentialService(repository, FAST, units, {
    scopeReader: { listByUserForTenant: async () => options.scopes ?? [{ scope_type: "ORGANIZATION" }] },
    accessLinks: new AuthorityAccessLinkService({
      links: new InMemoryAuthorityAccessLinkRepository(repository),
      delivery: {
        isAvailable: () => mail !== "off",
        admit: () => mail === "off" || !mail.limited,
        send: async (message) => {
          if (mail !== "off" && mail.fails) throw new Error(`falha do transporte: ${message.text}`);
          outbox.push(message);
        },
      },
      portalUrl: "portalUrl" in options ? options.portalUrl : "https://portal.example.com/",
    }),
  });
  const actor = { tenantId: randomUUID(), userId: randomUUID(), permissions: UNIT_PERMISSIONS };
  const counts = async () => ({
    credentials: (await repository.list(actor.tenantId)).length,
    units: (await units.list(actor.tenantId)).length,
    links: repository.accessLinks.length,
  });
  const unit = (kind: AuthorityUnitKind, name: string, parent: AuthorityUnit | null, defaultYardId: string | null) =>
    units.create({ tenantId: actor.tenantId, kind, name, parentUnitId: parent?.id ?? null, defaultYardId, createdBy: null });
  return { units, repository, service, actor, outbox, counts, unit };
}

const body = (overrides: Record<string, unknown> = {}) => ({
  authority_name: "Polícia Militar",
  authority_unit_name: "1º Batalhão",
  yard_id: randomUUID(),
  agent_phone: "(11) 98888-7777",
  agent_email: " Agente@Example.com ",
  username: `agente.${randomUUID().slice(0, 8)}`,
  ...overrides,
});

const failsWith = (status: number, reason: string) => (error: unknown) => {
  assert.ok(error instanceof AuthorityCredentialError, String(error));
  assert.deepEqual([error.statusCode, error.reason], [status, reason]);
  return true;
};

// O roteador de verdade, com o serviço do teste: a resposta HTTP é a que o console recebe.
async function withConsole(service: AuthorityCredentialService, actor: { tenantId: string; userId: string }, run: (call: (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use(attachAuthenticatedActor());
  app.use("/api/v1", createAuthorityCredentialRouter(async () => service));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(async (method, path, payload) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/authority-credentials${path}`, {
        method,
        headers: { "content-type": "application/json", "x-tenant-id": actor.tenantId, "x-user-id": actor.userId, "x-roles": "tenant_admin" },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      return { status: response.status, text: await response.text() };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("CRED-LINK-01 cadastro exige órgão, unidade, pátio, telefone e e-mail; inválidos dão 400 sem gravar", async () => {
  const h = harness({ mail: {} });
  const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
    [{ authority_name: undefined }, "authority_name_required"],
    [{ authority_name: " " }, "authority_name_invalid"],
    [{ authority_unit_name: undefined }, "authority_unit_name_required"],
    [{ authority_unit_name: "  " }, "authority_unit_name_required"],
    [{ authority_unit_name: "x" }, "authority_unit_name_invalid"],
    [{ yard_id: undefined }, "yard_id_required"],
    [{ yard_id: "patio-1" }, "yard_id_invalid"],
    [{ agent_phone: undefined }, "agent_phone_required"],
    [{ agent_phone: "123" }, "agent_phone_invalid"],
    [{ agent_email: undefined }, "agent_email_required"],
    [{ agent_email: "" }, "agent_email_required"],
    [{ agent_email: "agente@semponto" }, "agent_email_invalid"],
  ];
  for (const [override, reason] of cases) {
    await assert.rejects(h.service.create(h.actor, body(override)), failsWith(400, reason), reason);
  }
  assert.deepEqual(await h.counts(), { credentials: 0, units: 0, links: 0 });
  assert.equal(h.outbox.length, 0);

  const { credential } = await h.service.create(h.actor, body());
  assert.equal(credential.agentPhone, "+5511988887777");
  assert.equal(credential.agentEmail, "agente@example.com");
});

test("CRED-LINK-02 cadastro recusa senha no corpo e a resposta não traz senha", async () => {
  const h = harness({ mail: {} });
  await assert.rejects(h.service.create(h.actor, body({ password: "senha-do-admin-1" })), failsWith(400, "password_not_allowed"));
  await assert.rejects(h.service.create(h.actor, body({ password: null })), failsWith(400, "password_not_allowed"));
  await assert.rejects(h.service.create(h.actor, body({ authority_unit_id: randomUUID() })), failsWith(400, "authority_unit_id_not_allowed"));
  assert.deepEqual(await h.counts(), { credentials: 0, units: 0, links: 0 });

  await withConsole(h.service, h.actor, async (call) => {
    const created = await call("POST", "", body());
    assert.equal(created.status, 201, created.text);
    const id = (JSON.parse(created.text) as { data: { id: string } }).data.id;
    for (const text of [created.text, (await call("POST", `/${id}/access-link`)).text, (await call("GET", "")).text]) {
      assert.doesNotMatch(text, /password"|scrypt|token|criar-senha/i);
    }
    assert.doesNotMatch(h.outbox[0]!.text.replace(/https:\S+/g, ""), /senha\s*:/i);
  });
});

test("CRED-LINK-03 pátio fora do escopo, de outra organização ou aleatório dá o mesmo 404 sem gravar", async () => {
  const mine = randomUUID();
  const outOfScope = randomUUID();
  const inactive = randomUUID();
  const yards = { [mine]: "active", [outOfScope]: "active", [inactive]: "inactive" } as const;
  const restricted = harness({ scopes: [{ scope_type: "YARD", yard_id: mine }], yards });
  const agency = await restricted.unit("ORGAO", "Polícia Militar", null, mine);
  await restricted.unit("UOP", "1º Batalhão", agency, mine);
  await restricted.unit("UOP", "Outra unidade", agency, outOfScope);
  const before = await restricted.counts();

  const errors: AuthorityCredentialError[] = [];
  const capture = (error: unknown) => {
    assert.ok(error instanceof AuthorityCredentialError, String(error));
    errors.push(error);
    return true;
  };
  await assert.rejects(restricted.service.create(restricted.actor, body({ yard_id: outOfScope })), capture);
  await assert.rejects(restricted.service.create(restricted.actor, body({ yard_id: randomUUID() })), capture);
  await assert.rejects(restricted.service.create(restricted.actor, body({ yard_id: mine, authority_unit_name: "Outra unidade" })), capture);
  // Ator de organização inteira: o alcance passa, e quem recusa o pátio alheio é a existência na organização.
  const wide = harness({ yards });
  await assert.rejects(wide.service.create(wide.actor, body({ yard_id: randomUUID() })), capture);
  assert.deepEqual(errors.map((e) => [e.statusCode, e.code, e.reason, e.message]), Array(4).fill([404, "YARD_NOT_FOUND", "yard_not_found", "Yard was not found."]));
  assert.deepEqual(await restricted.counts(), before);
  await assert.rejects(wide.service.create(wide.actor, body({ yard_id: inactive })), failsWith(422, "yard_not_available"));
  assert.deepEqual(await wide.counts(), { credentials: 0, units: 0, links: 0 });

  const { credential } = await restricted.service.create(restricted.actor, body({ yard_id: mine.toUpperCase() }));
  assert.ok(credential.authorityUnitId, "no próprio pátio o ator restrito usa a unidade que já existe");
});

// O teste -db correspondente passa pelo HTTP. Aqui, a porta de SQL deixa observável o vínculo antes de consultar pátios.
const issueCases = [
  ...(["órgão novo", "unidade nova", "padrão ausente"] as const).map((scenario) => ({
    scenario, link: "ausente", organizationWide: true, mayUpdate: true,
  })),
  ...(["órgão novo", "unidade nova"] as const).map((scenario) => ({
    scenario, link: "ausente", organizationWide: true, mayUpdate: false,
  })),
  ...["ativo", "inativo", "ausente"].flatMap((link) =>
    [true, false].flatMap((organizationWide) => [true, false].map((mayUpdate) => ({
      scenario: "unidade existente", link, organizationWide, mayUpdate,
    }))),
  ),
];

for (const { scenario, link, organizationWide, mayUpdate } of issueCases) {
  test(`J3-23/CA-27 Prisma · ${scenario} · vínculo ${link} · ORGANIZATION=${organizationWide} · update=${mayUpdate}`, async () => {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const yardId = randomUUID();
    const makeUnit = (kind: AuthorityUnitKind, name: string, parentId: string | null, yard: string | null) => ({
      id: randomUUID(), tenant_id: tenantId, kind, name, parent_unit_id: parentId, default_yard_id: yard,
      is_active: true, created_by: userId, updated_by: userId, created_at: new Date(), updated_at: new Date(),
    });
    const agency = makeUnit("ORGAO", "Polícia Militar", null, yardId);
    const legacyUnit = makeUnit("UOP", "1º Batalhão", agency.id, scenario === "unidade existente" ? yardId : null);
    const units = scenario === "órgão novo" ? [] : scenario === "unidade nova" ? [agency] : [agency, legacyUnit];
    const activeLinks = new Set(scenario === "órgão novo" ? [] : [agency.id]);
    if (link === "ativo") activeLinks.add(legacyUnit.id);
    const writes: string[] = [];
    const roleId = randomUUID();
    const txScope = organizationWide ? { scope_type: "ORGANIZATION" } : { scope_type: "YARD", yard_id: yardId };
    type LinkKeys = { tenant_id: string; unit_id: string; yard_id: string };
    const tx = {
      user: { findFirst: async () => ({ status: "active", local_auth_credentials: [] }) },
      userAccessScope: { findMany: async () => [{ id: randomUUID(), branch_id: null, ...txScope }] },
      userRoleAssignment: { findMany: async () => [{ role: { id: roleId, key: "tenant_admin" } }] },
      rolePermission: {
        findMany: async () => [...(mayUpdate ? UNIT_PERMISSIONS : [UNIT_PERMISSIONS[0]])].map((key) => ({ permission: { key } })),
      },
      userPermissionGrant: { findMany: async () => [] },
      authorityUnitYard: {
        upsert: async ({ create, where }: { create: LinkKeys; where: { tenant_id_unit_id_yard_id: LinkKeys } }) => {
          assert.equal(create.tenant_id, tenantId);
          assert.equal(create.yard_id, yardId);
          assert.deepEqual(where.tenant_id_unit_id_yard_id, { tenant_id: tenantId, unit_id: create.unit_id, yard_id: yardId });
          assert.ok(units.some((unit) => unit.id === create.unit_id));
          writes.push("vínculo");
          activeLinks.add(create.unit_id);
        },
      },
      $executeRaw: async (strings: TemplateStringsArray, ...args: unknown[]) => {
        if (strings.join("?").includes("UPDATE authority_units SET default_yard_id")) {
          assert.equal(args[3], legacyUnit.id);
          writes.push("padrão");
          legacyUnit.default_yard_id = args[0] as string;
        }
      },
      $queryRaw: async (strings: TemplateStringsArray, ...args: unknown[]) => {
        const sql = strings.join("?").trim();
        if (sql.startsWith("SELECT active FROM yards")) return [{ active: true }];
        if (sql.startsWith("SELECT * FROM authority_units")) return units;
        if (sql.startsWith("INSERT INTO authority_units")) {
          writes.push("unidade");
          const isAgency = sql.includes("'ORGAO'");
          const unit = makeUnit(isAgency ? "ORGAO" : "UOP", args[1] as string,
            isAgency ? null : args[2] as string, args[isAgency ? 2 : 3] as string);
          units.push(unit);
          return [unit];
        }
        if (sql.startsWith("SELECT default_yard_id FROM authority_units")) {
          return units.filter((unit) => unit.id === args[1] && unit.is_active);
        }
        if (sql.startsWith("SELECT unit_id FROM authority_unit_yards")) {
          assert.deepEqual(args, [tenantId, legacyUnit.id, yardId]);
          return activeLinks.has(legacyUnit.id) ? [{ unit_id: legacyUnit.id }] : [];
        }
        if (sql.startsWith("INSERT INTO authority_credentials")) {
          writes.push("credencial");
          return [{ id: randomUUID(), authority_unit_id: args[8] }];
        }
        if (sql.startsWith("SELECT y.id, y.name, u.default_yard_id")) {
          return units.filter((unit) => unit.id === args[1] && activeLinks.has(unit.id))
            .map((unit) => ({ id: yardId, name: "Pátio", default_yard_id: unit.default_yard_id }));
        }
        assert.fail(`Consulta inesperada no dublê: ${sql}`);
      },
    };
    const client = { $transaction: async (work: (executor: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaClient;
    const unitRepository = new PrismaAuthorityUnitRepository(client);
    const service = new AuthorityCredentialService(new PrismaAuthorityCredentialRepository(client), FAST, unitRepository, {
      scopeReader: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    });
    // O contexto anterior à transação é amplo. O dublê entrega o alcance e RBAC atuais ao executor.
    const issue = () => service.create({ tenantId, userId, permissions: UNIT_PERMISSIONS }, body({ yard_id: yardId }));
    if (link !== "ativo" && !(organizationWide && mayUpdate)) {
      try {
        await assert.rejects(issue(), (error: unknown) => {
          failsWith(403, "authority_unit_update_forbidden")(error);
          assert.match((error as AuthorityCredentialError).message, /vínculo.*pátio/i);
          return true;
        });
      } finally {
        assert.deepEqual(writes, [], "nenhuma escrita em emissão recusada");
      }
      return;
    }

    const { credential } = await issue();
    if (link === "ativo") assert.deepEqual(writes, ["credencial"], "vínculo ativo não é regravado");
    const expected = { items: [{ id: yardId, name: "Pátio" }], defaultYardId: yardId };
    assert.ok(credential.authorityUnitId);
    assert.deepEqual(await unitRepository.listPortalYards(tenantId, credential.authorityUnitId), expected);
    assert.deepEqual(await unitRepository.listPortalYards(tenantId, units[0]!.id), expected);
  });
}

test("J3-23/CA-27 memória · emissão disponibiliza o pátio de unidades novas e preexistentes", async () => {
  const h = harness();
  const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
  const { id: yardId } = await getMemoryYardRepositoryForTests().createYard({
    tenantId: h.actor.tenantId, branchId: randomUUID(), timezone: "America/Sao_Paulo", name: "Pátio", address: "Rua de teste",
  });
  const expected = { items: [{ id: yardId, name: "Pátio" }], defaultYardId: yardId };
  const issue = (name: string) => h.service.create(h.actor, body({ yard_id: yardId, authority_unit_name: name }));
  const first = await issue("Primeira unidade");
  const agency = first.createdUnits[0]!;
  const second = await issue("Segunda unidade");
  const legacy = await h.unit("UOP", "Unidade preexistente", agency, null);
  const filled = await issue(legacy.name);
  assert.equal(filled.credential.authorityUnitId, legacy.id);
  for (const unitId of [agency.id, first.credential.authorityUnitId!, second.credential.authorityUnitId!, legacy.id]) {
    assert.deepEqual(await h.units.listPortalYards(h.actor.tenantId, unitId), expected);
  }
});

test("CRED-LINK-04 unidade em texto acha a do mesmo órgão, cria quando falta, nunca cruza órgão; ambígua e pátio diferente dão 409", async () => {
  const h = harness();
  const yard = randomUUID();
  const first = await h.service.create(h.actor, body({ yard_id: yard }));
  assert.deepEqual(first.createdUnits.map((u) => [u.kind, u.name, u.defaultYardId]), [["ORGAO", "Polícia Militar", yard], ["UOP", "1º Batalhão", yard]]);
  assert.equal(first.createdUnits[1]!.parentUnitId, first.createdUnits[0]!.id);

  const again = await h.service.create(h.actor, body({ yard_id: yard, authority_name: " polícia  MILITAR ", authority_unit_name: "1º  batalhão" }));
  assert.equal(again.credential.authorityUnitId, first.credential.authorityUnitId);
  assert.equal(again.createdUnits.length, 0);

  // Mesmo nome de unidade sob outro órgão, no mesmo pátio: nunca é a mesma unidade.
  const other = await h.service.create(h.actor, body({ yard_id: yard, authority_name: "Polícia Civil" }));
  assert.notEqual(other.credential.authorityUnitId, first.credential.authorityUnitId);
  assert.deepEqual(other.createdUnits.map((u) => u.kind), ["ORGAO", "UOP"]);

  const before = await h.counts();
  await assert.rejects(h.service.create(h.actor, body({ yard_id: randomUUID() })), failsWith(409, "authority_unit_yard_conflict"));
  assert.deepEqual(await h.counts(), before);

  // Neta conta como subárvore; duas com o mesmo nome são ambíguas.
  const agency = first.createdUnits[0]!;
  const district = await h.unit("DELEGACIA", "Regional", agency, yard);
  await h.unit("SETOR", "1º batalhão", district, yard);
  const ambiguous = await h.counts();
  await assert.rejects(h.service.create(h.actor, body({ yard_id: yard })), failsWith(409, "authority_unit_ambiguous"));
  await h.unit("ORGAO", "POLÍCIA MILITAR", null, yard);
  await assert.rejects(h.service.create(h.actor, body({ yard_id: yard })), failsWith(409, "authority_agency_ambiguous"));
  assert.deepEqual(await h.counts(), { ...ambiguous, units: ambiguous.units + 1 });

  // Unidade antiga sem pátio recebe o escolhido.
  const legacy = harness();
  const root = await legacy.unit("ORGAO", "Detran", null, null);
  const yardless = await legacy.unit("UOP", "Central", root, null);
  const filled = await legacy.service.create(legacy.actor, body({ yard_id: yard, authority_name: "Detran", authority_unit_name: "Central" }));
  assert.equal(filled.yardFilledUnitId, yardless.id);
  assert.equal((await legacy.units.findById(legacy.actor.tenantId, yardless.id))?.defaultYardId, yard);
  assert.equal((await legacy.units.findById(legacy.actor.tenantId, root.id))?.defaultYardId, null, "o órgão achado não é alterado");

  // Dois cadastros ao mesmo tempo criam uma unidade só.
  const race = harness();
  await Promise.all([race.service.create(race.actor, body({ yard_id: yard })), race.service.create(race.actor, body({ yard_id: yard }))]);
  assert.deepEqual(await race.counts(), { credentials: 2, units: 2, links: 0 });
  // Usuário repetido não deixa unidade para trás.
  await race.service.create(race.actor, body({ yard_id: yard, username: "repetido" }));
  await assert.rejects(race.service.create(race.actor, body({ yard_id: yard, authority_name: "Órgão Novo", username: "repetido" })), failsWith(409, "duplicate_username"));
  assert.deepEqual(await race.counts(), { credentials: 3, units: 2, links: 0 });
});

test("CRED-LINK-05 sem authority_units:create e sem unidade existente dá 403 sem gravar", async () => {
  const yard = randomUUID();
  const h = harness();
  const readOnly = { ...h.actor, permissions: ["authority_credentials:manage"] };
  await assert.rejects(h.service.create(readOnly, body({ yard_id: yard })), failsWith(403, "authority_unit_create_forbidden"));
  await assert.rejects(h.service.create({ tenantId: h.actor.tenantId, userId: h.actor.userId }, body({ yard_id: yard })), failsWith(403, "authority_unit_create_forbidden"));
  assert.deepEqual(await h.counts(), { credentials: 0, units: 0, links: 0 });

  const root = await h.unit("ORGAO", "Polícia Militar", null, yard);
  const unit = await h.unit("UOP", "1º Batalhão", root, null);
  await assert.rejects(h.service.create(readOnly, body({ yard_id: yard })), failsWith(403, "authority_unit_update_forbidden"));
  assert.equal((await h.units.findById(h.actor.tenantId, unit.id))?.defaultYardId, null);
  await h.units.update(h.actor.tenantId, unit.id, { defaultYardId: yard });
  assert.equal((await h.service.create(readOnly, body({ yard_id: yard }))).credential.authorityUnitId, unit.id, "unidade pronta não pede permissão de unidade");

  // Ter a permissão não basta: unidade é cadastro da organização, e o ator só de um pátio não cria.
  const restricted = harness({ scopes: [{ scope_type: "YARD", yard_id: yard }] });
  await assert.rejects(restricted.service.create(restricted.actor, body({ yard_id: yard })), failsWith(403, "authority_unit_create_forbidden"));
  assert.deepEqual(await restricted.counts(), { credentials: 0, units: 0, links: 0 });
});

test("CRED-LINK-06 e-mail desligado: nasce Aguardando envio e reenviar dá 503 sem mudar nada", async () => {
  for (const options of [{ mail: "off" }, { mail: {}, portalUrl: undefined }] as const) {
    const h = harness(options);
    const { credential, delivery } = await h.service.create(h.actor, body());
    assert.equal(delivery, "unavailable");
    assert.equal(credential.accessStatus, "AWAITING_SEND");
    assert.equal(h.repository.accessLinks.length, 0);
    await withConsole(h.service, h.actor, async (call) => {
      const resend = await call("POST", `/${credential.id}/access-link`, { agent_email: "outro@example.com" });
      assert.equal(resend.status, 503);
      assert.match(resend.text, /delivery_unavailable/);
    });
    assert.deepEqual(await h.repository.findById(h.actor.tenantId, credential.id), credential);
    assert.equal(h.repository.accessLinks.length, 0);
    assert.equal(h.outbox.length, 0);
  }
  // Ligado, mas o envio falha: o link novo morre e o estado fica.
  const h = harness({ mail: { fails: true } });
  const { credential, delivery } = await h.service.create(h.actor, body());
  assert.equal(delivery, "failed");
  assert.equal(credential.accessStatus, "AWAITING_SEND");
  assert.equal(h.repository.accessLinks.length, 1);
  assert.ok(h.repository.accessLinks[0]!.revokedAt);
  assert.equal(h.repository.accessLinks[0]!.sentAt, null);
});

test("CRED-LINK-06b limite de envios: reenviar dá 429 com motivo próprio e não emite link", async () => {
  const h = harness({ mail: { limited: true } });
  const { credential, delivery } = await h.service.create(h.actor, body());
  assert.equal(delivery, "rate_limited");
  await withConsole(h.service, h.actor, async (call) => {
    const resend = await call("POST", `/${credential.id}/access-link`, {});
    assert.equal(resend.status, 429);
    assert.match(resend.text, /delivery_rate_limited/);
  });
  assert.equal(h.repository.accessLinks.length, 0);
  assert.equal(h.outbox.length, 0);
});

test("CRED-LINK-07 e-mail ligado: envia uma vez, revoga o link anterior e o token fica fora de resposta, auditoria e log", async () => {
  const h = harness({ mail: {} });
  const captured: string[] = [];
  const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const write = process.stdout.write.bind(process.stdout);
  const keep = (...args: unknown[]) => void captured.push(args.map(String).join(" "));
  Object.assign(console, { log: keep, info: keep, warn: keep, error: keep, debug: keep });
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
    captured.push(String(chunk));
    return write(chunk, ...rest);
  }) as typeof process.stdout.write;
  try {
    await withConsole(h.service, h.actor, async (call) => {
      const started = Date.now();
      const created = await call("POST", "", body());
      const data = (JSON.parse(created.text) as { data: { id: string; accessStatus: string; accessLinkExpiresAt: string } }).data;
      assert.equal(data.accessStatus, "LINK_SENT");
      const ttl = Date.parse(data.accessLinkExpiresAt) - started;
      assert.ok(ttl >= 24 * 3_600_000 - 1_000 && ttl <= 24 * 3_600_000 + 60_000, String(ttl));
      assert.equal(AUTHORITY_ACCESS_LINK_TTL_MS, 24 * 3_600_000);
      assert.equal(h.outbox.length, 1);
      assert.equal(h.outbox[0]!.to, "agente@example.com");

      // P-CRED-4 fora: outro e-mail no corpo não troca o destinatário.
      const resent = await call("POST", `/${data.id}/access-link`, { agent_email: "outro@example.com" });
      assert.equal(resent.status, 200, resent.text);
      assert.deepEqual(h.outbox.map((m) => m.to), ["agente@example.com", "agente@example.com"]);
      const listed = await call("GET", "");

      const tokens = h.outbox.map((m) => /https:\/\/portal\.example\.com\/#criar-senha=([A-Za-z0-9_-]{43})/.exec(m.text)![1]!);
      assert.notEqual(tokens[0], tokens[1]);
      const links = h.repository.accessLinks;
      assert.deepEqual(links.map((l) => l.tokenHash), tokens.map(hashOpaqueValue));
      assert.ok(links[0]!.revokedAt);
      assert.equal(links[1]!.revokedAt, null);
      for (const token of tokens) {
        for (const text of [created.text, resent.text, listed.text, JSON.stringify(links), captured.join("\n")]) {
          assert.equal(text.includes(token), false, "o token cru só existe no e-mail");
        }
      }

      const missing = await call("POST", `/${randomUUID()}/access-link`);
      assert.equal(missing.status, 404);
      await call("POST", `/${data.id}/suspend`);
      const suspended = await call("POST", `/${data.id}/access-link`);
      assert.deepEqual([suspended.status, JSON.parse(suspended.text).error.reason], [409, "credential_not_active"]);
      await call("POST", `/${data.id}/revoke`);
      assert.ok(links[1]!.revokedAt, "revogar a credencial revoga o link em aberto");
      const revoked = await call("POST", `/${data.id}/access-link`);
      assert.deepEqual([revoked.status, JSON.parse(revoked.text).error.reason], [409, "revoked_is_terminal"]);
      assert.equal(h.outbox.length, 2);
    });
  } finally {
    Object.assign(console, originals);
    process.stdout.write = write;
  }
  // Credencial antiga, sem e-mail gravado: não há para onde mandar.
  const old = await h.repository.create({ tenantId: h.actor.tenantId, authorityName: "Órgão", username: "antiga", passwordHash: "x", createdBy: null });
  await assert.rejects(h.service.sendAccessLink(h.actor, old.id), failsWith(409, "agent_email_missing"));
});

test("CRED-LINK-10 rotate-password responde 409 password_by_link_only e não muda o hash", async () => {
  const h = harness();
  const { credential } = await h.service.create(h.actor, body());
  await assert.rejects(h.service.rotatePassword(h.actor, credential.id), failsWith(409, "password_by_link_only"));
  await withConsole(h.service, h.actor, async (call) => {
    const rotated = await call("POST", `/${credential.id}/rotate-password`, { password: "senha-nova-do-admin" });
    assert.equal(rotated.status, 409);
    assert.equal(JSON.parse(rotated.text).error.reason, "password_by_link_only");
    assert.equal((await call("POST", `/${randomUUID()}/rotate-password`)).status, 404);
  });
  assert.deepEqual(await h.repository.findById(h.actor.tenantId, credential.id), credential);
});
