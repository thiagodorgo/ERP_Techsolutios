// B-GRV-VEICULO-CUSTODIA-VIRADA — Postgres 16, pela porta de produção. A custódia do legado vira histórico datado na
// cadeia assinada do ERP (`custody_events` do tipo LEGACY_IMPORT, com seq/prev_hash/hash, head do processo e
// cross-anchor em audit_logs — decisão do dono de 18/12, item 4; errata E-CX-03/E-CX-04). Foto e vistoria pegam a
// passagem pela própria data (item 3 de 17/12); sem data ficam retidas (item 5 de 18/12; E-CX-06).
// T-03, T-04, T-05b, T-06 (a/b/c), T-08, T-09 do plano. Papel efêmero NOSUPERUSER NOBYPASSRLS por padrão; T-06(b) e
// T-09 também como superusuário, porque sob RLS o predicado tenant-first e a transação única são redundantes e a
// mutação passaria despercebida. Dados sintéticos, instantes fixos, sem relógio, sem skip.

import "dotenv/config";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { applyLegacyM02Media } from "../src/modules/legacy-import/importers/m02-media.import.js";
import type {
  LegacyM02MediaCustody,
  LegacyM02MediaPieceInput,
  LegacyM02MediaPrivateCopy,
} from "../src/modules/legacy-import/importers/m02-media.js";
import type { LegacyMediaObjectStore } from "../src/modules/legacy-import/media/ingest.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  cleanupGrvTenants,
  createGrvTenant,
  inspectionRow,
  m02RunnerInput,
  newImportBatch,
  provisionCurrentYardTemplates,
  readChain,
  runnerFor,
  seedImpoundProcess,
  seedLegacyCustodyEvent,
  SOURCE_SYSTEM,
  type GrvTenant,
} from "./helpers/grv-custodia-fixture.js";

const connectionString = process.env.DATABASE_URL;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const sha = (buffer: Buffer): string => createHash("sha256").update(buffer).digest("hex");

function copyOf(files: ReadonlyMap<string, Buffer>): LegacyM02MediaPrivateCopy {
  return { async readPiece({ sourceRef }) { return files.get(sourceRef) ?? null; } };
}

function objectStore(): LegacyMediaObjectStore {
  return {
    async storeVerified(input) {
      return { storageProvider: "local", storageKey: input.objectKey ?? `${input.tenantId}/${input.importBatchId}/${input.checksumSha256}` };
    },
    async storeEncrypted(input) {
      const checksumSha256 = sha(input.plaintext);
      return { storageProvider: "local", storageKey: `${input.tenantId}/${input.importBatchId}/enc/${checksumSha256}`, checksumSha256, sizeBytes: input.plaintext.length };
    },
  };
}

type PieceSpec = {
  readonly ref: string;
  readonly key: string;
  readonly custody: LegacyM02MediaCustody;
  readonly eventAt: string | null;
  readonly episode: { readonly sourceKey: string; readonly vehicleSourceKey: string; readonly enteredAt: string | null; readonly exitedAt: string | null };
};

function photo(spec: PieceSpec): LegacyM02MediaPieceInput {
  return {
    sourceRef: spec.ref,
    sourceTable: "veiculos_fotos",
    sourceKey: spec.key,
    sourceColumn: "vef_nome_foto_adicional1",
    kind: "photo",
    stage: "ENTRY",
    position: "FRONT",
    custody: spec.custody,
    eventAt: spec.eventAt,
    episode: spec.episode,
  };
}

function bytesFor(ref: string): Buffer {
  return Buffer.concat([JPEG, Buffer.from(`synthetic-${ref}`)]);
}

async function importPhotos(client: PrismaClient, tenant: GrvTenant, pieces: readonly LegacyM02MediaPieceInput[], files?: ReadonlyMap<string, Buffer>) {
  const copy = copyOf(files ?? new Map(pieces.map((piece) => [piece.sourceRef, bytesFor(piece.sourceRef)])));
  return applyLegacyM02Media(client, tenant.tenantId, {
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: tenant.seedBatchId,
    actorUserId: tenant.userId,
    pieces,
    copy,
    objects: objectStore(),
  });
}

