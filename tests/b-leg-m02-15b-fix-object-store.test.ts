// B-LEG-M02-15b-fix (PR-1, R6/E1/E2) — T-R6-U2: criação única e só-se-ausente do objeto da peça, local e S3 (cliente
// falso com versões, marcas de exclusão, 412, 409 e erro de rede). Sem banco, sem rede, sem relógio.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { GetObjectCommand, ListObjectVersionsCommand, PutObjectCommand } from "@aws-sdk/client-s3";

import { legacyAttachmentObjectKey } from "../src/modules/legacy-import/media/legacy-media-object-key.js";
import {
  HISTORICAL_ATTACHMENT_OBJECT_CONFLICT,
  LEGACY_S3_CONDITIONAL_RETRY_LIMIT,
  LocalLegacyPieceObjectStore,
  S3LegacyPieceObjectStore,
  type LegacyPieceObjectInput,
} from "../src/modules/legacy-import/media/legacy-media-object-store.js";
import { verifyLegacyMediaBuffer } from "../src/modules/legacy-import/media/verify.js";

const TENANT = "11111111-2222-4333-8444-555555555555";
const OTHER_TENANT = "99999999-2222-4333-8444-555555555555";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const JPEG_OTHER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
const sha = (buffer: Buffer): string => createHash("sha256").update(buffer).digest("hex");

const KEY = legacyAttachmentObjectKey({
  tenantId: TENANT,
  sourceSystem: "legacy-synthetic",
  sourceTable: "vistoriacarro",
  sourceKey: "veiculo-0001",
  sourceColumn: "vi_foto1",
  pieceRole: "photo",
});

async function inputFor(buffer: Buffer, overrides: Partial<LegacyPieceObjectInput> = {}): Promise<LegacyPieceObjectInput> {
  const verified = await verifyLegacyMediaBuffer({ tenantId: TENANT, evidenceId: "u2", buffer });
  return {
    tenantId: TENANT,
    objectKey: KEY,
    buffer,
    checksumSha256: sha(buffer),
    sizeBytes: buffer.length,
    mimeType: verified.mimeType,
    verification: verified.storageVerification,
    ...overrides,
  };
}

async function withDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m0215-u2-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function tree(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(path.join(entry.parentPath ?? (entry as { path: string }).path, entry.name));
  }
  return out.sort();
}

// ─────────────────────────────────────────── local ───────────────────────────────────────────

test("T-R6-U2 local: first write creates the object at the identity key and leaves no temporary", async () => {
  await withDir(async (dir) => {
    const store = new LocalLegacyPieceObjectStore(dir);
    const stored = await store.storeVerified(await inputFor(JPEG));
    assert.deepEqual(stored, { storageProvider: "local", storageKey: KEY });
    const files = await tree(dir);
    assert.equal(files.length, 1, "1 objeto, nenhum .tmp");
    assert.ok(files[0]!.endsWith(KEY.split("/").pop()!));
    assert.deepEqual(await readFile(files[0]!), JPEG);
    assert.equal(await store.inspectObject({ tenantId: TENANT, objectKey: KEY, checksumSha256: sha(JPEG), sizeBytes: JPEG.length }), "valid");
  });
});

test("T-R6-U2 local: same key and same bytes is idempotent (still 1 object); other bytes at the key conflict and the object is untouched", async () => {
  await withDir(async (dir) => {
    const store = new LocalLegacyPieceObjectStore(dir);
    await store.storeVerified(await inputFor(JPEG));
    await store.storeVerified(await inputFor(JPEG));
    assert.equal((await tree(dir)).length, 1, "replay não cria segundo objeto");
    await assert.rejects(store.storeVerified(await inputFor(JPEG_OTHER)), new RegExp(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT));
    const files = await tree(dir);
    assert.equal(files.length, 1, "o conflito não deixa temporário");
    assert.deepEqual(await readFile(files[0]!), JPEG, "o objeto existente não foi sobrescrito");
    assert.equal(await store.inspectObject({ tenantId: TENANT, objectKey: KEY, checksumSha256: sha(JPEG_OTHER), sizeBytes: JPEG_OTHER.length }), "conflict");
  });
});

