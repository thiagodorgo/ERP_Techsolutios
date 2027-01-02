import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { closeServer, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { novaPessoa, type Pessoa } from "./helpers/work-order-yard.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

// B-CRED-AUTORIDADE-LINK — o cadastro da autoridade e o link de criar senha no Postgres, sob papel sem superusuário e sem
// bypass de RLS. Console com login real; portal com sessão assinada. Tudo nasce no teste: o banco só está migrado.

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  test("B-CRED-AUTORIDADE-LINK -db exige DATABASE_URL e um PostgreSQL migrado", { skip: "Defina DATABASE_URL e rode as migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  type Org = { readonly id: string; readonly yard: string; readonly admin: Pessoa };
  type World = { readonly h: SessaoRealHarness; readonly a: Org; readonly b: Org; readonly c: Org; readonly portal: string };
  let harness: SessaoRealHarness | undefined;
  let portalServer: Server | undefined;
  let worldPromise: Promise<World> | undefined;
  const world = () => (worldPromise ??= build());
  after(async () => {
    await worldPromise?.catch(() => undefined);
    if (portalServer) await closeServer(portalServer);
    if (harness) await desmontarSessaoReal(harness);
  });

  async function build(): Promise<World> {
    const h = (harness = await montarSessaoReal(databaseUrl!));
    const { env } = await import("../src/config/env.js");
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    const [role] = await h.client.$queryRaw<Array<{ su: boolean; bypass: boolean }>>`
      SELECT rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(role, { su: false, bypass: false }, "o app roda sem superusuário e sem bypass de RLS");
    const org = async (tag: string): Promise<Org> => {
      const { tenantId } = await novaOrganizacao(h, `cred-link-${tag}`);
      await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
      const yard = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, tenantId), name: `Pátio ${tag}`, address: "Rua Sintética" } });
      return { id: tenantId, yard: yard.id, admin: await novaPessoa(h, tenantId, "tenant_admin", "empresa") };
    };
    const [a, b, c] = [await org("a"), await org("b"), await org("c")];
    (env as { PORTAL_TENANT_ID: string }).PORTAL_TENANT_ID = a.id;
    const { createPortalApp } = await import("../src/portal-app.js");
    portalServer = createPortalApp().listen(0);
    return { h, a, b, c, portal: await getBaseUrl(portalServer) };
  }

  const criteria = (org: Org, overrides: Record<string, unknown> = {}) => ({
    authority_name: "Órgão Um", authority_unit_name: "Unidade Central", yard_id: org.yard,
    agent_phone: "(11) 98888-7777", agent_email: "agente.sigiloso@example.com",
    username: `agente-${randomUUID().slice(0, 8)}`, ...overrides,
  });
  const post = (w: World, org: Org, path: string, body: unknown = {}) =>
    requestJson(w.h.baseUrl, `/api/v1/authority-credentials${path}`, { method: "POST", headers: org.admin.headers, body } as never);
  const created = async (w: World, org: Org, overrides: Record<string, unknown> = {}) => {
    const response = await post(w, org, "", criteria(org, overrides));
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return response.body.data as { id: string; authorityUnitId: string; accessStatus: string };
  };
  const counts = async (w: World, tenantId: string) => ({
    credentials: await w.h.admin.authorityCredential.count({ where: { tenant_id: tenantId } }),
    units: await w.h.admin.authorityUnit.count({ where: { tenant_id: tenantId } }),
    yardLinks: await w.h.admin.authorityUnitYard.count({ where: { tenant_id: tenantId } }),
  });

  // O serviço real sobre o papel do app, com uma porta de e-mail que guarda a mensagem.
  async function linkService(w: World) {
    const [{ AuthorityAccessLinkService }, { PrismaAuthorityAccessLinkRepository }, { PrismaAuthorityCredentialRepository }] = await Promise.all([
      import("../src/modules/authority/authority-access-link.service.js"),
      import("../src/modules/authority/authority-access-link.repository.js"),
      import("../src/modules/authority/authority-credential.repository.js"),
    ]);
    const outbox: string[] = [];
    const links = new PrismaAuthorityAccessLinkRepository(w.h.client);
    const credentials = new PrismaAuthorityCredentialRepository(w.h.client);
    const service = new AuthorityAccessLinkService({
      links,
      delivery: { isAvailable: () => true, admit: () => true, send: async (message) => void outbox.push(message.text) },
      portalUrl: "https://portal.example.com",
    });
    const send = async (org: Org, credentialId: string) => {
      const credential = await credentials.findById(org.id, credentialId);
      assert.ok(credential);
      const sent = await service.issueAndSend(credential, org.admin.userId);
      assert.equal(sent.delivery, "sent");
      return /#criar-senha=([A-Za-z0-9_-]{43})/.exec(outbox.at(-1)!)![1]!;
    };
    return { links, credentials, send };
  }
  const redeem = async (w: World, token: string, password: string) => {
    const response = await fetch(`${w.portal}/portal/v1/authority/access-link/redeem`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, password }),
    });
    return { status: response.status, text: await response.text() };
  };

  const defaultStates = ["ausente", "inativo", "ativo"] as const;

  test("D01-LINK-DB preflight acompanha o ciclo de vida do link sem alterar a senha", async () => {
    const w = await world();
    const credential = await created(w, w.c);
    const { PrismaAuthorityAccessLinkRepository } = await import("../src/modules/authority/authority-access-link.repository.js");
    const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
    const links = new PrismaAuthorityAccessLinkRepository(w.h.client);
    const tokenHash = hashOpaqueValue(randomUUID());
    const before = await w.h.admin.authorityCredential.findUniqueOrThrow({ where: { id: credential.id } });
    const issued = await links.issue({ tenantId: w.c.id, credentialId: credential.id, tokenHash, expiresAt: new Date(Date.now() + 60_000), createdBy: w.c.admin.userId });
    assert.ok(issued);
    assert.equal(await links.isLive(w.c.id, tokenHash), true);
    await links.revoke(w.c.id, issued.linkId);
    assert.equal(await links.isLive(w.c.id, tokenHash), false);
    const after = await w.h.admin.authorityCredential.findUniqueOrThrow({ where: { id: credential.id } });
    assert.equal(after.password_hash, before.password_hash);
  });
  const linkStates = ["ausente", "inativo", "ativo"] as const;

  test("J3-23/CA-27-db: emissão pelo console já libera pátios no portal, sem editar vínculos", async () => {
    const w = await world();
    const { signAuthoritySession } = await import("../src/modules/portal-shared/index.js");
    const { env } = await import("../src/config/env.js");
    const { AUTHORITY_LOCATION_NOTICE_VERSION } = await import("../src/modules/authority/authority-location-notice.js");
    const agencyName = "Órgão de emissão J3-23";
    const issue = (unitName: string) => created(w, w.a, { authority_name: agencyName, authority_unit_name: unitName });
    const checkPortal = async (id: string) => {
      const session = await signAuthoritySession({ credentialId: id }, { secret: env.PORTAL_AUTHORITY_SESSION_SECRET });
      const headers = { authorization: `Bearer ${session}` };
      const url = `${w.portal}/portal/v1/authority`;
      const blocked = await fetch(`${url}/yards`, { headers });
      assert.equal(blocked.status, 403);
      assert.equal((await blocked.json()).error.code, "LOCATION_NOTICE_REQUIRED");
      const accepted = await fetch(`${url}/location-notice/accept`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ version: AUTHORITY_LOCATION_NOTICE_VERSION }),
      });
      assert.equal(accepted.status, 204);
      const response = await fetch(`${url}/yards`, { headers });
      assert.deepEqual({ status: response.status, body: await response.json() }, {
        status: 200, body: { data: { items: [{ id: w.a.yard, name: "Pátio a" }], defaultYardId: w.a.yard, canUploadPhotos: false } },
      });
    };

    await checkPortal((await issue("Primeira unidade")).id);
    const agency = await w.h.admin.authorityUnit.findFirstOrThrow({
      where: { tenant_id: w.a.id, kind: "ORGAO", name: agencyName },
    });
    const agencyLink = await w.h.admin.authorityUnitYard.findUniqueOrThrow({
      where: { tenant_id_unit_id_yard_id: { tenant_id: w.a.id, unit_id: agency.id, yard_id: w.a.yard } },
    });
    assert.equal(agencyLink.is_active, true);

    await checkPortal((await issue("Segunda unidade")).id);
    const inactive = await w.h.admin.yard.create({
      data: { tenant_id: w.a.id, branch_id: await insertFilialSql(w.h.admin, w.a.id), name: "Pátio inativo de emissão", address: "Rua Sintética", active: false },
    });

    for (const [yardId, status] of [[null, 400], [inactive.id, 422]] as const) {
      const before = await counts(w, w.a.id);
      const response = await post(w, w.a, "", criteria(w.a, {
        authority_name: agencyName, authority_unit_name: `Nova ${status}`, yard_id: yardId,
      }));
      assert.equal(response.status, status);
      assert.deepEqual(await counts(w, w.a.id), before);
    }

    for (const defaultState of defaultStates) {
      for (const linkState of linkStates) {
        const name = `Unidade preexistente padrão ${defaultState} vínculo ${linkState}`;
        const yardId = defaultState === "inativo" ? inactive.id : w.a.yard;
        const legacy = await w.h.admin.authorityUnit.create({
          data: {
            tenant_id: w.a.id, kind: "UOP", name, parent_unit_id: agency.id,
            default_yard_id: defaultState === "ausente" ? null : yardId,
          },
        });
        if (linkState !== "ausente") {
          await w.h.admin.authorityUnitYard.create({
            data: { tenant_id: w.a.id, unit_id: legacy.id, yard_id: yardId, is_active: linkState === "ativo" },
          });
        }

        const before = await counts(w, w.a.id);
        if (defaultState === "inativo") {
          const response = await post(w, w.a, "", criteria(w.a, {
            authority_name: agencyName, authority_unit_name: name, yard_id: yardId,
          }));
          assert.equal(response.status, 422, name);
          assert.deepEqual(await counts(w, w.a.id), before, name);
        } else {
          const filled = await issue(name);
          assert.equal(filled.authorityUnitId, legacy.id, name);
          await checkPortal(filled.id);
          assert.deepEqual(await counts(w, w.a.id), {
            ...before, credentials: before.credentials + 1, yardLinks: before.yardLinks + Number(linkState === "ausente"),
          }, name);
        }
      }
    }

    // A falha posterior à tentativa de reparo deve preservar a unidade antiga sem vínculo.
    const legacy = await w.h.admin.authorityUnit.create({
      data: { tenant_id: w.a.id, kind: "UOP", name: "Unidade para rollback", parent_unit_id: agency.id, default_yard_id: w.a.yard },
    });
    const username = `rollback-${randomUUID().slice(0, 8)}`;
    await created(w, w.a, { authority_name: agencyName, authority_unit_name: "Primeira unidade", username });
    const before = await counts(w, w.a.id);
    const duplicate = await post(w, w.a, "", criteria(w.a, {
      authority_name: agencyName, authority_unit_name: legacy.name, username,
    }));
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await counts(w, w.a.id), before);
  });

  test("J3-23/CA-27/CA-20/T-53-db: emissão só escreve vínculo com permissão e alcance de organização", async () => {
    const w = await world();
    const { h, a } = w;
    const { ensurePermission } = await import("./helpers/db-permissions.js");
    const update = await ensurePermission(h.admin, "authority_units:update");
    const agency = await h.admin.authorityUnit.create({
      data: { tenant_id: a.id, kind: "ORGAO", name: "Órgão da matriz", default_yard_id: a.yard },
    });
    const otherYard = await h.admin.yard.create({
      data: { tenant_id: a.id, branch_id: await insertFilialSql(h.admin, a.id), name: "Pátio fora do alcance da matriz", address: "Rua Sintética" },
    });
    const outOfReach = await h.admin.authorityUnit.create({
      data: { tenant_id: a.id, kind: "UOP", name: "Unidade com outro padrão", parent_unit_id: agency.id, default_yard_id: otherYard.id },
    });

    for (const organizationWide of [true, false]) {
      for (const mayUpdate of [true, false]) {
        const actor = await novaPessoa(h, a.id, "tenant_admin", organizationWide ? "empresa" : { patios: [a.yard] });
        if (!mayUpdate) {
          await h.admin.userPermissionGrant.create({
            data: {
              tenant_id: a.id, user_id: actor.userId, permission_id: update.id, effect: "deny",
              starts_at: new Date(0), reason: "Matriz de emissão de autoridade",
              created_by: a.admin.userId, updated_by: a.admin.userId,
            },
          });
        }
        const issue = (unitName: string, yardId = a.yard) => post(w, { ...a, admin: actor }, "", criteria(a, {
          authority_name: agency.name, authority_unit_name: unitName, yard_id: yardId,
        }));
        if (!organizationWide) {
          const outside = await issue(outOfReach.name, otherYard.id);
          const indirect = await issue(outOfReach.name);
          assert.equal(outside.status, 404);
          assert.deepEqual({ status: indirect.status, error: indirect.body.error }, { status: outside.status, error: outside.body.error });
        }

        if (organizationWide && !mayUpdate) {
          const before = await counts(w, a.id);
          const missingUnit = await issue("Unidade nova da matriz");
          assert.equal(missingUnit.status, 403, JSON.stringify(missingUnit.body));
          assert.equal(missingUnit.body.error.reason, "authority_unit_update_forbidden");
          assert.deepEqual(await counts(w, a.id), before);
        }

        for (const state of linkStates) {
          const name = `Unidade matriz ${organizationWide} ${mayUpdate} ${state}`;
          const unit = await h.admin.authorityUnit.create({
            data: { tenant_id: a.id, kind: "UOP", name, parent_unit_id: agency.id, default_yard_id: a.yard },
          });
          const keys = { tenant_id: a.id, unit_id: unit.id, yard_id: a.yard };
          const linkWhere = { tenant_id_unit_id_yard_id: keys };
          const linkBefore = state === "ausente" ? null : await h.admin.authorityUnitYard.create({
            data: { ...keys, is_active: state === "ativo" },
          });
          const auditCount = () => h.admin.auditLog.count({ where: { tenant_id: a.id, action: "authority_credential.created" } });
          const before = await counts(w, a.id);
          const auditBefore = await auditCount();

          const response = await issue(name);
          const linkAfter = await h.admin.authorityUnitYard.findUnique({ where: linkWhere });
          if (state === "ativo" || (organizationWide && mayUpdate)) {
            assert.equal(response.status, 201, JSON.stringify(response.body));
            assert.equal(response.body.data.authorityUnitId, unit.id);
            assert.equal(linkAfter?.is_active, true);
            if (state === "ativo") assert.deepEqual(linkAfter, linkBefore, "emissão não regrava vínculo ativo");
          } else {
            assert.equal(response.status, 403, JSON.stringify(response.body));
            assert.equal(response.body.error.reason, "authority_unit_update_forbidden");
            assert.match(response.body.error.message, /vínculo.*pátio/i);
            assert.deepEqual(await counts(w, a.id), before);
            assert.deepEqual(linkAfter, linkBefore);
            assert.deepEqual(await h.admin.authorityUnit.findUnique({ where: { id: unit.id } }), unit);
            assert.equal(await auditCount(), auditBefore);
          }
        }
      }
    }
  });

  test("J3-23/CA-27-db: projeção legada mantém vínculo ativo para o pátio importado na criação e na atualização", async () => {
    const w = await world();
    const { h, a } = w;
    const { PrismaLegacyImportRepository } = await import("../src/modules/legacy-import/legacy-import-prisma.repository.js");
    const repository = new PrismaLegacyImportRepository(h.client);
    const batch = await repository.createBatch(a.id, {
      sourceSnapshot: "j3-23", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
    });
    const parent = await h.admin.authorityUnit.create({
      data: { tenant_id: a.id, kind: "DELEGACIA", name: "Delegacia migrada" },
    });
    const secondYard = await h.admin.yard.create({
      data: { tenant_id: a.id, branch_id: await insertFilialSql(h.admin, a.id), name: "Pátio da recarga", address: "Rua Sintética" },
    });
    const sourceSystem = "legado-j3-23";
    const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m09.csv", import.meta.url), "utf8")
      .trim().split(/\r?\n/).slice(1)
      .map((line) => {
        const columns = line.split(";");
        return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
      });
    await h.admin.legacyRecordMap.createMany({ data: [
      { source_table: "delegacias", source_key: "7", target_model: "AuthorityUnit", target_id: parent.id },
      { source_table: "patios", source_key: "4", target_model: "Yard", target_id: a.yard },
      { source_table: "patios", source_key: "8", target_model: "Yard", target_id: secondYard.id },
    ].map((row) => ({
      ...row, tenant_id: a.id, source_system: sourceSystem, source_key_normalized: row.source_key,
      relation_type: "1:1", import_batch_id: batch.id,
    })) });
    const project = async (yardKey: number) => {
      const result = await repository.projectM09Foundation(a.id, {
        sourceSystem, importBatchId: batch.id, inventory, authorityUnitRows: {
          sectorRows: [], delegaciaRows: [],
          uopRows: [{ uop_id: 5, uop_nome: "Unidade migrada", uop_delegacia: 7, uop_patio: yardKey, uop_apagado: "N" }],
        },
      });
      assert.equal(result.units, 1);
      const unit = await h.admin.authorityUnit.findFirstOrThrow({
        where: { tenant_id: a.id, kind: "UOP", name: "Unidade migrada", parent_unit_id: parent.id },
      });
      const link = await h.admin.authorityUnitYard.findUniqueOrThrow({
        where: { tenant_id_unit_id_yard_id: { tenant_id: a.id, unit_id: unit.id, yard_id: unit.default_yard_id! } },
      });
      assert.equal(link.is_active, true);
      return unit;
    };
    const createdUnit = await project(4);
    assert.equal(createdUnit.default_yard_id, a.yard);
    const preserved = await project(8);
    assert.equal(preserved.id, createdUnit.id);
    assert.equal(preserved.default_yard_id, a.yard);

    await h.admin.yard.update({ where: { id: a.yard }, data: { active: false } });
    try {
      const updated = await project(8);
      assert.equal(updated.id, createdUnit.id);
      assert.equal(updated.default_yard_id, secondYard.id);
    } finally {
      await h.admin.yard.update({ where: { id: a.yard }, data: { active: true } });
    }

    const inactive = await h.admin.yard.create({
      data: { tenant_id: a.id, branch_id: await insertFilialSql(h.admin, a.id), name: "Pátio inativo da importação", address: "Rua Sintética", active: false },
    });
    const inactiveKey = 9;
    const map = async (sourceTable: string, sourceKey: number, targetModel: string, targetId: string) =>
      h.admin.legacyRecordMap.create({ data: {
        tenant_id: a.id, source_system: sourceSystem, source_table: sourceTable, source_key: String(sourceKey),
        source_key_normalized: String(sourceKey), target_model: targetModel, target_id: targetId,
        relation_type: "1:1", import_batch_id: batch.id,
      } });
    await map("patios", inactiveKey, "Yard", inactive.id);
    const { PrismaAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");
    const units = new PrismaAuthorityUnitRepository(h.client);
    const importCredential = async (key: number, expectedYard: string | null, yardKey?: number) => {
      const before = await counts(w, a.id);
      const result = await repository.projectM09Foundation(a.id, {
        sourceSystem, importBatchId: batch.id, inventory,
        authorityUnitRows: yardKey === undefined ? undefined : {
          sectorRows: [], delegaciaRows: [],
          uopRows: [{ uop_id: key, uop_nome: `Nova importada ${key}`, uop_delegacia: 7, uop_patio: yardKey, uop_apagado: "N" }],
        },
        autoridadeRows: [{
          au_id: key, au_descricao: "Agente sintético", au_uop: key, au_apagado: "N",
          au_empresa: null, au_registro: null, au_uf: null, au_delegacia: null, au_setor: null,
          au_cidade: null, au_orgao: null, au_liberado: "N", au_lanca_foto: "N", au_cart_funcional: null, au_trv: null,
        }],
      });
      const credential = await h.admin.authorityCredential.findUnique({
        where: { tenant_id_username: { tenant_id: a.id, username: `agente-${key}` } },
      });
      if (expectedYard === null) {
        assert.equal(result.credentials, 0);
        assert.equal(credential, null);
        assert.deepEqual(await counts(w, a.id), before);
        assert.ok(result.held > 0);
        return;
      }
      assert.equal(result.credentials, 1);
      assert.ok(credential?.authority_unit_id);
      assert.equal(credential.status, "SUSPENDED");
      const yards = await units.listPortalYards(a.id, credential.authority_unit_id);
      assert.ok(yards);
      assert.equal(yards.defaultYardId, expectedYard);
      assert.ok(yards.items.some(({ id }) => id === expectedYard));
    };

    await importCredential(62100, null, 0);
    await importCredential(62101, null, inactiveKey);
    await importCredential(62102, a.yard, 4);

    let key = 62103;
    for (const defaultState of defaultStates) {
      for (const linkState of linkStates) {
        const yardId = defaultState === "inativo" ? inactive.id : a.yard;
        const legacy = await h.admin.authorityUnit.create({ data: {
          tenant_id: a.id, kind: "UOP", name: `Importação padrão ${defaultState} vínculo ${linkState}`, parent_unit_id: parent.id,
          default_yard_id: defaultState === "ausente" ? null : yardId,
        } });
        await map("uop", key, "AuthorityUnit", legacy.id);
        if (linkState !== "ausente") {
          await h.admin.authorityUnitYard.create({ data: {
            tenant_id: a.id, unit_id: legacy.id, yard_id: yardId, is_active: linkState === "ativo",
          } });
        }
        await importCredential(key, defaultState === "ativo" ? yardId : null);
        key += 1;
      }
    }
  });

  test("CRED-LINK-11-db três organizações e dois órgãos no mesmo pátio: a credencial nova só vê a própria unidade; 404 uniforme fora", async () => {
    const w = await world();
    const one = await created(w, w.a);
    const two = await created(w, w.a, { authority_name: "Órgão Dois" });
    const other = await created(w, w.b);
    const third = await created(w, w.c);
    assert.equal(new Set([one, two, other, third].map((item) => item.authorityUnitId)).size, 4, "nunca cruza órgão nem organização");
    assert.equal(one.accessStatus, "AWAITING_SEND");

    // Um veículo da unidade de cada credencial, os dois da organização A no mesmo pátio.
    const [profile] = await w.h.admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${w.a.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id::text`;
    for (const [unit, plate] of [[one.authorityUnitId, "TST1A01"], [two.authorityUnitId, "TST1A02"], [null, "TST1A03"]] as const) {
      const [order] = await w.h.admin.$queryRaw<Array<{ id: string }>>`
        INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
        VALUES (${w.a.id}::uuid, ${`OS-${plate}`}, 'Remoção', ${unit}::uuid) RETURNING id::text`;
      await w.h.admin.$executeRaw`
        INSERT INTO impound_processes (tenant_id, profile_id, service_order_id, origin_authority, vehicle_unidentified, status, entered_at, vehicle_plate)
        VALUES (${w.a.id}::uuid, ${profile!.id}::uuid, ${order!.id}::uuid, 'Autoridade', false, 'ACTIVE_CUSTODY', now(), ${plate})`;
    }
    const { AUTHORITY_LOCATION_NOTICE_VERSION } = await import("../src/modules/authority/authority-location-notice.js");
    await w.h.admin.authorityCredential.updateMany({
      where: { tenant_id: { in: [w.a.id, w.b.id] } },
      data: { location_notice_version: AUTHORITY_LOCATION_NOTICE_VERSION, location_notice_accepted_at: new Date() },
    });
    const { signAuthoritySession } = await import("../src/modules/portal-shared/index.js");
    const { env } = await import("../src/config/env.js");
    const queue = async (credentialId: string) => {
      const session = await signAuthoritySession({ credentialId }, { secret: env.PORTAL_AUTHORITY_SESSION_SECRET });
      const response = await fetch(`${w.portal}/portal/v1/authority/impound-queue`, { headers: { authorization: `Bearer ${session}` } });
      return { status: response.status, plates: (await response.text()).match(/TST1A0\d/g) ?? [] };
    };
    assert.deepEqual(await queue(one.id), { status: 200, plates: ["TST1A01"] });
    assert.deepEqual(await queue(two.id), { status: 200, plates: ["TST1A02"] });
    assert.deepEqual(await queue(other.id), { status: 401, plates: [] }, "credencial de outra organização não abre o portal desta");

    // Pátio de fora ou inexistente, e credencial de fora ou inexistente: respostas iguais, nada gravado.
    const before = await counts(w, w.a.id);
    const yards = await Promise.all([w.b.yard, w.c.yard, randomUUID()].map((yard_id) => post(w, w.a, "", criteria(w.a, { yard_id }))));
    const links = await Promise.all([other.id, third.id, randomUUID()].map((id) => post(w, w.a, `/${id}/access-link`)));
    for (const [group, reason] of [[yards, "yard_not_found"], [links, undefined]] as const) {
      for (const response of group) {
        assert.equal(response.status, 404);
        assert.deepEqual(response.body, group[0]!.body);
        if (reason) assert.equal(response.body.error.reason, reason);
      }
    }
    assert.deepEqual(await counts(w, w.a.id), before);

    // Sessão real de quem não gere credenciais, e de quem só alcança um pátio.
    const manager: Org = { ...w.a, admin: await novaPessoa(w.h, w.a.id, "manager", "empresa") };
    assert.equal((await post(w, manager, "", criteria(w.a))).status, 403);
    assert.equal((await post(w, manager, `/${one.id}/access-link`)).status, 403);
    const second = await w.h.admin.yard.create({ data: { tenant_id: w.a.id, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(w.h.admin, w.a.id), name: "Pátio dois", address: "Rua Sintética" } });
    const restricted: Org = { ...w.a, admin: await novaPessoa(w.h, w.a.id, "tenant_admin", "empresa") };
    await w.h.admin.userAccessScope.updateMany({ where: { tenant_id: w.a.id, user_id: restricted.admin.userId }, data: { scope_type: "YARD", yard_id: w.a.yard } });
    const outside = await post(w, restricted, "", criteria(w.a, { yard_id: second.id }));
    assert.deepEqual([outside.status, outside.body], [404, yards[0]!.body], "pátio da própria organização fora do alcance: o mesmo 404");
    assert.equal((await post(w, restricted, "", criteria(w.a, { authority_name: "Órgão Novo" }))).status, 403);
    assert.deepEqual(await counts(w, w.a.id), before);
    assert.equal((await post(w, restricted, "", criteria(w.a))).status, 201);

    // Sem porta de e-mail: 503, e a auditoria só leva os campos permitidos.
    const resend = await post(w, w.a, `/${one.id}/access-link`);
    assert.deepEqual([resend.status, resend.body.error.reason], [503, "delivery_unavailable"]);
    assert.equal(await w.h.admin.authorityCredentialAccessLink.count({ where: { tenant_id: w.a.id } }), 0);
    const logs = await w.h.admin.auditLog.findMany({ where: { tenant_id: w.a.id, OR: [{ entity_id: one.id }, { action: { startsWith: "authority_unit." } }] } });
    const actions = logs.map((log) => log.action);
    for (const action of ["authority_credential.created", "authority_unit.created", "authority_credential.access_link_requested"]) assert.ok(actions.includes(action), action);
    assert.doesNotMatch(JSON.stringify(logs), /sigiloso|98888|scrypt|token|criar-senha|Unidade Central/i);
  });

  test("CRED-LINK-12-db resgate concorrente: um vence, o outro 400; link e credencial atômicos sob papel sem bypass", async () => {
    const w = await world();
    const { links, credentials, send } = await linkService(w);
    const { verifyPassword } = await import("../src/modules/authority/authority-password.js");
    const credential = await created(w, w.a, { username: "concorrente.link" });
    const replaced = await send(w.a, credential.id);
    const token = await send(w.a, credential.id);
    const read = async (id = credential.id) => (await credentials.findById(w.a.id, id))!;
    assert.equal((await read()).accessStatus, "LINK_SENT");
    const [stored] = await w.h.admin.authorityCredentialAccessLink.findMany({ where: { credential_id: credential.id, revoked_at: null } });
    assert.equal(JSON.stringify(stored).includes(token), false, "o banco só tem o hash do token");

    // Senha recusada depois do consumo desfaz tudo: link em aberto e credencial intacta.
    const pristine = await read();
    const refused = await redeem(w, token, "concorrente.link");
    assert.deepEqual([refused.status, JSON.parse(refused.text).error.reason], [400, "invalid_password"]);
    assert.deepEqual(await read(), pristine);

    const passwords = ["primeira-senha-1", "segunda-senha-2"];
    const answers = await Promise.all(passwords.map((password) => redeem(w, token, password)));
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [204, 400]);
    const winner = passwords[answers.findIndex((answer) => answer.status === 204)]!;
    const loser = answers.find((answer) => answer.status === 400)!;
    assert.equal(JSON.parse(loser.text).error.reason, "invalid_or_expired_link");
    const after = await read();
    assert.equal(after.accessStatus, "PASSWORD_SET");
    assert.equal(await verifyPassword(winner, after.passwordHash), true, "a senha gravada é a de quem venceu");

    // Substituído, vencido, suspensa, revogada, de outra organização e aleatório: a mesma resposta.
    const expired = await created(w, w.a);
    const expiredToken = await send(w.a, expired.id);
    await w.h.admin.$executeRaw`UPDATE authority_credential_access_links SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE credential_id = ${expired.id}::uuid`;
    const suspended = await created(w, w.a);
    const suspendedToken = await send(w.a, suspended.id);
    assert.equal((await post(w, w.a, `/${suspended.id}/suspend`)).status, 200);
    const revoked = await created(w, w.a);
    const revokedToken = await send(w.a, revoked.id);
    assert.equal((await post(w, w.a, `/${revoked.id}/revoke`)).status, 200);
    assert.equal(await w.h.admin.authorityCredentialAccessLink.count({ where: { credential_id: revoked.id, revoked_at: null } }), 0);
    const foreign = await created(w, w.b);
    const foreignToken = await send(w.b, foreign.id);
    for (const candidate of [replaced, expiredToken, suspendedToken, revokedToken, foreignToken, "A".repeat(43)]) {
      assert.deepEqual(await redeem(w, candidate, "outra-senha-valida"), loser);
    }
    for (const id of [expired.id, suspended.id, revoked.id]) assert.notEqual((await read(id)).accessStatus, "PASSWORD_SET");
    assert.equal((await credentials.findById(w.b.id, foreign.id))!.accessStatus, "LINK_SENT", "o link da outra organização segue intacto");

    // O isolamento é também do banco: sob o contexto de A, os links de B não existem.
    const { withTenantRls } = await import("../src/database/rls.js");
    const visible = await withTenantRls(w.h.client, w.a.id, (tx) => tx.$queryRaw<Array<{ tenant_id: string }>>`SELECT DISTINCT tenant_id::text AS tenant_id FROM authority_credential_access_links`);
    assert.deepEqual(visible, [{ tenant_id: w.a.id }]);
    assert.equal((await links.openExpiries(w.a.id, [foreign.id])).size, 0);

    const trail = await w.h.admin.portalAccessLog.findMany({ where: { tenant_id: w.a.id, action: "ACCESS_LINK_REDEEMED" } });
    assert.equal(trail.filter((row) => row.outcome === "AUTHORIZED").length, 1);
    const serialized = JSON.stringify(trail);
    for (const secret of [token, replaced, foreignToken, winner, "concorrente.link"]) assert.equal(serialized.includes(secret), false);
  });

  test("CRED-LINK-13-db cadastros concorrentes com a mesma unidade em texto criam uma unidade só", async () => {
    const w = await world();
    const before = await counts(w, w.c.id);
    const responses = await Promise.all(
      ["Órgão Corrida", "órgão corrida", " ÓRGÃO  Corrida ", "Órgão Corrida"].map((authority_name) =>
        post(w, w.c, "", criteria(w.c, { authority_name, authority_unit_name: "Unidade Corrida" }))),
    );
    assert.deepEqual(responses.map((response) => response.status), [201, 201, 201, 201]);
    assert.equal(new Set(responses.map((response) => (response.body.data as { authorityUnitId: string }).authorityUnitId)).size, 1);
    assert.deepEqual(await counts(w, w.c.id), {
      credentials: before.credentials + 4, units: before.units + 2, yardLinks: before.yardLinks + 2,
    }, "um órgão e uma unidade, ambos vinculados ao pátio");

    // Usuário repetido desfaz a unidade criada na mesma transação.
    const username = `repetido-${randomUUID().slice(0, 8)}`;
    await created(w, w.c, { username });
    const settled = await counts(w, w.c.id);
    const duplicate = await post(w, w.c, "", criteria(w.c, { username, authority_name: "Órgão Desfeito" }));
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await counts(w, w.c.id), settled);
  });
}
