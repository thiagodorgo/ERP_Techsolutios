import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import test, { after } from "node:test";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import {
  desmontarMundoTriagem, linha, montarMundoTriagem, noConsole, novaCredencial, novaPlaca, type MundoTriagem,
} from "./helpers/triagem-mundo.js";
const databaseUrl = process.env.DATABASE_URL;
const SECRET = "segredo-sintetico-do-upload";
const ROUTE = "/portal/v1/authority-mobile/removals";
const TYPE = "authority_removal_photo";
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// Imagens sintéticas monocromáticas de 1 × 1 pixel, integralmente decodificáveis.
const JPEG_BYTES = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AMv/Z",
  "base64",
);
const PNG_BYTES = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mOIAgAAXABbdTws1wAAAABJRU5ErkJggg==", "base64");

if (!databaseUrl) {
  test("T-B2-02: upload exige PostgreSQL migrado", { skip: "Defina DATABASE_URL." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  process.env.CHECKLIST_STORAGE_PROVIDER = "local";
  process.env.CHECKLIST_STORAGE_ALLOWED_MIME_TYPES = "image/jpeg,image/png";
  const storage = await mkdtemp(join(tmpdir(), "authority-removal-photos-"));
  process.env.CHECKLIST_STORAGE_LOCAL_DIR = storage;

  let world: Promise<MundoTriagem> | undefined;
  const getWorld = () => (world ??= montarMundoTriagem(databaseUrl));
  after(async () => {
    const m = await world?.catch(() => undefined);
    if (m) {
      try {
        const { deleteStoredAttachmentFile } = await import("../src/modules/attachments/attachment.storage.js");
        const files = await readdir(storage, { recursive: true, withFileTypes: true });
        for (const file of files) {
          if (!file.isFile()) continue;
          await deleteStoredAttachmentFile(relative(storage, join(file.parentPath, file.name)).split(sep).join("/"));
        }
      } finally {
        await desmontarMundoTriagem(m);
      }
    }
  });

  async function withApp<T>(m: MundoTriagem, run: (url: string) => Promise<T>): Promise<T> {
    const { composeRuntimeApps } = await import("../src/runtime-apps.js");
    const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
    const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
    const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
    const { FakeEvidenceScanner } = await import("../src/modules/evidence/evidence-storage.js");
    const { setEvidenceScannerForTests, resetEvidenceScannerForTests } = await import("../src/modules/evidence/evidence-scanner.factory.js");
    setEvidenceScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
    const { portalApp } = composeRuntimeApps(
      new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())),
      { sessionSecret: SECRET, tenantId: m.org, minLatencyMs: 0 },
    );
    const server = portalApp.listen(0);
    try {
      return await run(await getBaseUrl(server));
    } finally {
      await closeServer(server);
      resetEvidenceScannerForTests();
    }
  }

  async function session(m: MundoTriagem, credentialId: string) {
    const { PrismaAuthorityMobileSessionRepository } = await import("../src/modules/authority/authority-mobile-session.repository.js");
    const { signAuthorityMobileSession } = await import("../src/modules/authority/authority-mobile.session.js");
    const jti = randomUUID();
    await new PrismaAuthorityMobileSessionRepository(m.h.client).create({ tenantId: m.org, jti });
    return signAuthorityMobileSession({ jti, tenantId: m.org, credentialId }, { secret: SECRET });
  }

  async function removal(app: string, token: string, input: object) {
    const response = await fetch(app + ROUTE, {
      method: "POST", headers: { "content-type": "application/json", "x-authority-session": token },
      body: JSON.stringify(input),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.match(body.data.photo_target_ref, UUID);
    return body.data.photo_target_ref as string;
  }

  async function upload(app: string, token: string, ref: string, action: string, png = false) {
    const form = new FormData();
    form.append("photo_client_action_id", action);
    form.append("file", new Blob([Uint8Array.from(png ? PNG_BYTES : JPEG_BYTES)], {
      type: png ? "image/png" : "image/jpeg",
    }), "original-interno");
    const response = await fetch(`${app}${ROUTE}/${ref}/photos`, {
      method: "POST", headers: { "x-authority-session": token }, body: form,
    });
    return { status: response.status, body: await response.json() };
  }

  function stored(result: Awaited<ReturnType<typeof upload>>, ref = result.body.data?.photo_ref as string) {
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.match(ref, UUID);
    assert.deepEqual(result.body, { data: { status: "stored", photo_ref: ref } });
    return ref;
  }

  function error(result: Awaited<ReturnType<typeof upload>>, status: number, code: string) {
    assert.deepEqual(result, { status, body: { error: { code } } });
  }

  async function rowId(m: MundoTriagem, ref: string) {
    const row = await m.h.admin.authorityRemovalRequest.findFirstOrThrow({
      where: { tenant_id: m.org, photo_target_ref: ref }, select: { id: true },
    });
    return row.id;
  }

  async function merge(m: MundoTriagem, from: string, to: string) {
    const result = await noConsole(m, m.gestor, "POST", `/${from}/merge`, { targetCallId: to });
    assert.equal(result.status, 200, JSON.stringify(result.body));
  }

  const rows = (m: MundoTriagem, id: string) => m.h.admin.attachment.findMany({
    where: { tenant_id: m.org, entity_type: TYPE, entity_id: id }, orderBy: { id: "asc" },
  });

  async function objects(m: MundoTriagem, id: string) {
    return (await readdir(join(storage, m.org, TYPE, id)).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== "ENOENT") throw cause;
      return [];
    })).sort();
  }

  async function waitingForRemoval(m: MundoTriagem, blocker: number, done: () => boolean): Promise<boolean> {
    const deadline = Date.now() + 12_000;
    while (!done() && Date.now() < deadline) {
      const [waiter] = await m.h.admin.$queryRaw<Array<{ query: string }>>`
        SELECT query FROM pg_stat_activity
        WHERE ${blocker}::int = ANY(pg_blocking_pids(pid))
          AND query LIKE '%authority_removal_requests%FOR UPDATE%'`;
      if (waiter) return true;
    }
    return false;
  }

  test("T-B2-02 · flag desligada recusa a foto e o pedido continua disponível", async () => {
    const m = await getWorld();
    const credential = await novaCredencial(m, m.unidade);
    const token = await session(m, credential);
    await withApp(m, async (app) => {
      const request = { client_action_id: randomUUID() };
      const ref = await removal(app, token, request);
      const id = await rowId(m, ref);
      const action = randomUUID();

      error(await upload(app, token, ref, action), 403, "FORBIDDEN");
      assert.deepEqual(await rows(m, id), []);
      assert.deepEqual(await objects(m, id), []);
      assert.equal(await removal(app, token, request), ref);

      await m.h.admin.authorityCredential.update({
        where: { id: credential }, data: { can_upload_photos: true },
      });
      const photoRef = stored(await upload(app, token, ref, action));
      const savedObjects = await objects(m, id);
      assert.equal(savedObjects.length, 1);

      await m.h.admin.authorityCredential.update({
        where: { id: credential }, data: { can_upload_photos: false },
      });
      error(await upload(app, token, ref, action), 403, "FORBIDDEN");
      error(await upload(app, token, ref, randomUUID()), 403, "FORBIDDEN");
      assert.deepEqual((await rows(m, id)).map(({ id }) => id), [photoRef]);
      assert.deepEqual(await objects(m, id), savedObjects);
    });
  });

  test("T-B2-02 / T-07: JPEG em A sobrevive à união A→B, com a mesma referência e um único objeto", async () => {
    const m = await getWorld();
    const token = await session(m, await novaCredencial(m, m.unidade, undefined, true));
    const a = { client_action_id: randomUUID() };
    const b = { client_action_id: randomUUID(), plate: novaPlaca() };
    const action = randomUUID();
    const first = await withApp(m, async (app) => {
      const aRef = await removal(app, token, a);
      const bRef = await removal(app, token, b);
      assert.notEqual(aRef, bRef);
      // A primeira resposta fica fora do cliente que fará o replay.
      const photoRef = stored(await upload(app, token, aRef, action));
      const [aId, bId] = await Promise.all([rowId(m, aRef), rowId(m, bRef)]);
      await merge(m, aId, bId);
      return { aRef, aId, bId, photoRef };
    });
    await withApp(m, async (app) => {
      const replayed = await removal(app, token, a);
      assert.equal(replayed, first.aRef);
      stored(await upload(app, token, replayed, action), first.photoRef);
      error(await upload(app, token, replayed, action, true), 409, "photo_action_conflict");
      const [attachment] = await rows(m, first.aId);
      assert.deepEqual((await rows(m, first.aId)).map(({ id }) => id), [first.photoRef]);
      assert.deepEqual(await rows(m, first.bId), []);
      assert.deepEqual(await objects(m, first.bId), []);
      assert.equal((await objects(m, first.aId)).length, 1);
      assert.equal(attachment?.status, "stored");
      assert.equal(attachment?.content_type, "image/jpeg");
      assert.equal(attachment?.file_name, "foto.jpg");
      assert.equal(attachment?.checksum_sha256, createHash("sha256").update(JPEG_BYTES).digest("hex"));
      assert.ok(attachment?.storage_key);
      assert.deepEqual(await readFile(join(storage, attachment.storage_key)), JPEG_BYTES);
    });
  });

  test("T-B2-05 legado: recibo e upload permanecem em A após A→B→C, com B anterior a A", async () => {
    const m = await getWorld();
    const token = await session(m, await novaCredencial(m, m.unidade, undefined, true));
    const a = { client_action_id: randomUUID(), location: "Rua de A" };
    const h2 = { ...a, location: "Complemento anterior à b2" };
    const action = randomUUID();
    const first = await withApp(m, async (app) => {
      const bRef = await removal(app, token, { client_action_id: randomUUID() });
      const aRef = await removal(app, token, a);
      assert.equal(await removal(app, token, h2), aRef);
      const cRef = await removal(app, token, { client_action_id: randomUUID() });
      const [aId, bId, cId] = await Promise.all([aRef, bRef, cRef].map((ref) => rowId(m, ref)));
      await merge(m, aId, bId);
      await m.h.admin.$executeRaw`
        UPDATE authority_removal_requests r
        SET requested_at = CASE WHEN r.id = ${bId}::uuid THEN '2026-12-01T10:00:00Z'::timestamptz ELSE r.requested_at END,
            joined_entries = (SELECT jsonb_agg(item - 'photoTargetRef' ORDER BY ord)
              FROM jsonb_array_elements(r.joined_entries) WITH ORDINALITY AS e(item, ord))
        WHERE r.tenant_id = ${m.org}::uuid AND r.id IN (${aId}::uuid, ${bId}::uuid)`;
      const recovered = await removal(app, token, h2);
      assert.equal(recovered, aRef);
      const photoRef = stored(await upload(app, token, recovered, action, true));
      await merge(m, bId, cId);
      return { aRef, aId, bId, cId, photoRef };
    });
    await withApp(m, async (app) => {
      const recovered = await removal(app, token, h2);
      assert.equal(recovered, first.aRef);
      stored(await upload(app, token, recovered, action, true), first.photoRef);
      assert.deepEqual((await rows(m, first.aId)).map(({ id }) => id), [first.photoRef]);
      assert.deepEqual(await rows(m, first.bId), []);
      assert.deepEqual(await rows(m, first.cId), []);
      assert.equal((await objects(m, first.aId)).length, 1);
      assert.equal((await linha(m, first.cId)).joined_entries.find((entry) => entry.fields.address === h2.location)?.photoTargetRef, first.aRef);
    });
  });

  test("T-B2-02: sessão e posse, inclusive outra credencial da unidade, são conferidas antes do multipart", async () => {
    const m = await getWorld();
    const author = await novaCredencial(m, m.unidade, undefined, true);
    const token = await session(m, author);
    const another = await session(m, await novaCredencial(m, m.unidade, undefined, true));
    await withApp(m, async (app) => {
      const ref = await removal(app, token, { client_action_id: randomUUID() });
      const id = await rowId(m, ref);
      async function malformed(candidate: string, target: string) {
        const response = await fetch(`${app}${ROUTE}/${target}/photos`, {
          method: "POST", headers: { "content-type": "multipart/form-data", "x-authority-session": candidate },
          body: "multipart sem boundary",
        });
        return { status: response.status, body: await response.json() };
      }
      error(await malformed("sessao-invalida", ref), 401, "SESSION_INVALID");
      error(await malformed(another, ref), 404, "NOT_FOUND");
      error(await malformed(token, randomUUID()), 404, "NOT_FOUND");
      error(await malformed(token, "ref-invalida"), 404, "NOT_FOUND");
      error(await malformed(token, ref), 400, "invalid_multipart");
      await m.h.admin.authorityCredential.update({ where: { id: author }, data: { status: "SUSPENDED" } });
      error(await malformed(token, ref), 404, "NOT_FOUND");
      assert.deepEqual(await rows(m, id), []);
      assert.deepEqual(await objects(m, id), []);
    });
  });

  test("T-B2-02 / M-B2-02 / M-14: dois envios disputam a última vaga, sob a trava da linha autora", async () => {
    const m = await getWorld();
    const token = await session(m, await novaCredencial(m, m.unidade, undefined, true));
    await withApp(m, async (app) => {
      const ref = await removal(app, token, { client_action_id: randomUUID() });
      const id = await rowId(m, ref);
      const originalAction = randomUUID();
      const originalRef = stored(await upload(app, token, ref, originalAction, true));
      for (const action of [randomUUID(), randomUUID()]) stored(await upload(app, token, ref, action));

      let settled = 0;
      const pending: ReturnType<typeof upload>[] = [];
      let queued = false;
      try {
        queued = await m.h.admin.$transaction(async (tx) => {
          const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
          await tx.$queryRaw`SELECT id FROM authority_removal_requests
            WHERE tenant_id = ${m.org}::uuid AND id = ${id}::uuid FOR UPDATE`;
          for (const action of [randomUUID(), randomUUID()]) {
            const request = upload(app, token, ref, action).finally(() => { settled += 1; });
            void request.catch(() => undefined);
            pending.push(request);
          }
          return waitingForRemoval(m, pid, () => settled === 2);
        }, { timeout: 15_000 });
      } finally {
        await Promise.allSettled(pending);
      }
      const results = await Promise.all(pending);
      assert.equal(queued, true, "M-14: um envio deve aguardar exatamente a linha autora antes de ocupar a vaga");
      assert.deepEqual(results.map(({ status }) => status).sort(), [200, 422]);
      stored(results.find(({ status }) => status === 200)!);
      error(results.find(({ status }) => status === 422)!, 422, "photo_limit_reached");
      stored(await upload(app, token, ref, originalAction, true), originalRef);
      error(await upload(app, token, ref, originalAction), 409, "photo_action_conflict");
      assert.equal((await rows(m, id)).length, 4);
      assert.equal((await objects(m, id)).length, 4);
    });
  });

  test("T-B2-02: suspensão enquanto o upload aguarda a linha autora recusa a gravação", async () => {
    const m = await getWorld();
    const author = await novaCredencial(m, m.unidade, undefined, true);
    const token = await session(m, author);
    await withApp(m, async (app) => {
      const ref = await removal(app, token, { client_action_id: randomUUID() });
      const id = await rowId(m, ref);
      let pending: ReturnType<typeof upload> | undefined;
      let settled = false;
      try {
        await m.h.admin.$transaction(async (tx) => {
          const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
          await tx.$queryRaw`SELECT id FROM authority_removal_requests
            WHERE tenant_id = ${m.org}::uuid AND id = ${id}::uuid FOR UPDATE`;
          pending = upload(app, token, ref, randomUUID()).finally(() => { settled = true; });
          void pending.catch(() => undefined);
          assert.equal(await waitingForRemoval(m, pid, () => settled), true);
          await tx.authorityCredential.update({ where: { id: author }, data: { status: "SUSPENDED" } });
        }, { timeout: 15_000 });
      } finally {
        if (pending) await Promise.allSettled([pending]);
      }
      assert.ok(pending);
      error(await pending, 404, "NOT_FOUND");
      assert.deepEqual(await rows(m, id), []);
      assert.deepEqual(await objects(m, id), []);
    });
  });

  test("T-B2-02: falha no INSERT ou COMMIT compensa o objeto, e o mesmo UUID pode ser retomado", async () => {
    const m = await getWorld();
    const token = await session(m, await novaCredencial(m, m.unidade, undefined, true));
    await withApp(m, async (app) => {
      const ref = await removal(app, token, { client_action_id: randomUUID() });
      const id = await rowId(m, ref);
      for (const deferred of [false, true]) {
        const action = randomUUID();
        // Os nomes e o predicado vêm exclusivamente do UUID gerado por este teste.
        const trigger = `b2_photo_${action.replaceAll("-", "")}`;
        await m.h.admin.$executeRawUnsafe(`CREATE FUNCTION "${trigger}"() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RAISE EXCEPTION 'Falha sintética de persistência B2'; END; $$`);
        try {
          await m.h.admin.$executeRawUnsafe(`CREATE ${deferred ? "CONSTRAINT " : ""}TRIGGER "${trigger}"
            ${deferred ? "AFTER INSERT" : "BEFORE INSERT"} ON attachments ${deferred ? "DEFERRABLE INITIALLY DEFERRED" : ""}
            FOR EACH ROW WHEN (NEW.client_action_id = '${action}') EXECUTE FUNCTION "${trigger}"()`);
          try {
            const before = { rows: await rows(m, id), objects: await objects(m, id) };
            error(await upload(app, token, ref, action), 500, "photo_persistence_failed");
            assert.deepEqual(await rows(m, id), before.rows);
            assert.deepEqual(await objects(m, id), before.objects);
          } finally {
            await m.h.admin.$executeRawUnsafe(`DROP TRIGGER "${trigger}" ON attachments`);
          }
        } finally {
          await m.h.admin.$executeRawUnsafe(`DROP FUNCTION "${trigger}"()`);
        }
        stored(await upload(app, token, ref, action));
      }
      assert.equal((await rows(m, id)).length, 2);
      assert.equal((await objects(m, id)).length, 2);
    });
  });

  test("T-B2-02: attachments_idem_key preserva o índice parcial por organização, tipo, linha e ação", async () => {
    const m = await getWorld();
    const indexes = await m.h.admin.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'attachments' AND indexname = 'attachments_idem_key'`;
    assert.deepEqual(indexes.map(({ indexdef }) => indexdef.replace(/\s+/g, " ").trim()), [
      "CREATE UNIQUE INDEX attachments_idem_key ON public.attachments USING btree (tenant_id, entity_type, entity_id, client_action_id) WHERE ((client_action_id IS NOT NULL) AND (deleted_at IS NULL))",
    ]);
  });
}
