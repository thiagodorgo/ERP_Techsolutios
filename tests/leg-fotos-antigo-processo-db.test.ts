import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import type { LegacyProcessPhotoGateway } from "../src/modules/legacy-archive/legacy-process-photos.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";
import { JPEG_BYTES, PDF_BYTES } from "./helpers/upload-fixtures.js";

// B-LEILAO-ENVIO-E-RETORNO FA1 — fotos do sistema antigo presas ao processo, no PostgreSQL 16, com o app inteiro
// (`createApp`) no modo prisma sob papel efêmero NOSUPERUSER NOBYPASSRLS. Duas organizações; dois pátios na primeira.
// Toda chamada vai com token de sessão, e papel, permissão, negação e alcance estão gravados no banco: pelos cabeçalhos de
// desenvolvimento o servidor usaria as permissões do catálogo. Bytes e dados sintéticos.

const connectionString = process.env.DATABASE_URL;
const CASE_TIMEOUT_MS = 120_000;
const SOURCE_SYSTEM = "legado-sintetico";
const PHOTO_FIELDS = ["available", "id", "position", "stage"];
const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly text: string; readonly bytes: Buffer; readonly headers: Headers };
type Org = { readonly id: string; readonly yards: readonly string[]; readonly profileId: string; readonly otherProfileId: string };
type Scope = { readonly yardId?: string; readonly profileId?: string; readonly organization?: true };
type Piece = {
  readonly stage?: string | null; readonly position?: string | null; readonly role?: string; readonly kind?: string;
  readonly status?: string; readonly verified?: boolean; readonly approved?: boolean; readonly variant?: "original" | "derivative";
  readonly column?: string; readonly sourceKey?: string; readonly bytes?: Buffer; readonly contentType?: string; readonly storageKey?: string;
};

