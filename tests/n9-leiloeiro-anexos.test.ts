import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
import { app } from "../src/app.js";
import { signAccessToken } from "../src/modules/auth/index.js";
import { getMemoryLetterCadastrosRepositoryForTests, resetLetterCadastrosRuntimeForTests } from "../src/modules/letter-cadastros/letter-cadastros.service.js";
import { resetAttachmentRuntimeForTests } from "../src/modules/attachments/attachment.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { PNG_BYTES } from "./helpers/upload-fixtures.js";

for (const kind of ["official_authority_seal", "official_signatory_signature"] as const) {
  test(`T-ANX-09/11 · ${kind}: leitura da filial não autoriza escrita`, async () => {
    resetLetterCadastrosRuntimeForTests(); resetAttachmentRuntimeForTests();
    const tenantId = randomUUID(), org = randomUUID(), yardUser = randomUUID(), branchUser = randomUUID(), branchId = randomUUID();
    const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId, branchId, yardGroupId: randomUUID(), name: "Pátio", address: "Rua", timezone: "America/Sao_Paulo" });
    const scopes = getMemoryUserAccessScopeStoreForTests();
    for (const [userId, scopeType, resourceId] of [[org,"ORGANIZATION",null],[yardUser,"YARD",yard.id],[branchUser,"BRANCH",branchId]] as const)
      await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType, resourceId }] });
    const repo = getMemoryLetterCadastrosRepositoryForTests();
    const make = async (branch: string) => kind === "official_authority_seal"
      ? repo.createSeal({ tenantId, branchId: branch, authorityUnitId: randomUUID(), roleTitle: "Autoridade", attachmentId: null, status: "ACTIVE", authorizedFrom: new Date(), authorizedUntil: null, actorUserId: org })
      : repo.createSignatory({ tenantId, branchId: branch, authorityUnitId: null, signatoryRole: "AUTHORITY", documentType: "NOTIFICATION_LETTER", fullName: "Nome", position: "Cargo", registrationNumber: null, functionalCard: null, attachmentId: null, status: "ACTIVE", validFrom: new Date(), validUntil: new Date("2028-01-01"), actorUserId: org });
    const local = await make(branchId);
    const outside = await make(randomUUID());
    const route = kind === "official_authority_seal" ? "authority-seals" : "signatories";
    const patch = kind === "official_authority_seal" ? { role_title: "Novo papel" } : { full_name: "Novo nome" };
    const server = app.listen(0); await new Promise<void>(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const role = kind === "official_authority_seal" ? "manager" : "tenant_admin";
    // As rotas de anexo só aceitam ator autenticado (P-SEG-ROTAS-ANEXOS-SEM-ATOR): cabeçalho solto recebe 401.
    const tokens = new Map<string, string>();
    for (const userId of [org, yardUser, branchUser])
      tokens.set(userId, await signAccessToken({ user_id: userId, tenant_id: tenantId, email: `${userId}@example.com`, roles: [role] }));
    const signedHeaders = (userId: string) => ({ authorization: `Bearer ${tokens.get(userId)}` });
    const headers = (userId: string) => ({ "x-tenant-id": tenantId, "x-user-id": userId, "x-roles": role });
    const upload = (userId: string, entityId: string) => { const form = new FormData(); form.set("entity_type",kind); form.set("entity_id",entityId); form.set("file",new Blob([new Uint8Array(PNG_BYTES)],{type:"image/png"}),"imagem.png"); return fetch(`${base}/attachments`,{ method:"POST", headers:signedHeaders(userId), body:form }); };
    try {
      const initial = await upload(org, local.id); assert.equal(initial.status,201);
      const id = (await initial.json() as {data:{id:string}}).data.id;
      const request = (method: string, target: string, body?: object) => fetch(`${base}/letter-cadastros/${route}${target}`, {
        method,
        headers: { ...headers(yardUser), "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const deniedPatch = await request("PATCH", `/${local.id}`, patch);
      assert.equal(deniedPatch.status, 403, "quem vê a ficha, mas só tem alcance de pátio, não edita");
      const deniedBody = await deniedPatch.json();
      assert.equal(deniedBody.error.reason, "branch_write_forbidden");
      for (const response of [
        await request("DELETE", `/${local.id}`),
        await upload(yardUser, local.id),
        await fetch(`${base}/attachments/${id}`, { method: "DELETE", headers: signedHeaders(yardUser) }),
      ]) {
        assert.equal(response.status, 403);
        assert.deepEqual(await response.json(), deniedBody);
      }
      for (const method of ["PATCH", "DELETE"]) {
        const body = method === "PATCH" ? patch : undefined;
        const outOfReach = await request(method, `/${outside.id}`, body);
        const unknown = await request(method, `/${randomUUID()}`, body);
        assert.equal(outOfReach.status, 404);
        assert.equal(unknown.status, 404);
        assert.deepEqual(await outOfReach.json(), await unknown.json());
      }
      const refusedCreate = await request("POST", "", { ...patch, branch_id: branchId, authority_unit_id: randomUUID() });
      assert.equal(refusedCreate.status, 403);
      assert.deepEqual(await refusedCreate.json(), deniedBody);
      assert.equal((await fetch(`${base}/attachments/${id}/download`,{headers:signedHeaders(yardUser)})).status,200);
      assert.equal((await fetch(`${base}/attachments/${id}/download`,{headers:signedHeaders(org)})).status,200);
      const own = await upload(branchUser,local.id); assert.equal(own.status,201);
      const ownId = (await own.json() as {data:{id:string}}).data.id;
      assert.equal((await fetch(`${base}/attachments/${ownId}`,{method:"DELETE",headers:signedHeaders(branchUser)})).status,204);
      assert.equal((await fetch(`${base}/attachments/${id}`,{method:"DELETE",headers:signedHeaders(org)})).status,204);
    } finally { await new Promise<void>((resolve,reject) => server.close(e => e ? reject(e) : resolve())); }
  });
}
