import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { toLegacyArchiveRecordDto } from "../src/modules/legacy-archive/legacy-archive.dto.js";
import { PrismaLegacyArchiveRepository } from "../src/modules/legacy-archive/legacy-archive.repository.js";
import { LegacyArchiveProjectionError } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { applyLegacyM02Media } from "../src/modules/legacy-import/importers/m02-media.import.js";
import type { LegacyM02MediaPieceInput } from "../src/modules/legacy-import/importers/m02-media.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import {
  classifyLegacyImportRow,
  legacyIssueKeyRef,
  reconcileLegacyImportCounters,
} from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

test("B-LEG-M14-06 C1/C6: data impossível fica preservada e entra em espera", () => {
  const result = classifyLegacyImportRow({
    sourceTable: "veiculos",
    sourceKeyRef: randomUUID(),
    businessDateValue: "1434-99-99",
    isClosedWithoutExit: false,
    isAmbiguousOpenState: false,
    isTestRow: false,
  });

  assert.equal(result.businessDate, null);
  assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["DATE_IMPOSSIBLE"]);
  assert.equal(result.recordClass, "historical");
  assert.equal(result.preserveRecord, true);
});

test("B-LEG-M14-06 C1: ano fora da escala civil vira data nula com pendência", () => {
  for (const year of ["0001", "1434", "9930"]) {
    const result = classifyLegacyImportRow({
      sourceTable: "veiculos",
      sourceKeyRef: randomUUID(),
      businessDateValue: `${year}-01-01`,
      isClosedWithoutExit: false,
      isAmbiguousOpenState: false,
      isTestRow: false,
    });
    assert.equal(result.businessDate, null, `ano ${year} devia ficar sem data de negócio`);
    assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["DATE_IMPOSSIBLE"], `ano ${year}`);
    assert.equal(result.preserveRecord, true, `ano ${year}`);
  }
});

test("B-LEG-M14-06 C1: encerrado sem saída e aberto ambíguo geram códigos independentes", () => {
  const result = classifyLegacyImportRow({
    sourceTable: "veiculos",
    sourceKeyRef: randomUUID(),
    businessDateValue: "2026-01-31",
    isClosedWithoutExit: true,
    isAmbiguousOpenState: true,
    isTestRow: false,
  });

  assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["NO_EXIT_DATE", "AMBIGUOUS_OPEN_STATE"]);
  assert.equal(result.preserveRecord, true);
});

test("B-LEG-M14-06 C1: data impossível, linha de teste e encerrado sem saída coexistem sem descarte", () => {
  const result = classifyLegacyImportRow({
    sourceTable: "teste",
    sourceKeyRef: "opaque-synthetic-ref",
    businessDateValue: "2026-02-31",
    isClosedWithoutExit: true,
    isAmbiguousOpenState: false,
    isTestRow: true,
  });
  assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["DATE_IMPOSSIBLE", "TEST_ROW", "NO_EXIT_DATE"]);
  assert.equal(result.preserveRecord, true);
});

test("B-LEG-M14-06 C6: lidas = escritas + em espera + structure_only", () => {
  assert.deepEqual(
    reconcileLegacyImportCounters({ rowsRead: 8n, rowsWritten: 5n, rowsHeld: 2n, rowsSkippedStructureOnly: 1n }),
    { rowsRead: 8n, accounted: 8n },
  );
  assert.throws(
    () => reconcileLegacyImportCounters({ rowsRead: 8n, rowsWritten: 6n, rowsHeld: 2n, rowsSkippedStructureOnly: 1n }),
    (error: unknown) => error instanceof Error && "reason" in error && error.reason === "legacy_import_rows_not_reconciled",
  );
});

