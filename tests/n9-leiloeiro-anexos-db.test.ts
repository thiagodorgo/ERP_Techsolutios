import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { PNG_BYTES } from "./helpers/upload-fixtures.js";

test("T-ANX-DB-09/11 · fichas e anexos de selo e assinatura respeitam alcance persistido na rota", { timeout: 240_000 }, async () => {
  assert.ok(process.env.DATABASE_URL);
  Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
  const db = createPrismaClient(process.env.DATABASE_URL);
  let server: Server | undefined;
  try {
    (globalThis as { prisma?: unknown }).prisma = db;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../src/modules/auth/services/jwt.service.js"),
    ]);
    const suffix = randomUUID();
    const tenant = await db.tenant.create({ data: { name: "Anexos", slug: `anexos-${suffix}`, modules: ["patios"] } });
    const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: `F-${suffix}` } });
    const otherBranch = await db.branch.create({
      data: { tenant_id: tenant.id, name: "Outra filial", code: `G-${suffix}` },
    });
    const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: "Pátio", address: "Rua" } });
    const authority = await db.authorityUnit.create({ data: { tenant_id: tenant.id, kind: "ORGAO", name: "Órgão" } });
    const role = await db.role.create({ data: { tenant_id: tenant.id, key: "manager", name: "Gestor", scope: "tenant" } });
    for (const key of ["impound:read", "impound:notify", "impound:update", "authority_credentials:manage"]) {
      const permission = await ensurePermission(db, key);
      await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    const users = await Promise.all(["org", "filial", "patio", "outra-filial"].map(name => db.user.create({ data: { tenant_id: tenant.id, name, email: `${name}-${suffix}@example.test`, status: "active" } })));
    const tokens: string[] = [];
    for (const [i, user] of users.entries()) {
      await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
      const reach = [
        { scope_type: "ORGANIZATION" },
        { scope_type: "BRANCH", branch_id: branch.id },
        { scope_type: "YARD", yard_id: yard.id },
        { scope_type: "BRANCH", branch_id: otherBranch.id },
      ][i];
      await db.userAccessScope.create({
        data: { tenant_id: tenant.id, user_id: user.id, ...reach, created_by: user.id, updated_by: user.id },
      });
      const session = await db.authSession.create({ data: { tenant_id: tenant.id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
      tokens.push(await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["manager"], session_id: session.id }));
    }
    const seal = await db.officialAuthoritySeal.create({ data: { tenant_id: tenant.id, branch_id: branch.id, authority_unit_id: authority.id, role_title: "Autoridade", authorized_from: new Date(), created_by: users[0].id, updated_by: users[0].id } });
    const sign = await db.officialSignatory.create({ data: { tenant_id: tenant.id, branch_id: branch.id, authority_unit_id: authority.id, signatory_role: "AUTHORITY", document_type: "NOTIFICATION_LETTER", full_name: "Nome", position: "Cargo", valid_from: new Date("2026-01-01"), valid_until: new Date("2028-01-01"), created_by: users[0].id, updated_by: users[0].id } });
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(db), db)).listen(0, "127.0.0.1");
    const root = `${await getBaseUrl(server)}/api/v1`;
    const headers = (i: number) => ({ authorization: `Bearer ${tokens[i]}` });
    const upload = (i: number, type: string, id: string) => { const form = new FormData(); form.set("entity_type", type); form.set("entity_id", id); form.set("file", new Blob([new Uint8Array(PNG_BYTES)], { type: "image/png" }), "imagem.png"); return fetch(`${root}/attachments`, { method: "POST", headers: headers(i), body: form }); };
    for (const [type, record, route, patch] of [
      ["official_authority_seal", seal, "authority-seals", { role_title: "Nova" }],
      ["official_signatory_signature", sign, "signatories", { full_name: "Novo" }],
    ] as const) {
      const created = await upload(0, type, record.id); assert.equal(created.status, 201, await created.clone().text());
      const id = (await created.json() as { data: { id: string } }).data.id;
      const where = { tenant_id: tenant.id, id: record.id };
      const readRecord = () => type === "official_authority_seal"
        ? db.officialAuthoritySeal.findFirstOrThrow({ where })
        : db.officialSignatory.findFirstOrThrow({ where });
      const countRecordAudit = () => db.auditLog.count({
        where: { tenant_id: tenant.id, entity: type === "official_authority_seal" ? type : "official_signatory", entity_id: record.id },
      });
      const recordBefore = await readRecord();
      const auditBefore = await countRecordAudit();
      const recordsUrl = `${root}/letter-cadastros/${route}`;
      const listedBy = async (member: number) => {
        const response = await fetch(recordsUrl, { headers: headers(member) });
        assert.equal(response.status, 200, await response.clone().text());
        return (await response.json() as { data: { id: string }[] }).data.map(({ id }) => id);
      };
      assert.ok((await listedBy(2)).includes(record.id));
      assert.deepEqual(await listedBy(3), []);

      const json = (member: number) => ({ ...headers(member), "content-type": "application/json" });
      for (const method of ["PATCH", "DELETE"]) {
        const options = { method, headers: json(3), body: method === "PATCH" ? JSON.stringify(patch) : undefined };
        const denied = await fetch(`${recordsUrl}/${record.id}`, options);
        const missing = await fetch(`${recordsUrl}/${randomUUID()}`, options);
        assert.equal(denied.status, 404);
        assert.equal(missing.status, 404);
        assert.deepEqual(await denied.json(), await missing.json());
      }
      for (const member of [2, 3]) {
        const denied = await fetch(recordsUrl, {
          method: "POST",
          headers: json(member),
          body: JSON.stringify({ ...patch, branch_id: branch.id, authority_unit_id: authority.id }),
        });
        assert.equal(denied.status, 403);
        assert.equal((await denied.json()).error.reason, "branch_write_forbidden");
      }
      const attachmentsUrl = `${root}/attachments`;
      const listQuery = (entityId: string) => new URLSearchParams({ entity_type: type, entity_id: entityId });
      const invisibleAttachment = [
        [await fetch(`${attachmentsUrl}?${listQuery(record.id)}`, { headers: headers(3) }),
          await fetch(`${attachmentsUrl}?${listQuery(randomUUID())}`, { headers: headers(3) })],
        [await upload(3, type, record.id), await upload(3, type, randomUUID())],
        [await fetch(`${attachmentsUrl}/${id}/download`, { headers: headers(3) }),
          await fetch(`${attachmentsUrl}/${randomUUID()}/download`, { headers: headers(3) })],
        [await fetch(`${attachmentsUrl}/${id}`, { method: "DELETE", headers: headers(3) }),
          await fetch(`${attachmentsUrl}/${randomUUID()}`, { method: "DELETE", headers: headers(3) })],
      ];
      for (const [denied, missing] of invisibleAttachment) {
        assert.equal(denied.status, 404, await denied.clone().text());
        assert.equal(missing.status, 404);
        assert.deepEqual(await denied.json(), await missing.json());
      }
      const deniedPatch = await fetch(`${root}/letter-cadastros/${route}/${record.id}`, { method: "PATCH", headers: { ...headers(2), "content-type": "application/json" }, body: JSON.stringify(patch) });
      assert.equal(deniedPatch.status, 403);
      const deniedBody = await deniedPatch.json();
      assert.equal(deniedBody.error.reason, "branch_write_forbidden");
      const deniedRecordDelete = await fetch(`${root}/letter-cadastros/${route}/${record.id}`, {
        method: "DELETE", headers: headers(2),
      });
      assert.equal(deniedRecordDelete.status, 403);
      assert.deepEqual(await deniedRecordDelete.json(), deniedBody);
      const countBefore = await db.attachment.count({ where: { tenant_id: tenant.id, entity_type: type, entity_id: record.id } });
      const deniedUpload = await upload(2, type, record.id); assert.equal(deniedUpload.status, deniedPatch.status);
      assert.deepEqual(await deniedUpload.json(), deniedBody);
      assert.equal(await db.attachment.count({ where: { tenant_id: tenant.id, entity_type: type, entity_id: record.id } }), countBefore);
      const deniedDelete = await fetch(`${root}/attachments/${id}`, { method: "DELETE", headers: headers(2) });
      assert.equal(deniedDelete.status, 403);
      assert.deepEqual(await deniedDelete.json(), deniedBody);
      const stillStored = await db.attachment.findFirst({ where: { tenant_id: tenant.id, id } });
      assert.ok(stillStored); assert.equal(stillStored.deleted_at, null);
      assert.deepEqual(await readRecord(), recordBefore);
      assert.equal(await countRecordAudit(), auditBefore);
      const downloaded = await fetch(`${root}/attachments/${id}/download`, { headers: headers(2) });
      assert.equal(downloaded.status, 200); assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), Buffer.from(PNG_BYTES));
      const local = await upload(1, type, record.id); assert.equal(local.status, 201, await local.clone().text());
      const localId = (await local.json() as { data: { id: string } }).data.id;
      assert.equal((await fetch(`${root}/attachments/${localId}`, { method: "DELETE", headers: headers(1) })).status, 204);
      assert.equal((await fetch(`${root}/attachments/${id}`, { method: "DELETE", headers: headers(0) })).status, 204);
    }
  } finally { if (server) await closeServer(server); await db.$disconnect(); }
});
