import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL = "silent";

import type { PrismaClient } from "@prisma/client";
import { PrismaImpoundRepository, RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";

// G1 (j1d13pat-2812): o wrapper RLS descartava o parâmetro opcional includeInvalidated ao delegar ao
// repositório interno. Este teste dubla SÓ o cliente Prisma e conserva as duas classes da produção, para
// prender o PREDICADO da consulta (where.status) que o banco real recebe. Sem o repasse, `true` era perdido
// e o GET omitia a foto recusada e o motivo depois do aceite.
type AttachmentRow = {
  readonly id: string;
  readonly metadata: unknown;
  readonly status: string;
  readonly created_at: Date;
  readonly checksum_sha256: string | null;
  readonly uploaded_by: string | null;
};

function fakePrismaClient(rows: readonly AttachmentRow[]) {
  const calls: Array<{ readonly where: { readonly status?: unknown } | undefined }> = [];
  const findMany = (args: { readonly where?: { readonly status?: unknown } }) => {
    calls.push({ where: args.where });
    const filter = args.where?.status;
    const matches = rows.filter((row) => {
      if (filter === undefined || filter === null) return true;
      if (typeof filter === "string") return row.status === filter;
      const list = (filter as { readonly in?: readonly unknown[] }).in;
      return Array.isArray(list) ? list.includes(row.status) : true;
    });
    return Promise.resolve(matches);
  };
  const tx = {
    // setTenantRlsContext → $executeRaw (tagged template); nada a gravar.
    $executeRaw: async (..._args: unknown[]) => 0,
    attachment: { findMany },
  };
  const client = {
    $transaction: async <T>(work: (t: unknown) => Promise<T>, _opts?: unknown): Promise<T> => work(tx),
  };
  return { client, calls };
}

test("RlsPrismaImpoundRepository.listRepairPhotos repassa includeInvalidated ao caminho Prisma", async () => {
  const tenantId = randomUUID();
  const inspectionId = randomUUID();
  const presentationId = randomUUID();
  const stored: AttachmentRow = {
    id: randomUUID(), status: "stored", created_at: new Date("2026-12-20T10:00:00.000Z"), checksum_sha256: null, uploaded_by: null,
    metadata: { stage: "REPAIRS", position: "PHOTO_01", presentationId },
  };
  const invalidated: AttachmentRow = {
    id: randomUUID(), status: "invalidated", created_at: new Date("2026-12-21T10:00:00.000Z"), checksum_sha256: null, uploaded_by: null,
    metadata: { stage: "REPAIRS", position: "PHOTO_01", presentationId, invalidatedReason: "Foto desfocada" },
  };

  // includeInvalidated=true → o banco real recebe o filtro com os dois estados.
  const withFlag = fakePrismaClient([stored, invalidated]);
  const repoWith = new RlsPrismaImpoundRepository(withFlag.client as unknown as PrismaClient);
  const expanded = await repoWith.listRepairPhotos(tenantId, inspectionId, presentationId, true);
  assert.deepEqual(withFlag.calls[0].where?.status, { in: ["stored", "invalidated"] }, "includeInvalidated=true chega ao attachment.findMany");
  assert.equal(expanded.length, 2);
  const refused = expanded.find((photo) => photo.status === "invalidated");
  assert.ok(refused, "a foto recusada aparece na lista expandida");
  assert.equal(refused?.invalidatedReason, "Foto desfocada", "o motivo gravado acompanha a foto recusada");

  // Sem o flag (download/console) → stored-only.
  const withoutFlag = fakePrismaClient([stored, invalidated]);
  const repoWithout = new RlsPrismaImpoundRepository(withoutFlag.client as unknown as PrismaClient);
  const storedOnly = await repoWithout.listRepairPhotos(tenantId, inspectionId, presentationId);
  assert.equal(withoutFlag.calls[0].where?.status, "stored", "sem o flag a consulta permanece stored-only");
  assert.deepEqual(storedOnly.map((photo) => photo.status), ["stored"], "stored-only omite a foto recusada");
});

// A perda de parâmetro opcional na camada RLS NÃO é detectada pelo tsc (uma função com menos parâmetros
// continua atribuível ao interface). A guarda de assinaturas compara a ARIDADE de cada método delegado do
// wrapper com a do repositório interno. createReentryAction é um homônimo INTERNO (o do wrapper é `private`
// helper e o do interno é o passo da reentrada) — fora do interface.
function methodsOf<K extends string>(cls: { prototype: object }): Readonly<Record<K, number>> {
  const out: Record<string, number> = {};
  let cursor: object | null = cls.prototype;
  while (cursor && cursor !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(cursor)) {
      if (name === "constructor") continue;
      const descriptor = Object.getOwnPropertyDescriptor(cursor, name);
      if (descriptor && typeof descriptor.value === "function") out[name] = descriptor.value.length;
    }
    cursor = Object.getPrototypeOf(cursor);
  }
  return out as Readonly<Record<K, number>>;
}

test("a camada RLS não perde parâmetro de nenhum método do repositório de pátio", () => {
  const inner = methodsOf<string>(PrismaImpoundRepository);
  const wrapper = methodsOf<string>(RlsPrismaImpoundRepository);
  const internalHomonyms = new Set(["createReentryAction"]);
  const diffs: string[] = [];
  for (const name of Object.keys(wrapper).sort()) {
    if (!(name in inner)) continue; // helper exclusivo do wrapper (createVoidAction, runEntryCorrection, failpoints)
    if (inner[name] !== wrapper[name] && !internalHomonyms.has(name)) {
      diffs.push(`${name}: interno=${inner[name]} wrapper=${wrapper[name]}`);
    }
  }
  assert.deepEqual(diffs, [], "todo método do repositório deve manter a mesma aridade no wrapper RLS");
});