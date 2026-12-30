import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import {
  desmontarMundoTriagem, montarMundoTriagem, noConsole, novaCredencial, novaUnidade, pessoa, type MundoTriagem,
} from "./helpers/triagem-mundo.js";
import { novaPessoa } from "./helpers/work-order-yard.js";

const databaseUrl = process.env.DATABASE_URL;
const entityType = "authority_removal_photo";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOIAgAAXABbdTws1wAAAABJRU5ErkJggg==", "base64");
const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AMv/Z",
  "base64",
);

type Photo = Awaited<ReturnType<typeof seedPhoto>>;

async function seedPhoto(
  m: MundoTriagem, root: string, target: { id: string; tenant_id: string },
  contentType = "image/png", status = "stored", deletedAt: Date | null = null,
) {
  const id = randomUUID();
  const storageKey = [target.tenant_id, entityType, target.id, `chave-privada-${id}.bin`].join("/");
  const bytes = contentType === "image/png" ? png : jpeg;
  const filePath = join(root, storageKey);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, bytes);
  await m.h.admin.attachment.create({
    data: {
      id, tenant_id: target.tenant_id, entity_type: entityType, entity_id: target.id,
      status, deleted_at: deletedAt, content_type: contentType, file_name: "nome-privado.bin",
      size_bytes: bytes.length, checksum_sha256: createHash("sha256").update(bytes).digest("hex"),
      storage_provider: "local", storage_key: storageKey, metadata: {},
      file_url: "https://balde-privado.invalid/objeto",
    },
  });
  return { id, contentType, bytes, storageKey };
}

async function expectList(response: Response, ...photos: Photo[]) {
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  const expected = photos.map((photo) => ({ photo_ref: photo.id, content_type: photo.contentType }));
  const { data, ...extra } = await response.json();
  assert.deepEqual(extra, {});
  assert.deepEqual(data.sort((a: { photo_ref: string }, b: { photo_ref: string }) => a.photo_ref.localeCompare(b.photo_ref)),
    expected.sort((a, b) => a.photo_ref.localeCompare(b.photo_ref)));
}

async function expectFile(response: Response, photo: Photo) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), photo.contentType);
  const fileName = photo.contentType === "image/png" ? "foto.png" : "foto.jpg";
  assert.equal(response.headers.get("content-disposition"), `attachment; filename="${fileName}"; filename*=UTF-8''${fileName}`);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  assert.equal(response.headers.get("location"), null);
  assert.equal(response.headers.get("content-length"), String(photo.bytes.length));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), photo.bytes);
}

