import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { ensurePermission } from "./db-permissions.js";
import { PNG_BYTES } from "./upload-fixtures.js";

export async function verifyLetterCadastrosAttachmentMatrix(
  db: PrismaClient,
  base: string,
  signAccessToken: typeof import("../../src/modules/auth/services/jwt.service.js").signAccessToken,
  tenants: Array<{ id: string; roleId: string }>,
): Promise<void> {
  const root = `${base}/api/v1`;
  const suffix = randomUUID();
  const tenant = await db.tenant.create({ data: { name: "Anexos", slug: `anexos-${suffix}`, modules: ["patios"] } });
  const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: "Filial", code: `F-${suffix}` } });
  const otherBranch = await db.branch.create({
    data: { tenant_id: tenant.id, name: "Outra filial", code: `G-${suffix}` },
  });
  const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: "Pátio", address: "Rua" } });
  const authority = await db.authorityUnit.create({ data: { tenant_id: tenant.id, kind: "ORGAO", name: "Órgão" } });
  const role = await db.role.create({ data: { tenant_id: tenant.id, key: "manager", name: "Gestor", scope: "tenant" } });
  tenants.push({ id: tenant.id, roleId: role.id });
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
    const createFields = type === "official_authority_seal"
      ? { role_title: "Cadastro conferido", authorized_from: "2026-01-01" }
      : { signatory_role: "REPRESENTATIVE", full_name: "Cadastro conferido", position: "Cargo", valid_from: "2026-01-01", valid_until: "2028-01-01" };
    const createOptions = (member: number) => ({
      method: "POST", headers: json(member),
      body: JSON.stringify({ ...createFields, branch_id: branch.id, authority_unit_id: authority.id }),
    });
    const recordEntity = type === "official_authority_seal" ? type : "official_signatory";
    const creationAudit = () => db.auditLog.count({ where: { tenant_id: tenant.id, action: `${recordEntity}.created` } });
    const creationsBefore = await creationAudit();
    for (const member of [2, 3]) {
      const denied = await fetch(recordsUrl, createOptions(member));
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).error.reason, "branch_write_forbidden");
    }
    assert.equal(await creationAudit(), creationsBefore);
    const createdRecord = await fetch(recordsUrl, createOptions(1));
    assert.equal(createdRecord.status, 201, await createdRecord.clone().text());
    const createdRecordId = (await createdRecord.json() as { data: { id: string } }).data.id;
    assert.ok((await listedBy(1)).includes(createdRecordId));
    assert.equal(await creationAudit(), creationsBefore + 1);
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
    const attachedList = await fetch(`${attachmentsUrl}?${listQuery(record.id)}`, { headers: headers(2) });
    assert.equal(attachedList.status, 200);
    assert.deepEqual((await attachedList.json() as { items: { id: string }[] }).items.map((item) => item.id), [id]);
    const changed = await fetch(`${recordsUrl}/${createdRecordId}`, {
      method: "PATCH", headers: json(1), body: JSON.stringify(patch),
    });
    assert.equal(changed.status, 200, await changed.clone().text());
    const revoked = await fetch(`${recordsUrl}/${createdRecordId}`, { method: "DELETE", headers: headers(1) });
    assert.equal(revoked.status, 200, await revoked.clone().text());
    const local = await upload(1, type, record.id); assert.equal(local.status, 201, await local.clone().text());
    const localId = (await local.json() as { data: { id: string } }).data.id;
    assert.equal((await fetch(`${root}/attachments/${localId}`, { method: "DELETE", headers: headers(1) })).status, 204);
    assert.equal((await fetch(`${root}/attachments/${id}`, { method: "DELETE", headers: headers(0) })).status, 204);
  }
}