async function seedHistoricalRecord(admin: PrismaClient, tenantId: string, sourceKey: string): Promise<string> {
  const record = await withTenantRls(admin, tenantId, (tx) =>
    tx.historicalRecord.create({
      data: {
        tenant_id: tenantId,
        source_system: SOURCE_SYSTEM,
        source_table: "veiculos",
        source_key: sourceKey,
        record_class: "historical",
        period_state: "historical",
        payload: { synthetic: sourceKey },
        payload_schema_version: "veiculos@1",
      },
      select: { id: true },
    }),
  );
  return record.id;
}

async function photoRow(admin: PrismaClient, tenantId: string, ref: string) {
  return admin.historicalAttachment.findFirst({ where: { tenant_id: tenantId, manifest_ref: ref } });
}

async function issuesOf(admin: PrismaClient, tenantId: string) {
  return admin.legacyImportIssue.findMany({ where: { tenant_id: tenantId }, orderBy: { created_at: "asc" } });
}

/** O que a peça tocou fora da cadeia: as superfícies do CA-08 que não são do processo. */
async function writeSurfaces(admin: PrismaClient, tenantId: string) {
  return {
    runs: await admin.checklistRun.count({ where: { tenant_id: tenantId } }),
    answers: await admin.checklistRunAnswer.count({ where: { tenant_id: tenantId } }),
    historicalAttachments: await admin.historicalAttachment.count({ where: { tenant_id: tenantId } }),
    attachments: await admin.attachment.count({ where: { tenant_id: tenantId } }),
    custodyEvents: await admin.custodyEvent.count({ where: { tenant_id: tenantId } }),
    anchors: await admin.auditLog.count({ where: { tenant_id: tenantId, action: "impound.custody_event.appended" } }),
  };
}

async function bootstrap() {
  const admin = createPrismaClient(connectionString!);
  const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
  const [attrs] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${role.roleName}'`,
  );
  assert.equal(attrs?.rolsuper, false, "papel de aplicação não pode ser superuser");
  assert.equal(attrs?.rolbypassrls, false, "papel de aplicação não pode ter BYPASSRLS");
  const [self] = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean }>>(`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`);
  assert.equal(self?.rolsuper, true, "o cliente administrativo é superusuário (T-06(b) e T-09 dependem disso)");
  const created: string[] = [];
  return { admin, role, created };
}