if (!databaseUrl) {
  test("T-B2-04 exige PostgreSQL migrado", { skip: "Defina DATABASE_URL." });
} else {
  test("T-B2-04 HTTP: autoria, triagem, união, download verificado e anexos genéricos", async (t) => {
    Object.assign(process.env, {
      CORE_SAAS_PERSISTENCE: "prisma",
      LOG_LEVEL: "info",
      JWT_SECRET: process.env.JWT_SECRET || "dev-only-change-me",
      CHECKLIST_STORAGE_PROVIDER: "local",
      CHECKLIST_STORAGE_LOCAL_DIR: await mkdtemp(join(tmpdir(), "authority-photo-read-")),
    });
    const root = process.env.CHECKLIST_STORAGE_LOCAL_DIR!;
    const logs: string[] = [];
    const stdout = process.stdout.write;
    const stderr = process.stderr.write;
    function capture(stream: typeof process.stdout) {
      return function (chunk: string | Uint8Array, ...args: unknown[]) {
        logs.push(String(chunk));
        const callback = args.find((arg): arg is () => void => typeof arg === "function");
        callback?.();
        return true;
      } as typeof stream.write;
    }
    process.stdout.write = capture(process.stdout);
    process.stderr.write = capture(process.stderr);
    t.after(() => {
      process.stdout.write = stdout;
      process.stderr.write = stderr;
    });

    const m = await montarMundoTriagem(databaseUrl);
    t.after(() => desmontarMundoTriagem(m));
    const { env } = await import("../src/config/env.js");
    const { composeRuntimeApps } = await import("../src/runtime-apps.js");
    const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
    const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
    const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
    const { PrismaAuthorityMobileSessionRepository } = await import("../src/modules/authority/authority-mobile-session.repository.js");
    const { signAuthorityMobileSession } = await import("../src/modules/authority/authority-mobile.session.js");
    const { signAuthoritySession } = await import("../src/modules/portal-shared/index.js");
    const secret = "segredo-sintetico-da-leitura";
    const { portalApp } = composeRuntimeApps(
      new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())),
      { sessionSecret: secret, tenantId: m.org, minLatencyMs: 0 },
    );
    const app = portalApp.listen(0);
    t.after(() => closeServer(app));
    const mobileUrl = await getBaseUrl(app);

    const author = await novaCredencial(m, m.unidade);
    const colleague = await novaCredencial(m, m.unidade);
    const otherUnitId = await novaUnidade(m.h.admin, m.org, m.p1);
    const otherUnit = await novaCredencial(m, otherUnitId);
    const foreignTenant = { ...m, org: m.outraOrg };
    const foreignUnitId = await novaUnidade(m.h.admin, m.outraOrg, m.fora);
    const foreign = await novaCredencial(foreignTenant, foreignUnitId);
    const removal = (credential: string, yard: string | null, tenant = m.org, unit = m.unidade) =>
      m.h.admin.authorityRemovalRequest.create({
        data: { tenant_id: tenant, credential_id: credential, yard_id: yard, authority_unit_id: unit },
      });
    const principal = await removal(author, m.p1);
    const colleagueRow = await removal(colleague, m.p1);
    const offYardRow = await removal(author, m.p2);
    const noYardRow = await removal(author, null);
    const unrelated = await removal(author, m.p1);
    const foreignRow = await removal(foreign, m.fora, m.outraOrg, foreignUnitId);
    const mainPhoto = await seedPhoto(m, root, principal, "image/jpeg");
    const colleaguePhoto = await seedPhoto(m, root, colleagueRow);
    const offYardPhoto = await seedPhoto(m, root, offYardRow);
    const noYardPhoto = await seedPhoto(m, root, noYardRow);
    const unrelatedPhoto = await seedPhoto(m, root, unrelated);
    const foreignPhoto = await seedPhoto(m, root, foreignRow);
    const pending = await seedPhoto(m, root, principal, "image/png", "pending_review");
    const deleted = await seedPhoto(m, root, principal, "image/png", "stored", new Date());
    const photos = [mainPhoto, colleaguePhoto, offYardPhoto, noYardPhoto, unrelatedPhoto, foreignPhoto, pending, deleted];

    for (const origin of [colleagueRow, offYardRow, noYardRow]) {
      const merged = await noConsole(m, m.gestor, "POST", `/${origin.id}/merge`, { targetCallId: principal.id });
      assert.equal(merged.status, 200, JSON.stringify(merged.body));
    }
    assert.equal(await m.h.admin.authorityRemovalRequest.count({
      where: { tenant_id: m.org, merged_into_id: principal.id },
    }), 3);
    const marker = new Date("2026-12-28T00:00:00Z");
    await m.h.admin.authorityRemovalRequest.update({ where: { id: principal.id }, data: { new_info_at: marker } });

    const sessions = new PrismaAuthorityMobileSessionRepository(m.h.client);
    async function mobileSession(credentialId: string) {
      const jti = randomUUID();
      await sessions.create({ tenantId: m.org, jti });
      return { jti, header: { "x-authority-session": await signAuthorityMobileSession({ jti, tenantId: m.org, credentialId }, { secret }) } };
    }
    const authorSession = await mobileSession(author);
    const mobileHeaders = [authorSession.header, (await mobileSession(colleague)).header, (await mobileSession(otherUnit)).header];
    const webHeaders = await Promise.all([author, colleague, otherUnit].map(async (credentialId) => ({
      authorization: `Bearer ${await signAuthoritySession({ credentialId }, { secret: env.PORTAL_AUTHORITY_SESSION_SECRET })}`,
    })));
    const fromMobile = (target: string, headers: HeadersInit, photo?: string) =>
      fetch(`${mobileUrl}/portal/v1/authority-mobile/removals/${target}/photos${photo ? `/${photo}` : ""}`, { headers });
    const fromWeb = (target: string, headers: HeadersInit, photo?: string) =>
      fetch(`${m.portal}/portal/v1/authority/removals/${target}/photos${photo ? `/${photo}` : ""}`, { headers });

    for (const [read, headers] of [[fromMobile, mobileHeaders], [fromWeb, webHeaders]] as const) {
      const [authorHeader, colleagueHeader, outsiderHeader] = headers;
      await expectList(await read(principal.photo_target_ref, authorHeader!), mainPhoto);
      await expectList(await read(colleagueRow.photo_target_ref, colleagueHeader!), colleaguePhoto);
      await expectFile(await read(principal.photo_target_ref, authorHeader!, mainPhoto.id), mainPhoto);
      await expectFile(await read(colleagueRow.photo_target_ref, colleagueHeader!, colleaguePhoto.id), colleaguePhoto);
      assert.equal((await read(principal.photo_target_ref, {})).status, 401);
      const absent = await read(randomUUID(), authorHeader!);
      assert.equal(absent.status, 404);
      const notFound = await absent.json();
      for (const response of [
        await read(principal.photo_target_ref, colleagueHeader!),
        await read(principal.photo_target_ref, colleagueHeader!, mainPhoto.id),
        await read(principal.photo_target_ref, outsiderHeader!),
        await read(colleagueRow.photo_target_ref, authorHeader!),
        await read(foreignRow.photo_target_ref, authorHeader!),
        ...await Promise.all([colleaguePhoto, unrelatedPhoto, foreignPhoto, pending, deleted]
          .map((photo) => read(principal.photo_target_ref, authorHeader!, photo.id))),
      ]) {
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), notFound);
      }
    }

    const authorWeb = webHeaders[0]!;
    const moveAuthor = (authority_unit_id: string) => m.h.admin.authorityCredential.update({
      where: { id: author },
      data: { authority_unit_id },
    });
    await moveAuthor(otherUnitId);
    for (const photo of [undefined, mainPhoto.id]) {
      const denied = await fromWeb(principal.photo_target_ref, authorWeb, photo);
      assert.equal(denied.status, 404);
      assert.deepEqual(await denied.json(), { error: { code: "NOT_FOUND" } });
    }
    await moveAuthor(m.unidade);
    await expectList(await fromWeb(principal.photo_target_ref, authorWeb), mainPhoto);
    await expectFile(await fromWeb(principal.photo_target_ref, authorWeb, mainPhoto.id), mainPhoto);

    const triageA = await pessoa(m, "operator", { patios: [m.p1] });
    const triageB = await pessoa(m, "operator", { patios: [m.p2] });
    const triageBoth = await pessoa(m, "operator", { patios: [m.p1, m.p2] });
    const viewer = await pessoa(m, "viewer", { patios: [m.p1] });
    const foreignViewer = await novaPessoa(m.h, m.outraOrg, "manager", "empresa");
    const paths = `/api/v1/authority-removals/${principal.id}/photos`;
    const triage = (who: typeof triageA, photo?: string, parent = paths) =>
      fetch(m.h.baseUrl + parent + (photo ? `/${photo}` : ""), { headers: who.headers });
    const detail = await noConsole(m, viewer, "GET", `/${principal.id}`);
    assert.equal(detail.status, 200);
    assert.doesNotMatch(JSON.stringify(detail.body), /photo_ref|photoTargetRef|photo_target_ref|photo_count/);
    assert.equal((await triage(viewer)).status, 403);
    assert.equal((await triage(viewer, mainPhoto.id)).status, 403);
    await expectList(await triage(triageA), mainPhoto, colleaguePhoto, noYardPhoto);
    await expectFile(await triage(triageA, mainPhoto.id), mainPhoto);
    await expectFile(await triage(triageA, noYardPhoto.id), noYardPhoto);
    await expectList(await triage(triageBoth), mainPhoto, colleaguePhoto, offYardPhoto, noYardPhoto);
    await expectFile(await triage(triageBoth, offYardPhoto.id), offYardPhoto);
    for (const who of [triageB, foreignViewer]) {
      assert.equal((await triage(who)).status, 404);
      assert.equal((await triage(who, mainPhoto.id)).status, 404);
    }
    for (const photo of [offYardPhoto, unrelatedPhoto, foreignPhoto, pending, deleted]) {
      assert.equal((await triage(triageA, photo.id)).status, 404);
    }
    assert.equal((await triage(triageA, mainPhoto.id, `/api/v1/authority-removals/${unrelated.id}/photos`)).status, 404);
    assert.deepEqual((await m.h.admin.authorityRemovalRequest.findUniqueOrThrow({ where: { id: principal.id } })).new_info_at, marker);

    const generic = m.h.baseUrl + "/api/v1/attachments";
    const genericHeaders = m.gestor.headers;
    const snapshot = () => m.h.admin.attachment.findMany({
      where: { tenant_id: m.org, entity_type: entityType, entity_id: principal.id }, orderBy: { id: "asc" },
    });
    const before = await snapshot();
    const form = new FormData();
    form.append("entityType", entityType);
    form.append("entityId", principal.id);
    form.append("file", new Blob([Uint8Array.from(png)], { type: "image/png" }), "foto.png");
    assert.equal((await fetch(`${generic}?entityType=${entityType}&entityId=${principal.id}`, { headers: genericHeaders })).status, 422);
    assert.equal((await fetch(`${generic}/${mainPhoto.id}/download`, { headers: genericHeaders })).status, 404);
    assert.equal((await fetch(generic, { method: "POST", headers: genericHeaders, body: form })).status, 422);
    assert.equal((await fetch(`${generic}/${mainPhoto.id}`, { method: "DELETE", headers: genericHeaders })).status, 404);
    assert.deepEqual(await snapshot(), before);
    await expectFile(await triage(triageA, mainPhoto.id), mainPhoto);

    const missingKey = `${mainPhoto.storageKey}.ausente`;
    await m.h.admin.attachment.update({ where: { id: mainPhoto.id }, data: { storage_key: missingKey } });
    for (const response of [
      await fromMobile(principal.photo_target_ref, authorSession.header, mainPhoto.id),
      await fromWeb(principal.photo_target_ref, webHeaders[0]!, mainPhoto.id),
      await triage(triageA, mainPhoto.id),
    ]) {
      assert.equal(response.status, 503);
      assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
      assert.deepEqual(await response.json(), { error: { code: "PHOTO_STORAGE_UNAVAILABLE" } });
    }
    const output = logs.join("");
    assert.equal(output.split("Não foi possível ler a foto de remoção no armazenamento.").length - 1, 3);
    for (const secret of [root, missingKey, "chave-privada-", "nome-privado", "balde-privado", ...photos.map((photo) => photo.storageKey)]) {
      assert.ok(!output.includes(secret), "o log contém dados internos do armazenamento");
    }

    const { location_notice_version, location_notice_accepted_at } = await m.h.admin.authorityCredential.findUniqueOrThrow({
      where: { id: author },
    });
    await m.h.admin.authorityCredential.update({
      where: { id: author },
      data: { location_notice_version: null, location_notice_accepted_at: null },
    });
    for (const photo of [undefined, mainPhoto.id]) {
      const gated = await fromWeb(principal.photo_target_ref, webHeaders[0]!, photo);
      assert.equal(gated.status, 403);
      assert.equal((await gated.json()).error.code, "LOCATION_NOTICE_REQUIRED");
    }
    await m.h.admin.authorityCredential.update({
      where: { id: author },
      data: { location_notice_version, location_notice_accepted_at },
    });

    await sessions.revoke(m.org, authorSession.jti, new Date());
    assert.equal((await fromMobile(principal.photo_target_ref, authorSession.header, mainPhoto.id)).status, 401);
  });
}