// -----------------------------------------------------------------------------------------------
// B-GRV-LEGADO-CONTEUDO (Emenda E1) — preservação de conteúdo e razões de pendência, em Postgres real.
// Papel de asserção: efêmero NOSUPERUSER NOBYPASSRLS (createEphemeralRole). O superusuário só semeia,
// lê para comparar e limpa. Dados 100% sintéticos (decisoes-dono.md:42); ids aleatórios; limpeza no
// `after`, porque a suíte roda também no `npm test` paralelo do job `backend` (E1-06).
// Limite do dono D-DONO-1812-RESPOSTAS-1045: guarda do acervo por assinatura de arquivo de lista fechada;
// pendência decidida não muda, e a razão nova fica só no histórico (auditoria da pendência).
// -----------------------------------------------------------------------------------------------

const grvConnectionString = process.env.DATABASE_URL;
const GRV_SOURCE_SYSTEM = "legacy-synthetic-grv";
const GRV_LEGIT_TEXT = "VEICULO REMOVIDO DO LOCAL SEM CHAVE E SEM DOCUMENTO CONFORME SOLICITACAO DA AUTORIDADE DE TRANSITO";
const GRV_SHA256_HEX = "9f2c1e7a4b3d5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8";
const GRV_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

function grvMimeWrap(value: string): string {
  return value.replace(/(.{76})/g, "$1\r\n");
}

function grvSyntheticFile(header: number[] | string): Buffer {
  const head = typeof header === "string" ? Buffer.from(header, "latin1") : Buffer.from(header);
  const body = Buffer.alloc(120);
  for (let index = 0; index < body.length; index += 1) body[index] = (index * 37 + 11) % 256;
  return Buffer.concat([head, body]);
}

