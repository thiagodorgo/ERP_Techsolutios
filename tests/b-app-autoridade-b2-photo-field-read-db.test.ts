import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { desmontarMundoTriagem, montarMundoTriagem, noConsole, novaCredencial, novaUnidade, pessoa } from "./helpers/triagem-mundo.js";
import { novaPessoa } from "./helpers/work-order-yard.js";

const databaseUrl = process.env.DATABASE_URL;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOIAgAAXABbdTws1wAAAABJRU5ErkJggg==", "base64");
const entityType = "authority_removal_photo";
const notFound = { error: { code: "NOT_FOUND" } };
type Photo = { id: string; storageKey: string };

if (!databaseUrl) {
  test("T-B2-04 campo requer PostgreSQL migrado", { skip: "backend-postgres fornece DATABASE_URL" });
} else {
  test("T-B2-04 campo: lista e baixa apenas fotos vinculadas à OS atualmente atribuída", async (t) => {
    const storage = await mkdtemp(join(tmpdir(), "authority-photo-field-"));
    Object.assign(process.env, {
      CORE_SAAS_PERSISTENCE: "prisma",
      JWT_SECRET: process.env.JWT_SECRET || "dev-only-change-me",
      CHECKLIST_STORAGE_PROVIDER: "local",
      CHECKLIST_STORAGE_LOCAL_DIR: storage,
      LOG_LEVEL: "info",
    });
    // Pino escolhe o destino na importação do aplicativo.
    const logs: string[] = [];
    const stdout = process.stdout.write;
    let captureLogs = false;
    process.stdout.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
      if (captureLogs) logs.push(String(chunk));
      return Reflect.apply(stdout, process.stdout, [chunk, ...args]);
    }) as typeof stdout;
    t.after(() => { process.stdout.write = stdout; });

    const m = await montarMundoTriagem(databaseUrl);
    t.after(() => desmontarMundoTriagem(m));
    const db = m.h.admin;
    const mixed = await pessoa(m, "field_technician", "empresa");
    const successor = await pessoa(m, "technician", "nenhum");
    const broadOnly = await pessoa(m, "tenant_admin", "empresa");
    const noRead = await pessoa(m, "field_technician", "nenhum");
    const noMobile = await pessoa(m, "field_technician", "nenhum");
    const foreign = await novaPessoa(m.h, m.outraOrg, "field_technician", "nenhum");
    const managerRole = await db.role.findFirstOrThrow({ where: { tenant_id: m.org, key: "manager" } });
    await db.userRoleAssignment.create({ data: { tenant_id: m.org, user_id: mixed.userId, role_id: managerRole.id } });
    const profile = await db.operatorProfile.create({ data: { tenant_id: m.org, user_id: mixed.userId } });

    for (const [person, key] of [[noRead, "work_orders:read"], [noMobile, "mobile:tow:access"]] as const) {
      const permission = await db.permission.findUniqueOrThrow({ where: { key } });
      await db.userPermissionGrant.create({
        data: {
          tenant_id: m.org, user_id: person.userId, permission_id: permission.id,
          effect: "deny", reason: "Fixture de leitura de campo", created_by: person.userId, updated_by: person.userId,
        },
      });
    }
    const seedOrder = (assigned_operator_id: string, tenant_id = m.org, yard_id = m.p1) =>
      db.workOrder.create({
        data: {
          tenant_id, yard_id, assigned_operator_id, code: randomUUID(), title: "OS sintética",
          customer_name: "Cliente sintético", customer_document: "documento-sintético",
        },
      });
    const order = await seedOrder(profile.id);
    const otherOrder = await seedOrder(mixed.userId);
    const emptyOrder = await seedOrder(mixed.userId);
    const foreignOrder = await seedOrder(foreign.userId, m.outraOrg, m.fora);
    const author = await novaCredencial(m, m.unidade);
    const foreignAuthor = await novaCredencial({ h: m.h, org: m.outraOrg }, await novaUnidade(db, m.outraOrg, m.fora));
    const seedRequest = (yard_id: string, credential_id = author, tenant_id = m.org) =>
      db.authorityRemovalRequest.create({ data: { tenant_id, credential_id, yard_id } });

    async function seedPhoto(
      entityId: string, { tenantId = m.org, type = entityType, status = "stored", deletedAt = null as Date | null,
        contentType = "image/png" } = {},
    ): Promise<Photo> {
      const id = randomUUID();
      const storageKey = [tenantId, type, entityId, `chave-privada-${id}.bin`].join("/");
      const path = join(storage, storageKey);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, png);
      await db.attachment.create({
        data: {
          id, tenant_id: tenantId, entity_type: type, entity_id: entityId, status, deleted_at: deletedAt,
          content_type: contentType, file_name: "nome-privado.bin", size_bytes: png.length,
          checksum_sha256: createHash("sha256").update(png).digest("hex"),
          storage_provider: "local", storage_key: storageKey, metadata: {}, file_url: "https://balde-privado.invalid/objeto",
        },
      });
      return { id, storageKey };
    }

    const principal = await seedRequest(m.p1);
    const intermediate = await seedRequest(m.p1);
    const origin = await seedRequest(m.p2);
    const unrelated = await seedRequest(m.p1);
    const otherCall = await seedRequest(m.p1);
    const foreignCall = await seedRequest(m.fora, foreignAuthor, m.outraOrg);
    const mainPhoto = await seedPhoto(principal.id);
    const intermediatePhoto = await seedPhoto(intermediate.id);
    const originPhoto = await seedPhoto(origin.id);
    const loosePhoto = await seedPhoto(unrelated.id);
    const otherPhoto = await seedPhoto(otherCall.id);
    const foreignPhoto = await seedPhoto(foreignCall.id, { tenantId: m.outraOrg });
    const genericPhoto = await seedPhoto(principal.id, { type: "work_order" });
    const pending = await seedPhoto(principal.id, { status: "pending_review" });
    const deleted = await seedPhoto(principal.id, { deletedAt: new Date() });
    const wrongMime = await seedPhoto(principal.id, { contentType: "application/octet-stream" });

    for (const [from, to] of [[origin, intermediate], [intermediate, principal]] as const) {
      const merged = await noConsole(m, m.gestor, "POST", `/${from.id}/merge`, { targetCallId: to.id });
      assert.equal(merged.status, 200, JSON.stringify(merged.body));
    }
    for (const [call, workOrder] of [[principal, order], [otherCall, otherOrder], [foreignCall, foreignOrder]] as const) {
      await db.authorityRemovalRequest.update({
        where: { id: call.id },
        data: { work_order_id: workOrder.id, status: "DISPATCHED" },
      });
    }

    const fromField = (orderId: string, headers: HeadersInit, photo?: string) =>
      fetch(`${m.h.baseUrl}/api/v1/work-orders/${orderId}/authority-removal-photos${photo ? `/${photo}` : ""}`, { headers });

    async function expectList(id: string, headers: HeadersInit, ...photos: Photo[]) {
      const response = await fromField(id, headers);
      assert.equal(response.status, 200, await response.clone().text());
      assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
      const { data, ...extra } = await response.json();
      assert.deepEqual(extra, {});
      assert.deepEqual(
        data.sort((a: { photo_ref: string }, b: { photo_ref: string }) => a.photo_ref.localeCompare(b.photo_ref)),
        photos.map(({ id }) => ({ photo_ref: id, content_type: "image/png" })).sort((a, b) => a.photo_ref.localeCompare(b.photo_ref)),
      );
    }

    async function expectFile(id: string, headers: HeadersInit, photo: Photo) {
      const response = await fromField(id, headers, photo.id);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/png");
      assert.equal(response.headers.get("content-disposition"), `attachment; filename="foto.png"; filename*=UTF-8''foto.png`);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("content-length"), String(png.length));
      assert.equal(response.headers.get("location"), null);
      assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    }

    async function expectMissing(response: Response, label: string) {
      assert.equal(response.status, 404, label);
      assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/, label);
      assert.deepEqual(await response.json(), notFound, label);
    }

    async function expectDenied(id: string, headers: HeadersInit, photo: Photo, label: string) {
      await expectMissing(await fromField(id, headers), `${label}: lista`);
      await expectMissing(await fromField(id, headers, photo.id), `${label}: download`);
    }

    await expectList(order.id, mixed.headers, mainPhoto, intermediatePhoto, originPhoto);
    for (const photo of [mainPhoto, intermediatePhoto, originPhoto]) await expectFile(order.id, mixed.headers, photo);
    await expectList(otherOrder.id, mixed.headers, otherPhoto);
    await expectList(emptyOrder.id, mixed.headers);
    await expectList(foreignOrder.id, foreign.headers, foreignPhoto);
    await expectFile(foreignOrder.id, foreign.headers, foreignPhoto);
    for (const photo of [loosePhoto, otherPhoto, foreignPhoto, genericPhoto, pending, deleted, wrongMime]) {
      await expectMissing(await fromField(order.id, mixed.headers, photo.id), "anexo fora da seleção");
    }
    await expectMissing(await fromField(otherOrder.id, mixed.headers, mainPhoto.id), "foto aberta por outra OS própria");
    await expectDenied(order.id, successor.headers, mainPhoto, "OS alheia");
    await expectDenied(foreignOrder.id, mixed.headers, foreignPhoto, "OS de outra organização");
    await expectDenied(randomUUID(), mixed.headers, mainPhoto, "OS inexistente");
    for (const photo of [undefined, mainPhoto.id]) {
      assert.equal((await fromField(order.id, {}, photo)).status, 401, "sessão ausente");
    }

    await db.workOrder.update({ where: { id: order.id }, data: { assigned_operator_id: successor.userId } });
    const ordinaryRead = await fetch(`${m.h.baseUrl}/api/v1/work-orders/${order.id}`, { headers: mixed.headers });
    assert.equal(ordinaryRead.status, 200, "o papel amplo ainda abre a OS depois do repasse");
    const detail = await ordinaryRead.text();
    assert.doesNotMatch(detail, /photo_ref|photo_target_ref|photoTargetRef|photo_count/);
    await expectDenied(order.id, mixed.headers, mainPhoto, "papel misto após repasse");
    await expectList(order.id, successor.headers, mainPhoto, intermediatePhoto, originPhoto);
    await expectFile(order.id, successor.headers, mainPhoto);

    const missingKey = `${mainPhoto.storageKey}.ausente`;
    captureLogs = true;
    try {
      await expectFile(order.id, successor.headers, mainPhoto);
      await db.attachment.update({ where: { id: mainPhoto.id }, data: { storage_key: missingKey } });
      const response = await fromField(order.id, successor.headers, mainPhoto.id);
      assert.equal(response.status, 503);
      assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
      assert.deepEqual(await response.json(), { error: { code: "PHOTO_STORAGE_UNAVAILABLE" } });
    } finally {
      captureLogs = false;
    }
    const output = logs.join("");
    assert.match(output, /Não foi possível ler a foto de remoção no armazenamento/);
    for (const privateValue of [storage, missingKey, mainPhoto.storageKey, "chave-privada-", "nome-privado", "balde-privado"]) {
      assert.ok(!output.includes(privateValue), "o log contém dados internos do armazenamento");
    }
    for (const [person, label] of [[broadOnly, "sem papel de campo"], [noRead, "sem leitura"], [noMobile, "sem acesso móvel"]] as const) {
      await db.workOrder.update({ where: { id: otherOrder.id }, data: { assigned_operator_id: person.userId } });
      await expectDenied(otherOrder.id, person.headers, otherPhoto, label);
    }
  });
}