test("T-R6-U2 local: an existing corrupted object (crash mid-write of an old run) conflicts and is never overwritten", async () => {
  await withDir(async (dir) => {
    const store = new LocalLegacyPieceObjectStore(dir);
    await store.storeVerified(await inputFor(JPEG));
    const [file] = await tree(dir);
    await writeFile(file!, Buffer.from("truncado"));
    await assert.rejects(store.storeVerified(await inputFor(JPEG)), new RegExp(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT));
    assert.equal((await readFile(file!)).toString(), "truncado", "nada foi reescrito");
  });
});

test("T-R6-U2 local: key of another tenant, path escape and bytes not matching the declared hash are refused before any write", async () => {
  await withDir(async (dir) => {
    const store = new LocalLegacyPieceObjectStore(dir);
    await assert.rejects(store.storeVerified(await inputFor(JPEG, { tenantId: OTHER_TENANT })), /object_key_invalid/);
    await assert.rejects(store.storeVerified(await inputFor(JPEG, { objectKey: "../fuga" })), /object_key_invalid/);
    await assert.rejects(store.storeVerified(await inputFor(JPEG, { checksumSha256: sha(JPEG_OTHER) })), new RegExp(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT));
    assert.equal((await tree(dir)).length, 0, "nenhuma escrita");
    assert.equal(await store.readObject({ tenantId: TENANT, objectKey: KEY }), null);
  });
});

// ──────────────────────────────────────────── S3 ─────────────────────────────────────────────

type Obj = { body: Buffer | null; versions: number; deleteMarkers: number };

function fakeS3(config: {
  put?: Array<"ok" | "412" | "409" | "network-after-store" | "network">;
  listFails?: boolean;
  listPages?: unknown[];
} = {}) {
  const objects = new Map<string, Obj>();
  const calls: Array<{ kind: string; key?: string; input?: Record<string, unknown> }> = [];
  const script = [...(config.put ?? [])];
  const listPages = [...(config.listPages ?? [])];
  const client = {
    async send(command: unknown): Promise<unknown> {
      if (command instanceof ListObjectVersionsCommand) {
        calls.push({ kind: "list", key: command.input.Prefix as string, input: { ...command.input } });
        if (config.listFails) throw Object.assign(new Error("denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } });
        if (listPages.length > 0) return listPages.shift();
        const key = command.input.Prefix as string;
        const found = objects.get(key);
        return {
          Versions: found && found.versions > 0 ? Array.from({ length: found.versions }, () => ({ Key: key })) : [],
          DeleteMarkers: found && found.deleteMarkers > 0 ? Array.from({ length: found.deleteMarkers }, () => ({ Key: key })) : [],
          IsTruncated: false,
        };
      }
      if (command instanceof GetObjectCommand) {
        const key = command.input.Key as string;
        calls.push({ kind: "get", key });
        const found = objects.get(key);
        if (!found || found.body === null) throw Object.assign(new Error("nokey"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
        return { Body: found.body };
      }
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key as string;
        calls.push({ kind: "put", key, input: command.input as unknown as Record<string, unknown> });
        const step = script.shift() ?? "ok";
        const existing = objects.get(key);
        if (step === "412" || (existing && existing.versions > 0 && command.input.IfNoneMatch === "*")) {
          throw Object.assign(new Error("precondition"), { name: "PreconditionFailed", $metadata: { httpStatusCode: 412 } });
        }
        if (step === "409") throw Object.assign(new Error("conflict"), { name: "ConditionalRequestConflict", $metadata: { httpStatusCode: 409 } });
        if (step === "network") throw Object.assign(new Error("socket hang up"), { name: "TimeoutError" });
        objects.set(key, { body: command.input.Body as Buffer, versions: 1, deleteMarkers: 0 });
        if (step === "network-after-store") throw Object.assign(new Error("socket hang up"), { name: "TimeoutError" });
        return {};
      }
      throw new Error(`comando inesperado: ${String((command as { constructor?: { name?: string } }).constructor?.name)}`);
    },
  };
  return { client, objects, calls };
}

const puts = (calls: Array<{ kind: string }>) => calls.filter((call) => call.kind === "put").length;

test("T-R6-U2 s3: create-if-absent lists the exact key first and PUTs once with IfNoneMatch", async () => {
  const fake = fakeS3();
  const store = new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: fake.client });
  const stored = await store.storeVerified(await inputFor(JPEG));
  assert.deepEqual(stored, { storageProvider: "s3", storageKey: KEY });
  assert.equal(fake.calls[0]!.kind, "list", "a listagem de versões vem ANTES do PUT");
  const put = fake.calls.find((call) => call.kind === "put")!;
  assert.equal(put.input!.IfNoneMatch, "*");
  assert.equal(put.key, KEY);
  assert.equal(puts(fake.calls), 1);
  assert.deepEqual(fake.objects.get(KEY)!.body, JPEG);
});

test("T-R6-U2 s3: a prefix is applied to the physical key only", async () => {
  const fake = fakeS3();
  const store = new S3LegacyPieceObjectStore({ bucket: "b", prefix: "/legado/m02/", client: fake.client });
  await store.storeVerified(await inputFor(JPEG));
  assert.ok(fake.objects.has(`legado/m02/${KEY}`));
});

test("T-R6-U2 s3: existing version with same bytes -> no PUT; existing with other bytes -> conflict, no second version", async () => {
  const same = fakeS3();
  same.objects.set(KEY, { body: JPEG, versions: 1, deleteMarkers: 0 });
  const ok = await new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: same.client }).storeVerified(await inputFor(JPEG));
  assert.equal(ok.storageKey, KEY);
  assert.equal(puts(same.calls), 0, "existente válido não reescreve");

  const other = fakeS3();
  other.objects.set(KEY, { body: JPEG_OTHER, versions: 1, deleteMarkers: 0 });
  await assert.rejects(
    new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: other.client }).storeVerified(await inputFor(JPEG)),
    new RegExp(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT),
  );
  assert.equal(puts(other.calls), 0, "bytes divergentes: nenhum PUT, nenhuma segunda versão");
  assert.equal(other.objects.get(KEY)!.versions, 1);
});