if (!grvConnectionString) {
  test("B-GRV-LEGADO-CONTEUDO · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  type GrvCtx = { readonly tenantId: string; readonly userId: string; readonly batchId: string };
  type GrvHarness = Awaited<ReturnType<typeof grvBootstrap>>;
  let grvHarnessPromise: Promise<GrvHarness> | undefined;
  const grvHarness = (): Promise<GrvHarness> => (grvHarnessPromise ??= grvBootstrap());

  after(async () => {
    if (!grvHarnessPromise) return;
    const rig = await grvHarnessPromise;
    const all = rig.tenantIds();
    await rig.admin.auditLog.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.historicalAttachment.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.attachment.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.historicalRecord.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.impoundProcess.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.serviceCatalog.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.yard.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.branch.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.user.deleteMany({ where: { tenant_id: { in: all } } });
    await rig.admin.tenant.deleteMany({ where: { id: { in: all } } });
    await rig.role.drop();
    await rig.admin.$disconnect();
  });

  async function grvBootstrap() {
    const admin = createPrismaClient(grvConnectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, grvConnectionString!);
    const [posture] = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false }, "a asserção roda sob papel sem bypass");
    const created: string[] = [];

    async function prepare(tag: string): Promise<GrvCtx> {
      const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
      const tenant = await admin.tenant.create({ data: { name: `GRV conteudo ${tag} ${suffix}`, slug: `grv-conteudo-${tag}-${suffix}` } });
      created.push(tenant.id);
      const user = await withTenantRls(admin, tenant.id, (tx) =>
        tx.user.create({ data: { tenant_id: tenant.id, name: `Operador sintético ${tag}`, email: `grv-conteudo-${tag}-${suffix}@example.test` } }),
      );
      const batch = await withTenantRls(admin, tenant.id, (tx) =>
        tx.legacyImportBatch.create({
          data: {
            tenant_id: tenant.id,
            source_snapshot: "synthetic-grv-snapshot",
            extractor_version: "extractor-v1",
            transformer_version: "transformer-v1",
            dictionary_version: "dictionary-v1",
            scope: "archive",
          },
        }),
      );
      return { tenantId: tenant.id, userId: user.id, batchId: batch.id };
    }

    return { admin, role, prepare, tenantIds: (): string[] => [...created] };
  }

  async function grvSeedYard(rig: GrvHarness, ctx: GrvCtx, tag: string): Promise<string> {
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(rig.admin, ctx.tenantId);
    const yard = await withTenantRls(rig.admin, ctx.tenantId, (tx) =>
      tx.yard.create({ data: { tenant_id: ctx.tenantId, branch_id: branchId, name: `Pátio sintético ${tag}`, address: `Rua sintética ${tag}` } }),
    );
    return yard.id;
  }

  async function grvSeedProcess(rig: GrvHarness, ctx: GrvCtx, tag: string, yardId: string | null): Promise<string> {
    return withTenantRls(rig.admin, ctx.tenantId, async (tx) => {
      const service = await tx.serviceCatalog.create({ data: { tenant_id: ctx.tenantId, name: `Diaria sintetica ${tag}` } });
      const profile = await tx.jurisdictionProfile.create({
        data: {
          tenant_id: ctx.tenantId,
          name: `Perfil sintético ${tag}`,
          scope: "PUBLIC_AGREEMENT",
          daily_model: "ROLLING_24H",
          daily_cap: "SIX_MONTHS",
          daily_service_catalog_id: service.id,
        },
      });
      const process = await tx.impoundProcess.create({
        data: {
          tenant_id: ctx.tenantId,
          yard_id: yardId,
          profile_id: profile.id,
          origin_authority: "Autoridade sintetica",
          vehicle_unidentified: true,
          unidentified_reason: "Em identificacao",
          status: "LOTTED",
          entered_at: new Date("2023-04-01T00:00:00.000Z"),
          custody_seq_head: 0,
          regime_scope: "PUBLIC_AGREEMENT",
          regime_owner_notif_days: 10,
          regime_notice_edict_day: 30,
          regime_auction_eligible_day: 60,
          regime_auction_edict_business_days: 15,
          regime_daily_model: "ROLLING_24H",
          regime_daily_cap: "SIX_MONTHS",
          regime_daily_service_catalog_id: service.id,
          regime_release_requirements: [],
        },
      });
      return process.id;
    });
  }

  function grvPiece(sourceKey: string, processId: string): LegacyM02MediaPieceInput {
    return {
      sourceRef: `folder:${sourceKey}:FRONT`,
      sourceTable: "veiculos_fotos",
      sourceKey,
      sourceColumn: "vef_nome_foto_adicional1",
      kind: "photo",
      stage: "ENTRY",
      position: "FRONT",
      custody: { kind: "open", processId },
      // B-GRV-VEICULO-CUSTODIA-VIRADA: a peça traz o instante e a passagem do veículo (obrigatória); sem os
      // instantes da passagem não há evento datado, e o destino segue o mapa, como antes.
      eventAt: "2019-01-01T12:00:00.000Z",
      episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null },
    };
  }

  /** Uma passagem real do importador de mídia M02 sob o papel sem bypass; `bytes` null = arquivo ausente. */
  async function grvMediaPass(rig: GrvHarness, ctx: GrvCtx, piece: LegacyM02MediaPieceInput, bytes: Buffer | null) {
    const files = new Map<string, Buffer>();
    if (bytes !== null) files.set(piece.sourceRef, bytes);
    return applyLegacyM02Media(rig.role.client as PrismaClient, ctx.tenantId, {
      sourceSystem: GRV_SOURCE_SYSTEM,
      importBatchId: ctx.batchId,
      actorUserId: ctx.userId,
      pieces: [piece],
      copy: { async readPiece({ sourceRef }) { return files.get(sourceRef) ?? null; } },
      objects: {
        async storeVerified(input) {
          return { storageProvider: "local", storageKey: input.objectKey ?? `${input.tenantId}/${input.checksumSha256}` };
        },
      },
    });
  }

  /** Três passagens: grava A, diverge o hash (razão 1), some o arquivo (razão 2). */
  const GRV_REASON_HASH = "vef_nome_foto_adicional1:hash_divergence";
  // A passagem com o arquivo ausente produz, na mesma pendência MISSING_MEDIA, duas razões: a do plano
  // (`:absent`) e a da mídia gravada preservada (R3).
  const GRV_REASON_ABSENT = "vef_nome_foto_adicional1:absent;vef_nome_foto_adicional1:stored_preserved:origin_absent";
  const grvBytesA = Buffer.concat([GRV_JPEG, Buffer.from("synthetic-grv-A")]);
  const grvBytesB = Buffer.concat([GRV_JPEG, Buffer.from("synthetic-grv-B")]);

  async function grvIssues(rig: GrvHarness, tenantId: string) {
    return rig.admin.legacyImportIssue.findMany({ where: { tenant_id: tenantId }, orderBy: [{ source_key_ref: "asc" }, { issue_code: "asc" }] });
  }

  test("GRV-CONTEUDO-01 texto allowlisted com aparência Base64 persiste byte a byte", async () => {
    const rig = await grvHarness();
    const ctx = await rig.prepare("c01");
    const repository = new PrismaLegacyArchiveRepository(rig.role.client as PrismaClient);
    const samples = [`  ${GRV_LEGIT_TEXT.replace("SEM CHAVE", "SEM  CHAVE")} \n`, GRV_SHA256_HEX];
    for (const [index, sample] of samples.entries()) {
      const sourceKey = `grv-c01-${index}`;
      await repository.createRecord(ctx.tenantId, {
        sourceTable: "veiculos",
        sourceKey,
        recordClass: "historical",
        periodState: "historical",
        payload: { ve_obs_entrada: sample } as never,
        importBatchId: ctx.batchId,
        actorUserId: ctx.userId,
      });
      const persisted = await repository.findRecordByOrigin(ctx.tenantId, "veiculos", sourceKey);
      assert.ok(persisted, "o registro foi persistido");
      const stored = (persisted!.payload as Record<string, unknown>).ve_obs_entrada;
      assert.ok(Buffer.from(String(stored), "utf8").equals(Buffer.from(sample, "utf8")), "a persistência devolve os mesmos bytes");
      const dto = toLegacyArchiveRecordDto(persisted!);
      assert.ok(Buffer.from(String(dto.payload.ve_obs_entrada), "utf8").equals(Buffer.from(sample, "utf8")), "a leitura devolve os mesmos bytes");
    }
  });

  test("GRV-CONTEUDO-02 data URI e chaves binárias continuam recusadas sem eco do valor", async () => {
    const rig = await grvHarness();
    const ctx = await rig.prepare("c02");
    const repository = new PrismaLegacyArchiveRepository(rig.role.client as PrismaClient);
    const dataUri = `data:image/jpeg;base64,${grvSyntheticFile([0xff, 0xd8, 0xff, 0xe0]).toString("base64")}`;
    const cases: Array<{ readonly payload: Record<string, unknown>; readonly reason: string; readonly secret: string }> = [
      { payload: { ve_obs_entrada: dataUri }, reason: "base64_value_not_allowed:ve_obs_entrada", secret: dataUri.slice(23, 60) },
      { payload: { ve_obs_entrada: { base64: "c2VncmVkby1zaW50ZXRpY28" } }, reason: "sensitive_key_not_allowed:ve_obs_entrada.base64", secret: "c2VncmVkby1zaW50ZXRpY28" },
      { payload: { ve_obs_entrada: { arquivo: { binary: "segredo-binario-sintetico" } } }, reason: "sensitive_key_not_allowed:ve_obs_entrada.arquivo.binary", secret: "segredo-binario-sintetico" },
      { payload: { ve_obs_entrada: '{"storage_key":"chave-sintetica-do-bucket"}' }, reason: "sensitive_key_not_allowed:ve_obs_entrada.$json.storage_key", secret: "chave-sintetica-do-bucket" },
    ];
    for (const [index, item] of cases.entries()) {
      const sourceKey = `grv-c02-${index}`;
      await assert.rejects(
        repository.createRecord(ctx.tenantId, {
          sourceTable: "veiculos", sourceKey, recordClass: "historical", periodState: "historical", payload: item.payload as never,
        }),
        (error: unknown) => {
          assert.ok(error instanceof LegacyArchiveProjectionError, `caso ${index}: recusa estrutural`);
          assert.equal(error.reason, item.reason, `caso ${index}`);
          assert.ok(!error.message.includes(item.secret), `caso ${index}: o erro não ecoa o valor`);
          return true;
        },
      );
      assert.equal(await rig.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId, source_key: sourceKey } }), 0, `caso ${index}: nada persistido`);
    }
  });

  test("GRV-CONTEUDO-02b base64 cru de arquivo continua recusado sem eco", async () => {
    const rig = await grvHarness();
    const ctx = await rig.prepare("c02b");
    const repository = new PrismaLegacyArchiveRepository(rig.role.client as PrismaClient);
    const files: Array<[string, Buffer]> = [
      ["jpeg", grvSyntheticFile([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])],
      ["png", grvSyntheticFile([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      ["pdf", grvSyntheticFile("%PDF-1.7\n")],
    ];
    for (const [kind, file] of files) {
      const single = file.toString("base64");
      for (const [form, value] of [["linha", single], ["mime", grvMimeWrap(single)]] as const) {
        const sourceKey = `grv-c02b-${kind}-${form}`;
        await assert.rejects(
          repository.createRecord(ctx.tenantId, {
            sourceTable: "veiculos", sourceKey, recordClass: "historical", periodState: "historical", payload: { ve_obs_entrada: value } as never,
          }),
          (error: unknown) => {
            assert.ok(error instanceof LegacyArchiveProjectionError, `${kind}/${form}: recusado`);
            assert.equal(error.reason, "base64_value_not_allowed:ve_obs_entrada", `${kind}/${form}`);
            assert.ok(!error.message.includes(single.slice(0, 24)), `${kind}/${form}: o erro não ecoa o valor`);
            return true;
          },
        );
        assert.equal(await rig.admin.historicalRecord.count({ where: { tenant_id: ctx.tenantId, source_key: sourceKey } }), 0);
      }
    }
  });

  test("GRV-CONTEUDO-03 duas passagens preservam primeira razão e acrescentam a posterior uma vez", async () => {
    const rig = await grvHarness();
    const ctx = await rig.prepare("c03");
    const processId = await grvSeedProcess(rig, ctx, "c03", null);
    const piece = grvPiece("31", processId);
    assert.equal((await grvMediaPass(rig, ctx, piece, grvBytesA)).stored, 1);
    await grvMediaPass(rig, ctx, piece, grvBytesB);
    const first = await grvIssues(rig, ctx.tenantId);
    assert.equal(first.length, 1);
    assert.equal(first[0]!.reason, GRV_REASON_HASH, "passagem 1 grava a razão A");
    await grvMediaPass(rig, ctx, piece, null);
    const second = await grvIssues(rig, ctx.tenantId);
    assert.equal(second.length, 1, "uma única pendência");
    assert.equal(second[0]!.id, first[0]!.id);
    assert.equal(second[0]!.reason, `${GRV_REASON_HASH};${GRV_REASON_ABSENT}`, "A fica primeiro e B entra uma vez");
    await grvMediaPass(rig, ctx, piece, null);
    const replay = await grvIssues(rig, ctx.tenantId);
    assert.equal(replay.length, 1);
    assert.equal(replay[0]!.reason, `${GRV_REASON_HASH};${GRV_REASON_ABSENT}`, "replay de B não duplica");
    assert.equal(replay[0]!.updated_at.getTime(), second[0]!.updated_at.getTime(), "replay sem mudança não escreve");
    // Ordem inversa em chave separada: B primeiro, depois A.
    const pieceInverse = grvPiece("32", processId);
    await grvMediaPass(rig, ctx, pieceInverse, grvBytesA);
    await grvMediaPass(rig, ctx, pieceInverse, null);
    await grvMediaPass(rig, ctx, pieceInverse, grvBytesB);
    const inverse = (await grvIssues(rig, ctx.tenantId)).filter((issue) => issue.id !== first[0]!.id);
    assert.equal(inverse.length, 1);
    assert.equal(inverse[0]!.reason, `${GRV_REASON_ABSENT};${GRV_REASON_HASH}`, "a primeira razão gravada segue primeiro");
  });

  test("GRV-CONTEUDO-04 conteúdo histórico não muda quando a pendência ganha nova razão", async () => {
    const rig = await grvHarness();
    const ctx = await rig.prepare("c04");
    const processId = await grvSeedProcess(rig, ctx, "c04", null);
    const piece = grvPiece("41", processId);
    await grvMediaPass(rig, ctx, piece, grvBytesA);
    await grvMediaPass(rig, ctx, piece, grvBytesB);
    const before = await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId }, orderBy: { id: "asc" } });
    assert.equal(before.length, 1);
    await grvMediaPass(rig, ctx, piece, null);
    const after = await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctx.tenantId }, orderBy: { id: "asc" } });
    assert.deepEqual(after, before, "a peça histórica gravada fica byte a byte igual");
    const [issue] = await grvIssues(rig, ctx.tenantId);
    assert.ok(issue!.reason.startsWith(`${GRV_REASON_HASH};`), "a razão original continua na frente");
    assert.ok(issue!.reason.includes(GRV_REASON_ABSENT), "a razão nova foi incorporada");
  });

  test("GRV-CONTEUDO-05 três organizações e dois pátios não sofrem leitura ou escrita cruzada", async () => {
    const rig = await grvHarness();
    const ctxA = await rig.prepare("c05a");
    const ctxB = await rig.prepare("c05b");
    const ctxC = await rig.prepare("c05c");
    const yardA1 = await grvSeedYard(rig, ctxA, "A1");
    const yardA2 = await grvSeedYard(rig, ctxA, "A2");
    const processA1 = await grvSeedProcess(rig, ctxA, "c05a1", yardA1);
    const processA2 = await grvSeedProcess(rig, ctxA, "c05a2", yardA2);
    const processB = await grvSeedProcess(rig, ctxB, "c05b", null);
    const pieceA1 = grvPiece("51", processA1);
    const pieceA2 = grvPiece("52", processA2);
    const pieceB = grvPiece("51", processB);
    for (const [ctx, piece] of [[ctxA, pieceA1], [ctxA, pieceA2], [ctxB, pieceB]] as const) {
      await grvMediaPass(rig, ctx, piece, grvBytesA);
      await grvMediaPass(rig, ctx, piece, grvBytesB);
    }
    const snapshot = async () => ({
      a2Attachments: await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctxA.tenantId, process_id: processA2 }, orderBy: { id: "asc" } }),
      a2Issues: await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctxA.tenantId, source_key_ref: { not: (await grvIssueRefFor(rig, ctxA, pieceA1)) } }, orderBy: { id: "asc" } }),
      bAttachments: await rig.admin.historicalAttachment.findMany({ where: { tenant_id: ctxB.tenantId }, orderBy: { id: "asc" } }),
      bIssues: await rig.admin.legacyImportIssue.findMany({ where: { tenant_id: ctxB.tenantId }, orderBy: { id: "asc" } }),
      bProcesses: await rig.admin.impoundProcess.findMany({ where: { tenant_id: ctxB.tenantId }, orderBy: { id: "asc" } }),
      cIssues: await rig.admin.legacyImportIssue.count({ where: { tenant_id: ctxC.tenantId } }),
      cAttachments: await rig.admin.historicalAttachment.count({ where: { tenant_id: ctxC.tenantId } }),
    });
    const before = await snapshot();
    assert.equal(before.a2Issues.length, 1);
    assert.equal(before.bIssues.length, 1);
    // Passagem só do pátio A1 (a carga M02 é por organização; o recorte de pátio está nas origens).
    await grvMediaPass(rig, ctxA, pieceA1, null);
    const after = await snapshot();
    assert.deepEqual(after, before, "A2, B e C ficam iguais antes/depois da passagem de A1");
    const a1Issue = await rig.admin.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: ctxA.tenantId, source_key_ref: await grvIssueRefFor(rig, ctxA, pieceA1) } });
    assert.equal(a1Issue.reason, `${GRV_REASON_HASH};${GRV_REASON_ABSENT}`, "só a pendência de A1 ganhou a razão nova");
    // Sonda crua sob o papel sem bypass dentro do contexto de A: a pendência de B não existe para A.
    const issueB = before.bIssues[0]!;
    const seen = await withTenantRls(rig.role.client as PrismaClient, ctxA.tenantId, (tx) =>
      tx.$queryRawUnsafe<Array<{ n: number }>>('SELECT count(*)::int AS n FROM "legacy_import_issues" WHERE "id" = $1::uuid', issueB.id));
    assert.deepEqual(seen, [{ n: 0 }], "A não lê a pendência de B");
    const touched = await withTenantRls(rig.role.client as PrismaClient, ctxA.tenantId, (tx) =>
      tx.$executeRawUnsafe('UPDATE "legacy_import_issues" SET "reason" = $2 WHERE "id" = $1::uuid', issueB.id, "tentativa-cruzada"));
    assert.equal(touched, 0, "A não altera a pendência de B");
    const issueBAfter = await rig.admin.legacyImportIssue.findFirstOrThrow({ where: { id: issueB.id } });
    assert.equal(issueBAfter.reason, issueB.reason);
  });

  test("GRV-CONTEUDO-07 pendência decidida não muda na passagem seguinte", async () => {
    const rig = await grvHarness();
    const ctx = await rig.prepare("c07");
    const processId = await grvSeedProcess(rig, ctx, "c07", null);
    const piece = grvPiece("71", processId);
    await grvMediaPass(rig, ctx, piece, grvBytesA);
    await grvMediaPass(rig, ctx, piece, grvBytesB);
    const [open] = await grvIssues(rig, ctx.tenantId);
    const repository = new PrismaLegacyImportIssueRepository(rig.role.client as PrismaClient);
    await repository.resolveIssue(ctx.tenantId, open!.id, {
      state: "resolved",
      resolutionNote: "Conferência sintética da divergência.",
      actorUserId: ctx.userId,
    });
    const decided = await rig.admin.legacyImportIssue.findFirstOrThrow({ where: { id: open!.id } });
    await grvMediaPass(rig, ctx, piece, null);
    const after = await rig.admin.legacyImportIssue.findFirstOrThrow({ where: { id: open!.id } });
    assert.deepEqual(
      {
        reason: after.reason, state: after.state, resolution_note: after.resolution_note,
        resolved_by: after.resolved_by, resolved_at: after.resolved_at, updated_at: after.updated_at, updated_by: after.updated_by,
      },
      {
        reason: decided.reason, state: decided.state, resolution_note: decided.resolution_note,
        resolved_by: decided.resolved_by, resolved_at: decided.resolved_at, updated_at: decided.updated_at, updated_by: decided.updated_by,
      },
      "a decisão humana fica intacta",
    );
    assert.equal(await rig.admin.legacyImportIssue.count({ where: { tenant_id: ctx.tenantId } }), 1, "nenhuma pendência nova nasce");
    // D-DONO-1812-RESPOSTAS-1045 item 2: a razão nova fica no histórico da pendência, para revisão.
    const history = await rig.admin.auditLog.findMany({
      where: { tenant_id: ctx.tenantId, entity: "legacy_import_issue", entity_id: open!.id, action: "legacy_import.issue.reason_after_decision" },
    });
    assert.equal(history.length, 1);
    assert.equal(history[0]!.actor_user_id, ctx.userId);
    assert.deepEqual(history[0]!.metadata, { issue_code: "MISSING_MEDIA", state: "resolved", new_reasons: GRV_REASON_ABSENT.split(";") });
    // Replay da mesma razão: o histórico não duplica.
    await grvMediaPass(rig, ctx, piece, null);
    assert.equal(await rig.admin.auditLog.count({
      where: { tenant_id: ctx.tenantId, entity_id: open!.id, action: "legacy_import.issue.reason_after_decision" },
    }), 1, "replay não duplica o histórico");
  });

  async function grvIssueRefFor(rig: GrvHarness, ctx: GrvCtx, piece: LegacyM02MediaPieceInput): Promise<string> {
    void rig;
    void ctx;
    return legacyIssueKeyRef(GRV_SOURCE_SYSTEM, piece.sourceTable, piece.sourceKey);
  }
}