if (!connectionString) {
  test("fotos do antigo no PostgreSQL requerem DATABASE_URL", { skip: "Defina o PostgreSQL descartável e rode as migrações." });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let signToken: (input: { user_id: string; tenant_id: string; email: string; roles: string[] }) => Promise<string>;
  let gateway: LegacyProcessPhotoGateway;
  let orgA: Org;
  let orgB: Org;
  let sequence = 0;
  const tenants: string[] = [];
  const storageDir = mkdtempSync(path.join(tmpdir(), "fotos-antigo-"));

  after(async () => {
    if (server) await closeServer(server);
    for (const tenantId of tenants) await sweepTenant(admin as never, tenantId, []);
    await role?.drop();
    await admin?.$disconnect();
    rmSync(storageDir, { recursive: true, force: true });
  });

  async function seedOrg(label: string, yardNames: readonly string[]): Promise<Org> {
    const tag = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({
      data: { name: `Fotos ${label} ${tag}`, slug: `fotos-${label.toLowerCase()}-${tag}`, modules: ["dashboard", "patios", "impound"] },
    });
    tenants.push(tenant.id);
    const tenant_id = tenant.id;
    const branch = await admin.branch.create({ data: { tenant_id, name: `Filial ${label}`, code: `FIL-${tag}`, kind: "FILIAL", status: "active" } });
    const yards: string[] = [];
    for (const name of yardNames) yards.push((await admin.yard.create({ data: { tenant_id, branch_id: branch.id, name, address: "Rua Exemplo, 1" } })).id);
    const daily = await admin.serviceCatalog.create({ data: { tenant_id, name: `Diária ${tag}` } });
    const profile = async (name: string) => (await admin.jurisdictionProfile.create({
      data: { tenant_id, name, scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", daily_service_catalog_id: daily.id },
    })).id;
    return { id: tenant_id, yards, profileId: await profile(`Convênio ${label} 1`), otherProfileId: await profile(`Convênio ${label} 2`) };
  }

  async function seedProcess(org: Org, yardId: string | null, plate = `T${randomUUID().slice(0, 6).toUpperCase()}`): Promise<string> {
    const profile = await admin.jurisdictionProfile.findFirstOrThrow({ where: { tenant_id: org.id, id: org.profileId } });
    const process = await admin.impoundProcess.create({
      data: {
        tenant_id: org.id, profile_id: org.profileId, yard_id: yardId, origin_authority: "Autoridade sintética", vehicle_plate: plate,
        status: "LOTTED", entered_at: new Date("2023-04-01T00:00:00.000Z"), custody_seq_head: 0, regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10, regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_daily_service_catalog_id: profile.daily_service_catalog_id,
        regime_release_requirements: [],
      },
    });
    return process.id;
  }

  async function seedPiece(org: Org, processId: string, piece: Piece = {}): Promise<{ readonly id: string; readonly bytes: Buffer; readonly file: string; readonly key: string; readonly source: string }> {
    sequence += 1;
    const status = piece.status ?? "stored";
    const stored = status === "stored";
    const bytes = piece.bytes ?? Buffer.concat([JPEG_BYTES, Buffer.from(`sintetica-${sequence}`)]);
    const key = piece.storageKey ?? `${org.id}/legacy-m02/v1/${sha(Buffer.from(`${sequence}-${randomUUID()}`))}`;
    const file = path.join(storageDir, ...key.split("/"));
    if (stored) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    const source = piece.sourceKey ?? `origem-${sequence}`;
    const role = piece.role ?? "photo";
    const row = await admin.historicalAttachment.create({
      data: {
        tenant_id: org.id, process_id: processId, source_system: SOURCE_SYSTEM, source_table: "veiculos_fotos", source_key: source,
        source_column: piece.column ?? `coluna_${sequence}`, piece_role: role, kind: piece.kind ?? role, variant: piece.variant ?? null,
        stage: piece.stage === undefined ? "ENTRY" : piece.stage, position: piece.position === undefined ? "FRONT" : piece.position,
        status, content_type: piece.contentType ?? null, manifest_ref: `manifesto-${sequence}`,
        ...(stored ? { storage_provider: "local", storage_key: key, checksum_sha256: sha(bytes), size_bytes: bytes.length } : {}),
        integrity_verified_at: stored && piece.verified !== false ? new Date() : null,
        content_check_approved_at: stored && piece.approved !== false ? new Date() : null,
      },
    });
    return { id: row.id, bytes, file, key, source };
  }

  async function actorOf(org: Org, scopes: readonly Scope[], options: { readonly permission?: string; readonly denied?: string } = {}): Promise<string> {
    const tenant_id = org.id;
    const permission = options.permission ?? "impound:read";
    const roleKey = permission === "impound:read" ? "operator" : "support";
    const user = await admin.user.create({ data: { tenant_id, name: "Pessoa sintética", email: `${randomUUID().slice(0, 12)}@fotos.test`, status: "active" } });
    const known = await admin.role.findFirst({ where: { tenant_id, key: roleKey } });
    const role_id = known?.id ?? (await admin.role.create({ data: { tenant_id, key: roleKey, name: roleKey, scope: "tenant" } })).id;
    await admin.rolePermission.createMany({ data: [{ role_id, permission_id: (await ensurePermission(admin as never, permission)).id }], skipDuplicates: true });
    await admin.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id } });
    const authored = { tenant_id, user_id: user.id, created_by: user.id, updated_by: user.id };
    for (const scope of scopes) {
      await admin.userAccessScope.create({
        data: {
          ...authored, scope_type: scope.organization ? "ORGANIZATION" : scope.yardId ? "YARD" : "AUTHORITY",
          ...(scope.yardId ? { yard_id: scope.yardId } : {}), ...(scope.profileId ? { jurisdiction_profile_id: scope.profileId } : {}),
        },
      });
    }
    if (options.denied) {
      const permission_id = (await ensurePermission(admin as never, options.denied)).id;
      await admin.userPermissionGrant.create({ data: { ...authored, permission_id, effect: "deny", starts_at: new Date(Date.now() - 3_600_000), reason: "negação individual do teste" } });
    }
    return signToken({ user_id: user.id, tenant_id, email: user.email, roles: [roleKey] });
  }

  async function get(token: string, route: string): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1${route}`, { headers: { authorization: `Bearer ${token}`, "x-screen-path": "/patios/processos" } });
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, text: bytes.toString("latin1"), bytes, headers: response.headers };
  }
  const listRoute = (processId: string) => `/impound-processes/${processId}/legacy-photos`;
  const fileRoute = (processId: string, photoId: string) => `${listRoute(processId)}/${photoId}/file`;
  const listed = (reply: Reply): Json[] => {
    assert.equal(reply.status, 200, reply.text);
    return (JSON.parse(reply.text) as Json).data;
  };

  test("preparo: papel sem superusuário e sem bypass, app no modo prisma", { timeout: CASE_TIMEOUT_MS }, async () => {
    Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma", CHECKLIST_STORAGE_PROVIDER: "local", CHECKLIST_STORAGE_LOCAL_DIR: storageDir });
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await role.client.$queryRaw<Json[]>`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, auth, photos, repository] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/legacy-archive/legacy-process-photos.js"),
      import("../src/modules/legacy-archive/legacy-archive-prisma.repository.js"),
    ]);
    signToken = auth.signAccessToken;
    gateway = new photos.LegacyProcessPhotoGateway(new repository.PrismaLegacyArchiveReadRepository(role.client));
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    baseUrl = await getBaseUrl(server);
    orgA = await seedOrg("A", ["Pátio A1", "Pátio A2"]);
    orgB = await seedOrg("B", ["Pátio B1"]);
  });

  test("fotos do antigo: patio, organizacao e processo", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard, otherYard] = orgA.yards as [string, string];
    const mine = await seedProcess(orgA, yard, "TST1A23");
    const otherPassage = await seedProcess(orgA, yard, "TST1A23"); // o mesmo carro, em outra entrada
    const elsewhere = await seedProcess(orgA, otherYard);
    const withoutYard = await seedProcess(orgA, null);
    const foreign = await seedProcess(orgB, orgB.yards[0]!);
    const photo = await seedPiece(orgA, mine);
    const passagePhoto = await seedPiece(orgA, otherPassage);
    const elsewherePhoto = await seedPiece(orgA, elsewhere);
    const yardlessPhoto = await seedPiece(orgA, withoutYard);
    const foreignPhoto = await seedPiece(orgB, foreign);

    const actor = await actorOf(orgA, [{ yardId: yard }]);
    assert.deepEqual(listed(await get(actor, listRoute(mine))), [{ id: photo.id, stage: "ENTRY", position: "FRONT", available: true }], "só a foto deste processo");
    const opened = await get(actor, fileRoute(mine, photo.id));
    assert.equal(opened.status, 200);
    assert.ok(opened.bytes.equals(photo.bytes), "os bytes da foto, intactos");
    assert.equal(opened.headers.get("content-type"), "image/jpeg");

    // Tudo que está fora responde igual ao que não existe: mesmo status e mesmo corpo.
    const missing = await get(actor, listRoute(randomUUID()));
    assert.equal(missing.status, 404, missing.text);
    const refused: ReadonlyArray<readonly [string, string, string]> = [
      ["outro pátio, lista", actor, listRoute(elsewhere)],
      ["outro pátio, arquivo", actor, fileRoute(elsewhere, elsewherePhoto.id)],
      ["sem pátio, lista", actor, listRoute(withoutYard)],
      ["sem pátio, arquivo", actor, fileRoute(withoutYard, yardlessPhoto.id)],
      ["outra organização, lista", actor, listRoute(foreign)],
      ["outra organização, arquivo", actor, fileRoute(foreign, foreignPhoto.id)],
      ["foto de outra passagem do mesmo carro", actor, fileRoute(mine, passagePhoto.id)],
      ["foto de outro pátio pelo meu processo", actor, fileRoute(mine, elsewherePhoto.id)],
      ["foto de outra organização pelo meu processo", actor, fileRoute(mine, foreignPhoto.id)],
      ["foto inexistente", actor, fileRoute(mine, randomUUID())],
      ["ids malformados", actor, fileRoute("nao-e-id", "nao-e-id")],
      ["foto malformada", actor, fileRoute(mine, "nao-e-id")],
      ["sem alcance nenhum", await actorOf(orgA, []), listRoute(mine)],
      ["só outro convênio", await actorOf(orgA, [{ profileId: orgA.otherProfileId }]), fileRoute(mine, photo.id)],
      ["organização inteira, mas a outra", await actorOf(orgB, [{ organization: true }]), fileRoute(mine, photo.id)],
    ];
    for (const [label, token, route] of refused) {
      const reply = await get(token, route);
      assert.deepEqual([reply.status, reply.text], [404, missing.text], label);
    }

    // O mesmo alcance das fotos de hoje: pátio, convênio ou organização inteira.
    for (const scope of [{ profileId: orgA.profileId }, { organization: true }] as const) {
      const token = await actorOf(orgA, [scope]);
      assert.equal((await get(token, fileRoute(mine, photo.id))).status, 200, JSON.stringify(scope));
      assert.equal(listed(await get(token, listRoute(withoutYard))).length, 1, JSON.stringify(scope));
    }

    // A permissão é a gravada no banco: papel sem a chave e negação individual não leem, nem a lista nem o arquivo.
    for (const token of [
      await actorOf(orgA, [{ organization: true }], { permission: "yard:read" }),
      await actorOf(orgA, [{ organization: true }], { denied: "impound:read" }),
    ]) {
      for (const route of [listRoute(mine), fileRoute(mine, photo.id)]) assert.equal((await get(token, route)).status, 403, route);
    }

    // A porta, chamada direto (como na L3), também não atravessa organização.
    assert.deepEqual(await gateway.listServableProcessPhotos(orgB.id, mine, "auction_package"), []);
    await assert.rejects(gateway.openServableProcessPhoto(orgB.id, mine, photo.id, "auction_package"), { statusCode: 404 });
  });

  test("fotos do antigo: so sai conferida", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard] = orgA.yards as [string, string];
    const process = await seedProcess(orgA, yard);
    const actor = await actorOf(orgA, [{ yardId: yard }]);
    // Semeadas fora de ordem: a lista sai por etapa, posição e origem.
    const repair = await seedPiece(orgA, process, { stage: "REPAIRS", position: "PHOTO_02" });
    const exit = await seedPiece(orgA, process, { stage: "EXIT", position: "PHOTO_01" });
    const rear = await seedPiece(orgA, process, { position: "REAR", sourceKey: "origem-b" });
    const rearFirst = await seedPiece(orgA, process, { position: "REAR", sourceKey: "origem-a" });
    const front = await seedPiece(orgA, process, { position: "FRONT" });
    const unavailable = [
      await seedPiece(orgA, process, { position: "LEFT", status: "missing" }),
      await seedPiece(orgA, process, { position: "RIGHT", status: "quarantine" }),
      await seedPiece(orgA, process, { position: "ROOF", status: "scan_failed" }),
      await seedPiece(orgA, process, { position: "DASH_PANEL", status: "pending_ingestion" }),
      await seedPiece(orgA, process, { position: "ENGINE", verified: false }),
      await seedPiece(orgA, process, { position: "CHASSIS_ID", approved: false }),
      await seedPiece(orgA, process, { position: "ODOMETER", bytes: PDF_BYTES, contentType: "application/pdf" }),
    ];
    const never = [
      await seedPiece(orgA, process, { stage: "DOCUMENTS", position: "PHOTO_01" }), // documento gravado como foto
      await seedPiece(orgA, process, { stage: "EXIT", position: "RELEASE_DOCUMENT" }), // documento de liberação, idem
      await seedPiece(orgA, process, { position: "DAMAGES", role: "signature" }),
      await seedPiece(orgA, process, { position: "DAMAGES", role: "pdf", bytes: PDF_BYTES }),
      await seedPiece(orgA, process, { position: "POSICAO_NOVA" }), // fora da lista fechada
      await seedPiece(orgA, process, { stage: null, position: null }),
    ];

    const list = await get(actor, listRoute(process));
    const photos = listed(list);
    assert.deepEqual(
      photos.map((item) => [item.stage, item.position, item.id, item.available]),
      [
        ["ENTRY", "FRONT", front.id, true],
        ["ENTRY", "REAR", rearFirst.id, true],
        ["ENTRY", "REAR", rear.id, true],
        ["ENTRY", "LEFT", unavailable[0]!.id, false],
        ["ENTRY", "RIGHT", unavailable[1]!.id, false],
        ["ENTRY", "ROOF", unavailable[2]!.id, false],
        ["ENTRY", "DASH_PANEL", unavailable[3]!.id, false],
        ["ENTRY", "ENGINE", unavailable[4]!.id, false],
        ["ENTRY", "CHASSIS_ID", unavailable[5]!.id, false],
        ["ENTRY", "ODOMETER", unavailable[6]!.id, false],
        ["EXIT", "PHOTO_01", exit.id, true],
        ["REPAIRS", "PHOTO_02", repair.id, true],
      ],
      "toda foto aparece, com o estado; documento e assinatura não",
    );
    for (const item of [front, rear, rearFirst, exit, repair]) assert.equal((await get(actor, fileRoute(process, item.id))).status, 200);
    const missing = await get(actor, fileRoute(process, randomUUID()));
    for (const item of [...unavailable, ...never]) {
      const reply = await get(actor, fileRoute(process, item.id));
      assert.deepEqual([reply.status, reply.text], [404, missing.text], `não abre: ${item.source}`);
    }

    // Nenhum campo interno: só os quatro da lista, e nada de chave, marca, provedor, origem ou organização em lugar nenhum.
    for (const item of photos) assert.deepEqual(Object.keys(item).sort(), PHOTO_FIELDS);
    const file = await get(actor, fileRoute(process, front.id));
    const visible = [list.text, missing.text, JSON.stringify([...list.headers]), JSON.stringify([...file.headers])].join("\n");
    for (const secret of [front.key, sha(front.bytes), orgA.id, "legacy-m02", SOURCE_SYSTEM, front.source, "veiculos_fotos", "manifesto-", "storage"]) {
      assert.ok(!visible.includes(secret), `não pode aparecer: ${secret}`);
    }

    // A lista mantém a posição da foto cujo arquivo não pode ser servido.
    const tampered = await seedPiece(orgA, process, { position: "ADDITIONAL_01" });
    writeFileSync(tampered.file, Buffer.concat([JPEG_BYTES, Buffer.from("trocada")]));
    const outside = await seedPiece(orgA, process, { position: "ADDITIONAL_02", storageKey: `${orgB.id}/${orgA.id}/${randomUUID()}` });
    const disguised = await seedPiece(orgA, process, { position: "ADDITIONAL_03", bytes: PDF_BYTES });
    for (const item of [tampered, outside, disguised]) {
      const reply = await get(actor, fileRoute(process, item.id));
      assert.deepEqual([reply.status, reply.text], [404, missing.text], item.source);
    }
    const lost = await seedPiece(orgA, process, { position: "ADDITIONAL_04" });
    rmSync(lost.file);
    const unreachable = await get(actor, fileRoute(process, lost.id));
    assert.equal(unreachable.status, 503, unreachable.text);
    assert.ok(!unreachable.text.includes(lost.key) && !unreachable.text.includes(path.basename(storageDir)), "a falha não conta onde o arquivo mora");

    const availability = new Map(listed(await get(actor, listRoute(process))).map((photo) => [photo.id, photo.available]));
    assert.equal(availability.get(front.id), true);
    for (const item of [tampered, outside, disguised, lost]) {
      assert.equal(availability.get(item.id), false, item.source);
    }
  });

  test("fotos do antigo: original e derivada sao uma foto", { timeout: CASE_TIMEOUT_MS }, async () => {
    const [yard] = orgA.yards as [string, string];
    const process = await seedProcess(orgA, yard);
    const actor = await actorOf(orgA, [{ yardId: yard }]);
    const pair = (position: string, original: Piece, derivative: Piece) => {
      const origin = { position, column: `par_${position}`, sourceKey: "par" };
      return Promise.all([
        seedPiece(orgA, process, { ...origin, ...derivative, variant: "derivative" }),
        seedPiece(orgA, process, { ...origin, ...original, variant: "original" }),
      ]);
    };
    const [bothDerivative, bothOriginal] = await pair("FRONT", {}, {});
    const [onlyDerivative] = await pair("REAR", { status: "missing" }, {});
    const [, noneOriginal] = await pair("LEFT", { status: "missing" }, { status: "quarantine" });
    // A original está guardada como documento: a derivada, em etapa de entrada, não a põe para fora.
    const [strayDerivative] = await pair("RIGHT", { stage: "DOCUMENTS", position: "PHOTO_03" }, {});

    assert.deepEqual(listed(await get(actor, listRoute(process))), [
      { id: bothOriginal.id, stage: "ENTRY", position: "FRONT", available: true },
      { id: onlyDerivative.id, stage: "ENTRY", position: "REAR", available: true },
      { id: noneOriginal.id, stage: "ENTRY", position: "LEFT", available: false },
    ]);
    assert.equal((await get(actor, fileRoute(process, onlyDerivative.id))).status, 200);
    assert.equal((await get(actor, fileRoute(process, strayDerivative.id))).status, 404);
    assert.equal((await get(actor, fileRoute(process, bothDerivative.id))).status, 404);

    writeFileSync(bothOriginal.file, PDF_BYTES);
    const afterChange = listed(await get(actor, listRoute(process)));
    assert.deepEqual(afterChange.find((photo) => photo.position === "FRONT"), {
      id: bothDerivative.id, stage: "ENTRY", position: "FRONT", available: true,
    });
    assert.equal((await get(actor, fileRoute(process, bothDerivative.id))).status, 200);
  });

  test("fotos do antigo: o pacote do leiloeiro so leva entrada", { timeout: CASE_TIMEOUT_MS }, async () => {
    const process = await seedProcess(orgA, orgA.yards[0]!);
    const entry = await seedPiece(orgA, process, { position: "FRONT" });
    const held = await seedPiece(orgA, process, { position: "REAR", status: "quarantine" });
    const blocked = [
      await seedPiece(orgA, process, { stage: "EXIT", position: "PHOTO_01" }),
      await seedPiece(orgA, process, { stage: "REPAIRS", position: "PHOTO_01" }),
      await seedPiece(orgA, process, { stage: "DOCUMENTS", position: "PHOTO_01" }),
      await seedPiece(orgA, process, { stage: "EXIT", position: "RELEASE_DOCUMENT" }),
      await seedPiece(orgA, process, { position: "DAMAGES", role: "signature" }),
    ];
    assert.deepEqual(await gateway.listServableProcessPhotos(orgA.id, process, "auction_package"), [
      { id: entry.id, stage: "ENTRY", position: "FRONT", available: true },
      { id: held.id, stage: "ENTRY", position: "REAR", available: false },
    ]);
    const file = await gateway.openServableProcessPhoto(orgA.id, process, entry.id, "auction_package");
    assert.ok(file.body.equals(entry.bytes));
    assert.equal(file.fileName, `foto-sistema-antigo-${entry.id}.jpg`);
    for (const item of [held, ...blocked]) {
      await assert.rejects(gateway.openServableProcessPhoto(orgA.id, process, item.id, "auction_package"), { statusCode: 404 }, item.source);
    }
  });
}