test("T-R6-U2 s3: a delete marker or an old version blocks the PUT (no second version after a delete)", async () => {
  const marker = fakeS3();
  marker.objects.set(KEY, { body: null, versions: 0, deleteMarkers: 1 });
  await assert.rejects(
    new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: marker.client }).storeVerified(await inputFor(JPEG)),
    new RegExp(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT),
  );
  assert.equal(puts(marker.calls), 0, "marca de exclusão impede o PUT");
  const old = fakeS3();
  old.objects.set(KEY, { body: null, versions: 2, deleteMarkers: 0 });
  await assert.rejects(
    new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: old.client }).storeVerified(await inputFor(JPEG)),
    new RegExp(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT),
  );
  assert.equal(puts(old.calls), 0);
});

test("T-R6-U2 s3: listing failure fails closed (no PUT)", async () => {
  const fake = fakeS3({ listFails: true });
  await assert.rejects(
    new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: fake.client }).storeVerified(await inputFor(JPEG)),
    { name: "AccessDenied", message: "denied" },
  );
  assert.deepEqual(fake.calls.map((call) => call.kind), ["list"]);
});

for (const { label, page } of [
  { label: "empty response", page: {} },
  { label: "missing version and delete-marker fields", page: { IsTruncated: false } },
  { label: "missing truncation flag", page: { Versions: [], DeleteMarkers: [] } },
  { label: "truncated page without continuation markers", page: { Versions: [], DeleteMarkers: [], IsTruncated: true } },
  { label: "version entry without a key", page: { Versions: [{}], DeleteMarkers: [], IsTruncated: false } },
]) {
  test(`T-R6-U2 s3: listing fails closed for ${label} (no PUT)`, async () => {
    const fake = fakeS3({ listPages: [page] });
    const store = new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: fake.client });
    const input = await inputFor(JPEG);
    try {
      await assert.rejects(store.storeVerified(input), /object_listing_inconclusive/);
    } finally {
      assert.deepEqual(fake.calls.map((call) => call.kind), ["list"]);
    }
  });
}