if (!connectionString) {
  test("B-GRV-CUSTODIA-VIRADA · DB tests exigem DATABASE_URL", { skip: "Executado no backend-postgres do CI." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  after(async () => {
    if (!harnessPromise) return;
    const rig = await harnessPromise;
    await cleanupGrvTenants(rig.admin, rig.created);
    await rig.role.drop();
    await rig.admin.$disconnect();
  });

  // ── T-03 — duas passadas (aberta → encerrada) e replay: cadeia assinada, append-only e idempotente ──
  test("B-GRV T-03: a entrada e a saída datadas viram 2 LEGACY_IMPORT assinados no processo; replay não muda contagem, head nem hash", async () => {
    const rig = await harness();
    const tenant = await createGrvTenant(rig.admin, "t03", rig.created);
    const processId = await seedImpoundProcess(rig.admin, tenant.tenantId, "t03");
    const historicalId = await seedHistoricalRecord(rig.admin, tenant.tenantId, "V1");
    const episode = { sourceKey: "passagem-1", vehicleSourceKey: "V1", enteredAt: "2019-01-15T10:00:00.000Z" };
    const client = rig.role.client as PrismaClient;

    // Passada 1: o legado mostra a custódia aberta.
    await importPhotos(client, tenant, [photo({ ref: "f:1", key: "1", custody: { kind: "open", processId }, eventAt: "2019-02-01T12:00:00.000Z", episode: { ...episode, exitedAt: null } })]);
    const afterOpen = await readChain(rig.admin, tenant.tenantId, processId);
    assert.equal(afterOpen.valid, true, "verifyChain íntegro depois da entrada");
    assert.equal(afterOpen.events.length, 1);
    assert.equal(afterOpen.events[0]!.type, "LEGACY_IMPORT");
    assert.equal(afterOpen.events[0]!.occurredAt, "2019-01-15T10:00:00.000Z", "o evento leva a data do legado");
    assert.equal(afterOpen.headSeq, 1);
    assert.equal(afterOpen.headHash, afterOpen.events[0]!.hash, "head do processo = hash do último evento");
    assert.deepEqual(afterOpen.anchors, [{ seq: 1, hash: afterOpen.events[0]!.hash }], "cross-anchor em audit_logs");
    const payload = afterOpen.events[0]!.payload as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(payload).sort(),
      ["episode_source_key", "legacy_event_key", "legacy_event_type", "source", "source_system", "vehicle_source_key"],
      "payload só com a allowlist (sem tenant, caminho, arquivo nem payload bruto)",
    );
    assert.equal(payload.legacy_event_type, "ENTRY");

    // Passada 2: o legado já mostra a custódia encerrada (registro histórico) e a data da saída.
    const closed = photo({ ref: "f:1", key: "1", custody: { kind: "closed", historicalRecordId: historicalId }, eventAt: "2019-02-01T12:00:00.000Z", episode: { ...episode, exitedAt: "2019-03-01T09:00:00.000Z" } });
    await importPhotos(client, await newImportBatch(rig.admin, tenant), [closed]);
    const afterClose = await readChain(rig.admin, tenant.tenantId, processId);
    assert.equal(afterClose.valid, true, "verifyChain íntegro depois da saída");
    assert.equal(afterClose.events.length, 2, "dois LEGACY_IMPORT no mesmo processo");
    assert.deepEqual(afterClose.events[0], afterOpen.events[0], "a entrada fica idêntica: a cadeia é append-only");
    assert.equal((afterClose.events[1]!.payload as Record<string, unknown>).legacy_event_type, "EXIT");
    assert.equal(afterClose.events[1]!.occurredAt, "2019-03-01T09:00:00.000Z");
    assert.equal(afterClose.headSeq, 2);
    assert.equal(afterClose.headHash, afterClose.events[1]!.hash);
    assert.equal(afterClose.anchors.length, 2);

    // Replay da passada 2: nada muda (contagem, head, hash, cross-anchor).
    await importPhotos(client, await newImportBatch(rig.admin, tenant), [closed]);
    const afterReplay = await readChain(rig.admin, tenant.tenantId, processId);
    assert.deepEqual(afterReplay, afterClose, "replay não cria evento, não avança o head e não cria cross-anchor");
  });

  // ── T-04 — o R5: fechar a custódia entre passadas não troca o dono da peça ──
  test("B-GRV T-04: a peça mantém o processo da passagem quando a custódia fecha depois; held 0, sem placement_divergence, linha igual", async () => {
    const rig = await harness();
    const tenant = await createGrvTenant(rig.admin, "t04", rig.created);
    const processId = await seedImpoundProcess(rig.admin, tenant.tenantId, "t04");
    const historicalId = await seedHistoricalRecord(rig.admin, tenant.tenantId, "V4");
    const episode = { sourceKey: "passagem-4", vehicleSourceKey: "V4", enteredAt: "2020-05-01T08:00:00.000Z" };
    const client = rig.role.client as PrismaClient;

    const first = await importPhotos(client, tenant, [photo({ ref: "f:4", key: "4", custody: { kind: "open", processId }, eventAt: "2020-05-02T08:00:00.000Z", episode: { ...episode, exitedAt: null } })]);
    assert.equal(first.stored, 1);
    const before = await photoRow(rig.admin, tenant.tenantId, "f:4");
    assert.equal(before?.process_id, processId);

    // A passada 2 é outro lote, como na migração real (é aí que a custódia congelada divergia).
    const second = await importPhotos(client, await newImportBatch(rig.admin, tenant), [photo({ ref: "f:4", key: "4", custody: { kind: "closed", historicalRecordId: historicalId }, eventAt: "2020-05-02T08:00:00.000Z", episode: { ...episode, exitedAt: "2020-06-01T08:00:00.000Z" } })]);
    assert.equal(second.held, 0, "nenhuma peça retida");
    assert.equal(second.stored, 1);
    const afterRow = await photoRow(rig.admin, tenant.tenantId, "f:4");
    assert.deepEqual(afterRow, before, "a linha fica igual campo a campo (dono, estágio, posição, hash, provas)");
    assert.equal(
      await rig.admin.historicalAttachment.count({ where: { tenant_id: tenant.tenantId } }),
      1,
      "uma linha só: a custódia que muda não abre 2ª linha pelo registro histórico (o R5 de hoje)",
    );
    const issues = await issuesOf(rig.admin, tenant.tenantId);
    assert.equal(issues.filter((issue) => issue.reason?.includes("placement_divergence")).length, 0, "sem placement_divergence");
    assert.equal(issues.length, 0, "nenhuma pendência");
  });

  // ── T-05b — a vistoria pega a passagem pela própria data, pela cadeia assinada (não pelo mapa) ──
  test("B-GRV T-05b: com eventos assinados, a run vai para a 2ª passagem pela data; a 1ª passagem recebe a vistoria da época; fora de passagem fica retida", async () => {
    const rig = await harness();
    const tenant = await createGrvTenant(rig.admin, "t05b", rig.created);
    await provisionCurrentYardTemplates(rig.admin, tenant);
    const p1 = await seedImpoundProcess(rig.admin, tenant.tenantId, "t05b-p1");
    const p2 = await seedImpoundProcess(rig.admin, tenant.tenantId, "t05b-p2");
    for (const event of [
      { processId: p1, episodeSourceKey: "passagem-a", legacyEventType: "ENTRY", occurredAt: "2019-01-01T00:00:00.000Z" },
      { processId: p1, episodeSourceKey: "passagem-a", legacyEventType: "EXIT", occurredAt: "2019-06-01T00:00:00.000Z" },
      { processId: p2, episodeSourceKey: "passagem-b", legacyEventType: "ENTRY", occurredAt: "2023-01-01T00:00:00.000Z" },
    ] as const) {
      await seedLegacyCustodyEvent(rig.admin, tenant.tenantId, { ...event, vehicleSourceKey: "500" });
    }
    // O mapa congelado aponta para a 1ª passagem: com eventos, ele NÃO decide (E-CX-07).
    const { repo, runner } = runnerFor(rig.role.client as PrismaClient);
    await repo.putRecordMap(tenant.tenantId, {
      sourceSystem: SOURCE_SYSTEM,
      sourceTable: "veiculos",
      sourceKey: "500",
      targetModel: "ImpoundProcess",
      targetId: p1,
      relationType: "1:1",
      importBatchId: tenant.seedBatchId,
    });

    const batch = await runner.run(
      m02RunnerInput(tenant.tenantId, [
        {
          name: "vistoriacarro",
          rows: [
            inspectionRow("vistoriacarro", "51", "500", { vi_data: "2023-04-10", vi_obs: "VISTORIA DA SEGUNDA PASSAGEM" }),
            inspectionRow("vistoriacarro", "52", "500", { vi_data: "2019-03-10", vi_obs: "VISTORIA DA PRIMEIRA PASSAGEM" }),
            inspectionRow("vistoriacarro", "53", "500", { vi_data: "2020-01-10", vi_obs: "VISTORIA FORA DE PASSAGEM" }),
          ],
        },
      ]),
    );
    assert.equal(batch.state, "done");
    const runOf = async (key: string) => {
      const map = await rig.admin.legacyInspectionMap.findFirstOrThrow({ where: { tenant_id: tenant.tenantId, source_table: "vistoriacarro", source_key: key } });
      return map.run_id === null ? null : rig.admin.checklistRun.findFirstOrThrow({ where: { tenant_id: tenant.tenantId, id: map.run_id } });
    };
    const second = await runOf("51");
    assert.ok(second, "a vistoria de 2023 tem run");
    assert.equal(second.related_entity_type, "impound_process");
    assert.equal(second.related_entity_id, p2, "2023 cai na 2ª passagem (P2), não no mapa congelado");
    assert.equal(second.template_version, 1, "a run aponta para a versão 1 do legado");
    const first = await runOf("52");
    assert.equal(first?.related_entity_id, p1, "2019 cai na 1ª passagem (P1)");
    assert.equal(await runOf("53"), null, "entre as passagens: sem run");
    const held = await issuesOf(rig.admin, tenant.tenantId);
    assert.ok(held.some((issue) => issue.reason?.includes("no_unique_destination")), "a fora de passagem fica retida para revisão");
    assert.equal(batch.rows_held, 1n);
  });

  // ── T-06 — isolamento: três organizações, dois pátios, papel sem bypass e superusuário ──
  test("B-GRV T-06: (a) B e C intactos; (b) evento de B nunca é lido por A, sob RLS e sem RLS; (c) a peça do pátio A1 nunca vai para o processo do pátio A2", async () => {
    const rig = await harness();
    const tenantB = await createGrvTenant(rig.admin, "t06b", rig.created);
    const tenantC = await createGrvTenant(rig.admin, "t06c", rig.created);
    const processB = await seedImpoundProcess(rig.admin, tenantB.tenantId, "t06b");
    const processC = await seedImpoundProcess(rig.admin, tenantC.tenantId, "t06c");
    // B e C têm a MESMA chave de origem (sistema, passagem e veículo) que A vai importar, com entrada anterior.
    for (const [tenant, processId] of [[tenantB, processB], [tenantC, processC]] as const) {
      await seedLegacyCustodyEvent(rig.admin, tenant.tenantId, { processId, episodeSourceKey: "passagem-6", vehicleSourceKey: "V6", legacyEventType: "ENTRY", occurredAt: "2018-01-01T00:00:00.000Z" });
    }
    const chainB = await readChain(rig.admin, tenantB.tenantId, processB);
    const chainC = await readChain(rig.admin, tenantC.tenantId, processC);

    const episode = { sourceKey: "passagem-6", vehicleSourceKey: "V6", enteredAt: "2019-01-01T00:00:00.000Z", exitedAt: null };
    for (const [tag, client] of [["rls", rig.role.client as PrismaClient], ["super", rig.admin]] as const) {
      const tenantA = await createGrvTenant(rig.admin, `t06a-${tag}`, rig.created);
      const processA1 = await seedImpoundProcess(rig.admin, tenantA.tenantId, `t06a1-${tag}`);
      const processA2 = await seedImpoundProcess(rig.admin, tenantA.tenantId, `t06a2-${tag}`);
      // Pátio A2: outro veículo, com passagem aberta e evento próprio.
      await seedLegacyCustodyEvent(rig.admin, tenantA.tenantId, { processId: processA2, episodeSourceKey: "passagem-a2", vehicleSourceKey: "V7", legacyEventType: "ENTRY", occurredAt: "2019-01-01T00:00:00.000Z" });
      const chainA2 = await readChain(rig.admin, tenantA.tenantId, processA2);

      const result = await importPhotos(client, tenantA, [
        photo({ ref: "f:6", key: "6", custody: { kind: "open", processId: processA1 }, eventAt: "2019-02-01T00:00:00.000Z", episode }),
      ]);
      assert.equal(result.stored, 1, `${tag}: a peça de A é gravada`);
      assert.equal(result.held, 0, `${tag}: o evento de B não torna a peça de A ambígua nem a desvia`);
      const row = await photoRow(rig.admin, tenantA.tenantId, "f:6");
      assert.equal(row?.process_id, processA1, `${tag}: a peça de A fica no processo de A1`);
      const chainA1 = await readChain(rig.admin, tenantA.tenantId, processA1);
      assert.equal(chainA1.valid, true);
      assert.equal(chainA1.events.length, 1, `${tag}: A1 recebe a PRÓPRIA entrada`);
      assert.equal(chainA1.events[0]!.occurredAt, "2019-01-01T00:00:00.000Z", `${tag}: a data é a de A, não a de B`);
      assert.deepEqual(await readChain(rig.admin, tenantA.tenantId, processA2), chainA2, `${tag}: o processo de A2 não recebe nada da peça de A1`);
      assert.equal(await rig.admin.historicalAttachment.count({ where: { tenant_id: tenantA.tenantId, process_id: processA2 } }), 0);
    }
    assert.deepEqual(await readChain(rig.admin, tenantB.tenantId, processB), chainB, "B intacto");
    assert.deepEqual(await readChain(rig.admin, tenantC.tenantId, processC), chainC, "C intacto");
    assert.equal(await rig.admin.historicalAttachment.count({ where: { tenant_id: { in: [tenantB.tenantId, tenantC.tenantId] } } }), 0, "nada de A em B nem em C");
  });

  // ── T-08 — sem data: foto e vistoria ficam retidas; zero escrita nas seis superfícies ──
  test("B-GRV T-08: foto sem data fica retida com custody_event_undated e vistoria sem data fica retida; nenhuma run, resposta, anexo, evento, head ou cross-anchor", async () => {
    const rig = await harness();
    const tenant = await createGrvTenant(rig.admin, "t08", rig.created);
    await provisionCurrentYardTemplates(rig.admin, tenant);
    const processId = await seedImpoundProcess(rig.admin, tenant.tenantId, "t08");
    const client = rig.role.client as PrismaClient;

    const media = await importPhotos(client, tenant, [
      photo({ ref: "f:8", key: "8", custody: { kind: "open", processId }, eventAt: null, episode: { sourceKey: "passagem-8", vehicleSourceKey: "800", enteredAt: "2019-01-01T00:00:00.000Z", exitedAt: null } }),
    ]);
    assert.equal(media.held, 1, "a foto sem data fica retida");
    assert.equal(media.stored, 0);
    const issues = await issuesOf(rig.admin, tenant.tenantId);
    assert.deepEqual(
      issues.map((issue) => [issue.issue_code, issue.reason]),
      [["ORPHAN_PARENT", "vef_nome_foto_adicional1:custody_event_undated"]],
      "motivo determinístico, sem passagem presumida",
    );

    const { runner } = runnerFor(client);
    const batch = await runner.run(
      m02RunnerInput(tenant.tenantId, [{ name: "vistoriacarro", rows: [inspectionRow("vistoriacarro", "81", "800", { vi_data: null, vi_obs: "VISTORIA SEM DATA" })] }]),
    );
    assert.equal(batch.rows_held, 1n, "a vistoria sem data fica retida");
    assert.ok((await issuesOf(rig.admin, tenant.tenantId)).length >= 2, "a vistoria sem data tem pendência própria");

    assert.deepEqual(
      await writeSurfaces(rig.admin, tenant.tenantId),
      { runs: 0, answers: 0, historicalAttachments: 0, attachments: 0, custodyEvents: 0, anchors: 0 },
      "zero escrita: run, resposta, anexo, evento da cadeia e cross-anchor",
    );
    const chain = await readChain(rig.admin, tenant.tenantId, processId);
    assert.equal(chain.headSeq, 0, "o head do processo não avança");
    assert.equal(chain.headHash, null);
  });

  // ── T-09 — atomicidade: falha depois do append recua evento, head, cross-anchor e reserva ──
  test("B-GRV T-09: falha injetada depois do append da entrada e antes do fim da fatia não deixa evento, head, cross-anchor nem anexo (superusuário)", async () => {
    const rig = await harness();
    const tenant = await createGrvTenant(rig.admin, "t09", rig.created);
    const processId = await seedImpoundProcess(rig.admin, tenant.tenantId, "t09");
    const episode = { sourceKey: "passagem-9", vehicleSourceKey: "V9", enteredAt: "2019-01-01T00:00:00.000Z", exitedAt: null };
    const pieces = [
      photo({ ref: "f:9a", key: "9", custody: { kind: "open", processId }, eventAt: "2019-02-01T00:00:00.000Z", episode }),
      // Mesma fatia, depois da 1ª: bytes que não são imagem nem PDF → content_unrecognized na fase A.
      photo({ ref: "f:9b", key: "90", custody: { kind: "open", processId }, eventAt: "2019-02-02T00:00:00.000Z", episode }),
    ];
    const files = new Map([
      ["f:9a", bytesFor("f:9a")],
      ["f:9b", Buffer.from("texto-sintetico-sem-assinatura-de-arquivo")],
    ]);
    const before = await readChain(rig.admin, tenant.tenantId, processId);

    const failure = await importPhotos(rig.admin, tenant, pieces, files).then(
      () => null,
      (error: unknown) => error,
    );
    assert.ok(failure instanceof Error, "a fatia falha");

    // O estado vem ANTES da mensagem: a prova é que nada escapou da transação da fatia.
    const afterFailure = await readChain(rig.admin, tenant.tenantId, processId);
    assert.deepEqual(afterFailure, before, "evento, head e cross-anchor sem mudança");
    assert.equal(afterFailure.valid, true);
    assert.deepEqual(
      await writeSurfaces(rig.admin, tenant.tenantId),
      { runs: 0, answers: 0, historicalAttachments: 0, attachments: 0, custodyEvents: 0, anchors: 0 },
      "nada da fatia persiste",
    );
    assert.match(failure.message, /content_unrecognized/, "a falha é a injetada (bytes sem assinatura de arquivo)");
  });
}