test("T-R6-U2 s3: follows valid continuation markers before deciding whether to PUT", async () => {
  const siblingKey = `${KEY}.other`;
  const fake = fakeS3({
    listPages: [
      { Versions: [{ Key: siblingKey }], IsTruncated: true, NextKeyMarker: siblingKey, NextVersionIdMarker: "v1" },
      { DeleteMarkers: [{ Key: `${KEY}.other2` }], IsTruncated: false },
    ],
  });
  const store = new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: fake.client });
  const stored = await store.storeVerified(await inputFor(JPEG));
  assert.equal(stored.storageKey, KEY);
  assert.deepEqual(fake.calls.map((call) => call.kind), ["list", "list", "put"]);
  assert.equal(fake.calls[1]?.input?.KeyMarker, siblingKey);
  assert.equal(fake.calls[1]?.input?.VersionIdMarker, "v1");
});

test("T-R6-U2 s3: 412 verifies the existing object; 409 repeats the same conditional PUT up to the limit, then verifies", async () => {
  const race = fakeS3({ put: ["412"] });
  race.objects.set(KEY, { body: JPEG, versions: 0, deleteMarkers: 0 });
  const raced = await new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: race.client }).storeVerified(await inputFor(JPEG));
  assert.equal(raced.storageKey, KEY, "412 com o mesmo conteúdo é sucesso");
  assert.equal(puts(race.calls), 1);

  const raceOther = fakeS3({ put: ["412"] });
  raceOther.objects.set(KEY, { body: JPEG_OTHER, versions: 0, deleteMarkers: 0 });
  await assert.rejects(
    new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: raceOther.client }).storeVerified(await inputFor(JPEG)),
    new RegExp(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT),
  );

  const retry = fakeS3({ put: ["409", "409", "ok"] });
  await new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: retry.client }).storeVerified(await inputFor(JPEG));
  assert.equal(puts(retry.calls), 3, "409 repete o mesmo PUT condicional");
  for (const call of retry.calls.filter((c) => c.kind === "put")) assert.equal(call.input!.IfNoneMatch, "*");

  const exhaust = fakeS3({ put: Array.from({ length: LEGACY_S3_CONDITIONAL_RETRY_LIMIT + 2 }, () => "409" as const) });
  await assert.rejects(
    new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: exhaust.client }).storeVerified(await inputFor(JPEG)),
    new RegExp(HISTORICAL_ATTACHMENT_OBJECT_CONFLICT),
  );
  assert.equal(puts(exhaust.calls), LEGACY_S3_CONDITIONAL_RETRY_LIMIT, "o limite de repetições é explícito");
});

test("T-R6-U2 s3: network error after the object landed is success by inspection; before it landed stays an error (row stays pending)", async () => {
  const landed = fakeS3({ put: ["network-after-store"] });
  const ok = await new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: landed.client }).storeVerified(await inputFor(JPEG));
  assert.equal(ok.storageKey, KEY);
  assert.equal(puts(landed.calls), 1, "não faz segundo PUT");

  const lost = fakeS3({ put: ["network"] });
  await assert.rejects(new S3LegacyPieceObjectStore({ bucket: "b", prefix: "", client: lost.client }).storeVerified(await inputFor(JPEG)), /socket hang up/);
  assert.equal(lost.objects.has(KEY), false);
});

test("T-R6-U2 s3: readObject and inspectObject use the identity key; foreign tenant key refused", async () => {
  const fake = fakeS3();
  const store = new S3LegacyPieceObjectStore({ bucket: "b", prefix: "p", client: fake.client });
  assert.equal(await store.readObject({ tenantId: TENANT, objectKey: KEY }), null);
  assert.equal(await store.inspectObject({ tenantId: TENANT, objectKey: KEY, checksumSha256: sha(JPEG), sizeBytes: JPEG.length }), "absent");
  await store.storeVerified(await inputFor(JPEG));
  assert.deepEqual(await store.readObject({ tenantId: TENANT, objectKey: KEY }), JPEG);
  assert.equal(await store.inspectObject({ tenantId: TENANT, objectKey: KEY, checksumSha256: sha(JPEG), sizeBytes: JPEG.length }), "valid");
  assert.equal(await store.inspectObject({ tenantId: TENANT, objectKey: KEY, checksumSha256: sha(JPEG_OTHER), sizeBytes: null }), "conflict");
  await assert.rejects(store.readObject({ tenantId: OTHER_TENANT, objectKey: KEY }), /object_key_invalid/);
});
