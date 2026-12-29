// B-CONFIGURACOES-USUARIO (F2) — foto, sessões e senha para ativar o segundo fator, medidas pela ROTA, com token assinado e
// sessões gravadas no Postgres, sob o papel efêmero NOSUPERUSER NOBYPASSRLS (o RLS existe de verdade). Sem migração.
//
//   T-06  a foto recusa o que não deve, é só da própria pessoa e some ao remover                · CA-06 · M-06
//   T-06c duas trocas ao mesmo tempo deixam uma foto; falha na retirada reverte a troca e preserva a foto atual · CA-06
//   T-07  sair dos outros mantém só a sessão atual; colega e outra organização intactos          · CA-07 · M-07
//   T-16  sair deste não alcança sessão de colega: alheia responde igual a inexistente           · CA-16 · M-16
//   T-15  ativar o segundo fator exige a senha, e a errada conta para o bloqueio                 · CA-15 · M-15
//
// Vermelho-controle: na main as rotas `/me/photo`, `/me/sessions` dão 404 e `/auth/mfa/enroll` ativa sem senha (201).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

if (!url) {
  test("B-CONFIG-USUARIO seguranca db requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const storageDir = mkdtempSync(join(tmpdir(), "config-usuario-foto-"));
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";
  process.env.CHECKLIST_STORAGE_PROVIDER = "local";
  process.env.CHECKLIST_STORAGE_LOCAL_DIR = storageDir;

  const admin: PrismaClient = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const tenantIds: string[] = [];
  const suffix = randomUUID().slice(0, 8);
  const PASSWORD = `Senha-certa-${suffix}`;
  const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
  const IP = "203.0.113.77";

  type Person = { id: string; tenantId: string; email: string; name: string };
  const people: Record<string, Person> = {};
  let signToken: (person: Person, sessionId?: string) => Promise<string>;

  async function openSession(person: Person, options: { userAgent?: string; expired?: boolean; ageMinutes?: number } = {}): Promise<string> {
    const createdAt = new Date(Date.now() - (options.ageMinutes ?? 0) * 60_000);
    const row = await admin.authSession.create({
      data: {
        tenant_id: person.tenantId, user_id: person.id, refresh_token_hash: `hash-${randomUUID()}`, user_agent: options.userAgent ?? CHROME,
        ip_address: IP, created_at: createdAt, expires_at: new Date(Date.now() + (options.expired ? -60_000 : 3_600_000)),
      },
    });
    return row.id;
  }
  const isLive = async (id: string) => (await admin.authSession.findUniqueOrThrow({ where: { id } })).revoked_at === null;

  async function call(person: Person, sessionId: string | undefined, method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { authorization: `Bearer ${await signToken(person, sessionId)}` };
    const form = body instanceof FormData;
    if (body !== undefined && !form) headers["content-type"] = "application/json";
    const response = await fetch(`${baseUrl}${path}`, { method, headers, ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}) });
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.toString("utf8");
    const json = (response.headers.get("content-type") ?? "").includes("json") && text ? (JSON.parse(text) as Record<string, any>) : {};
    return { status: response.status, bytes, text, json, headers: response.headers };
  }

  function segment(marker: number, payload: Buffer): Buffer {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([head, payload]);
  }
  // JPG de estrutura válida, 512 × 512; `mark` torna cada arquivo diferente do outro.
  function jpeg(mark: string, extra: Buffer = Buffer.alloc(0), side = 512): Buffer {
    const frame = Buffer.alloc(15);
    frame[0] = 8;
    frame.writeUInt16BE(side, 1);
    frame.writeUInt16BE(side, 3);
    return Buffer.concat([
      Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")), extra,
      segment(0xc0, frame), segment(0xda, Buffer.alloc(10)), Buffer.from(mark, "latin1"), Buffer.from([0xff, 0xd9]),
    ]);
  }
  function form(buffer: Buffer, type = "image/jpeg", name = "minha foto na praia.jpg", fields: Record<string, string> = {}): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    data.set("file", new Blob([new Uint8Array(buffer)], { type }), name);
    return data;
  }
  const activePhotos = (person: Person) =>
    admin.attachment.findMany({ where: { tenant_id: person.tenantId, entity_type: "user_profile_photo", entity_id: person.id, deleted_at: null } });
  function storedFiles(dir = storageDir): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory() ? storedFiles(full) : [full];
    });
  }

  async function clearOwn(): Promise<void> {
    if (tenantIds.length === 0) return;
    const where = { tenant_id: { in: [...tenantIds] } };
    await admin.attachment.deleteMany({ where });
    await admin.auditLog.deleteMany({ where });
    await admin.user.deleteMany({ where });
    await admin.tenant.deleteMany({ where: { id: { in: [...tenantIds] } } });
  }

  before(async () => {
    const [{ signAccessToken }, { hashPassword }] = await Promise.all([
      import("../src/modules/auth/index.js"),
      import("../src/modules/auth/services/password.service.js"),
    ]);
    signToken = (person, sessionId) =>
      signAccessToken({ user_id: person.id, tenant_id: person.tenantId, email: person.email, roles: ["operator"], ...(sessionId ? { session_id: sessionId } : {}) });

    const password = await hashPassword(PASSWORD);
    const tenantOf = async (letter: string) => {
      const tenant = await admin.tenant.create({ data: { name: `Organização Segurança ${letter} ${suffix}`, slug: `seg-${letter.toLowerCase()}-${suffix}` } });
      tenantIds.push(tenant.id);
      return tenant.id;
    };
    const X = await tenantOf("X");
    const Y = await tenantOf("Y");
    for (const [key, tenantId] of [["ana", X], ["bruno", X], ["yara", Y]] as const) {
      const email = `seg-${key}-${suffix}@example.invalid`;
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: `${key} Segurança ${suffix}`, email, status: "active" } });
      await admin.localAuthCredential.create({
        data: { tenant_id: tenantId, user_id: user.id, email, password_hash: password.password_hash, password_algorithm: password.password_algorithm },
      });
      people[key] = { id: user.id, tenantId, email, name: user.name };
    }

    role = await createEphemeralRole(admin, url);
    // O cliente global vira o papel efêmero ANTES de qualquer import que abra o Prisma da casa.
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [{ default: express }, { attachAuthenticatedActor }, { createAccountRouter }, { createAuthRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/account/account.routes.js"),
      import("../src/modules/auth/routes/auth.routes.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", createAuthRouter());
    app.use("/api/v1", attachAuthenticatedActor(), createAccountRouter());
    server = app.listen(0, "127.0.0.1");
    baseUrl = `${await getBaseUrl(server)}/api/v1`;
  });

  after(async () => {
    try {
      if (server) await closeServer(server);
      await clearOwn();
    } finally {
      rmSync(storageDir, { recursive: true, force: true });
      try { if (role) await role.drop(); } finally { await admin.$disconnect(); }
    }
  });

  test("B-CONFIG-USUARIO T-06: a foto recusa o que não deve e some ao remover", async () => {
    const { ana, bruno, yara } = people;
    const [{ FakeEvidenceScanner }, { setEvidenceScannerForTests, resetEvidenceScannerForTests }, { createDefaultAttachmentService }, { PERMISSION_CATALOG }] = await Promise.all([
      import("../src/modules/evidence/evidence-storage.js"),
      import("../src/modules/evidence/evidence-scanner.factory.js"),
      import("../src/modules/attachments/attachment.service.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
    ]);
    const sAna = await openSession(ana);
    const sBruno = await openSession(bruno);
    const sYara = await openSession(yara);
    const motivo = (r: { status: number; json: Record<string, any> }) => `${r.status} ${r.json.error?.reason ?? "ok"}`;

    const semFoto = await call(ana, sAna, "GET", "/me/photo");
    assert.equal(motivo(semFoto), "404 photo_not_found", "na main a rota não existe");

    // Recusas: nada é guardado.
    const enviar = (buffer: Buffer, type?: string) => call(ana, sAna, "POST", "/me/photo", form(buffer, type));
    assert.equal(motivo(await enviar(Buffer.from("%PDF-1.7 conteudo de um documento"))), "415 unsupported_media_type", "PDF com nome de JPG");
    assert.equal(motivo(await enviar(Buffer.from("RIFF\0\0\0\0WEBPVP8 x"), "image/webp")), "415 unsupported_media_type");
    assert.equal(motivo(await enviar(jpeg("a".repeat(1024 * 1024)))), "413 file_too_large");
    assert.equal(motivo(await enviar(jpeg("a", segment(0xe1, Buffer.from("Exif\0\0GPS"))))), "422 photo_metadata_present");
    assert.equal(motivo(await enviar(jpeg("a", Buffer.alloc(0), 600))), "422 photo_dimensions_invalid");
    assert.equal(motivo(await call(ana, sAna, "POST", "/me/photo", { file: "x" })), "400 multipart_required");
    try {
      setEvidenceScannerForTests(new FakeEvidenceScanner({ status: "infected", reason: "teste" }));
      assert.equal(motivo(await enviar(jpeg("a"))), "422 evidence_rejected");
      setEvidenceScannerForTests(new FakeEvidenceScanner({ status: "failed", reason: "teste" }));
      assert.equal(motivo(await enviar(jpeg("a"))), "503 scan_unavailable");
    } finally {
      resetEvidenceScannerForTests();
    }
    assert.equal((await activePhotos(ana)).length, 0);
    assert.deepEqual(storedFiles(), [], "nenhum arquivo ficou guardado");

    // Uma foto de colega e um anexo comum da própria Ana, que a remoção não pode alcançar.
    const doBruno = jpeg("bruno");
    assert.equal((await call(bruno, sBruno, "POST", "/me/photo", form(doBruno))).status, 201);
    const vistoria = await admin.attachment.create({
      data: { tenant_id: ana.tenantId, entity_type: "yard_inspection", entity_id: ana.id, file_url: "x", storage_provider: "local", storage_key: `${ana.tenantId}/vistoria.jpg`, status: "stored", metadata: {}, uploaded_by: ana.id },
    });

    // A pessoa vem da sessão: campos do formulário e do endereço são ignorados.
    const primeira = jpeg("primeira");
    const enviada = await call(ana, sAna, "POST", `/me/photo?userId=${bruno.id}`, form(primeira, "image/jpeg", "praia.jpg", { entity_id: bruno.id, entity_type: "yard_inspection", userId: bruno.id }));
    assert.equal(enviada.status, 201);
    assert.deepEqual(enviada.json, { data: { hasPhoto: true } });
    const segunda = jpeg("segunda");
    assert.equal((await enviar(segunda)).status, 201);

    const lida = await call(ana, sAna, "GET", "/me/photo");
    assert.equal(lida.status, 200);
    assert.equal(lida.headers.get("content-type"), "image/jpeg");
    assert.match(lida.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(lida.bytes.equals(segunda), true, "vale a mais nova");
    const cabecalhos = JSON.stringify([...lida.headers.entries()]);
    for (const segredo of ["praia", ana.tenantId, ana.id, "user_profile_photo"]) assert.equal(cabecalhos.includes(segredo), false, segredo);
    assert.equal((await activePhotos(ana)).length, 1, "a troca tira a anterior");
    assert.equal((await call(bruno, sBruno, "GET", "/me/photo")).bytes.equals(doBruno), true, "a do colega não mudou");
    assert.equal((await call(yara, sYara, "GET", "/me/photo")).status, 404);
    assert.equal((await call(ana, sAna, "GET", "/me/account")).json.data.hasPhoto, true);

    // As rotas gerais de anexo não conhecem este tipo, nem para quem tem todas as permissões.
    const [linha] = await activePhotos(ana);
    const geral = await createDefaultAttachmentService();
    const chefe = { tenantId: ana.tenantId, userId: bruno.id, roles: ["tenant_admin"] as never, permissions: PERMISSION_CATALOG as never };
    const recusado = (codigo: number) => (error: unknown) => (error as { statusCode?: number }).statusCode === codigo;
    await assert.rejects(geral.getAttachmentDownload(chefe, linha.id), recusado(404));
    await assert.rejects(geral.deleteAttachment(chefe, linha.id), recusado(404));
    await assert.rejects(geral.listAttachments(chefe, "user_profile_photo", ana.id), recusado(422));

    // Remover, e repetir, dá o mesmo resultado; a do colega e a vistoria ficam.
    assert.equal((await call(ana, sAna, "DELETE", `/me/photo?userId=${bruno.id}`, { userId: bruno.id })).status, 204);
    assert.equal((await call(ana, sAna, "DELETE", "/me/photo")).status, 204);
    assert.equal((await call(ana, sAna, "GET", "/me/photo")).status, 404);
    assert.equal((await call(ana, sAna, "GET", "/me/account")).json.data.hasPhoto, false);
    assert.equal((await call(bruno, sBruno, "GET", "/me/photo")).status, 200);
    assert.equal((await admin.attachment.findUniqueOrThrow({ where: { id: vistoria.id } })).deleted_at, null, "anexo que não é foto de perfil nunca é apagado aqui");
    assert.equal(storedFiles().length, 1, "sobrou só o arquivo do colega");

    // A trilha diz trocou ou removeu, sem imagem, nome de arquivo nem lugar.
    const trilha = await admin.auditLog.findMany({ where: { tenant_id: ana.tenantId, actor_user_id: ana.id, action: { startsWith: "account.photo" } }, orderBy: { created_at: "asc" } });
    assert.deepEqual(trilha.map((row) => row.action), ["account.photo_changed", "account.photo_changed", "account.photo_removed"]);
    for (const row of trilha) assert.deepEqual(row.metadata, {});
    assert.equal((await call(bruno, sBruno, "DELETE", "/me/photo")).status, 204);
  });

  test("B-CONFIG-USUARIO T-06c: trocas simultâneas deixam uma foto e a antiga nunca volta", async (t) => {
    const { ana } = people;
    const sessao = await openSession(ana);
    for (let rodada = 0; rodada < 5; rodada += 1) {
      const candidatos = [jpeg(`a${rodada}`), jpeg(`b${rodada}`)];
      const [a, b] = await Promise.all(candidatos.map((foto) => call(ana, sessao, "POST", "/me/photo", form(foto))));
      assert.deepEqual([a.status, b.status], [201, 201]);
      assert.equal((await activePhotos(ana)).length, 1, `rodada ${rodada}: fica exatamente uma, nunca nenhuma`);
      const atual = await call(ana, sessao, "GET", "/me/photo");
      assert.equal(atual.status, 200);
      assert.ok(candidatos.some((foto) => atual.bytes.equals(foto)), "a foto da rodada anterior não voltou");
    }

    // O erro chega depois do UPDATE real. A resposta de erro deve deixar a foto atual e seu blob intactos.
    const { PrismaAttachmentRepository } = await import("../src/modules/attachments/attachment-prisma.repository.js");
    const [anterior] = await activePhotos(ana);
    const fotoAnterior = await call(ana, sessao, "GET", "/me/photo");
    const arquivosAnteriores = storedFiles().sort();
    const original = PrismaAttachmentRepository.prototype.deleteAttachment;
    const retirada = t.mock.method(PrismaAttachmentRepository.prototype, "deleteAttachment", async function (
      this: InstanceType<typeof PrismaAttachmentRepository>, tenantId: string, attachmentId: string,
    ) {
      const removed = await original.call(this, tenantId, attachmentId);
      if (removed?.id === anterior.id) throw Object.assign(new Error("conexão interrompida após a retirada"), { code: "ECONNRESET" });
      return removed;
    });
    try {
      assert.equal((await call(ana, sessao, "POST", "/me/photo", form(jpeg("nova")))).status, 500);
      assert.deepEqual((await activePhotos(ana)).map((foto) => foto.id), [anterior.id]);
      assert.deepEqual(storedFiles().sort(), arquivosAnteriores);

      assert.equal((await call(ana, sessao, "DELETE", "/me/photo")).status, 500);
      assert.deepEqual((await activePhotos(ana)).map((foto) => foto.id), [anterior.id]);
      assert.deepEqual((await call(ana, sessao, "GET", "/me/photo")).bytes, fotoAnterior.bytes);
      assert.deepEqual(storedFiles().sort(), arquivosAnteriores);
    } finally {
      retirada.mock.restore();
    }
    assert.equal((await call(ana, sessao, "DELETE", "/me/photo")).status, 204);
    assert.equal((await activePhotos(ana)).length, 0);
    assert.equal((await call(ana, sessao, "GET", "/me/photo")).status, 404);
  });

  test("B-CONFIG-USUARIO T-07: sair dos outros mantém só a sessão atual", async () => {
    const { ana, bruno, yara } = people;
    await admin.authSession.deleteMany({ where: { tenant_id: { in: [...tenantIds] } } });
    const atual = await openSession(ana);
    const celular = await openSession(ana, { userAgent: "Mozilla/5.0 (Linux; Android 14) Firefox/130.0", ageMinutes: 25 });
    const vencida = await openSession(ana, { expired: true, ageMinutes: 90 });
    const doColega = await openSession(bruno);
    const deFora = await openSession(yara);

    const lista = await call(ana, atual, "GET", `/me/sessions?userId=${bruno.id}`);
    assert.equal(lista.status, 200, "na main a rota dá 404");
    assert.equal(lista.headers.get("cache-control"), "no-store");
    assert.deepEqual(lista.json.data.devices.map((d: any) => [d.id, d.deviceLabel, d.current]), [[atual, "Chrome · Windows", true], [celular, "Firefox · Android", false]]);
    assert.deepEqual(Object.keys(lista.json.data.devices[0]).sort(), ["current", "deviceLabel", "id", "lastActivityAt", "signedInAt"]);
    assert.deepEqual(lista.json.data.recentAccesses.map((a: any) => [a.deviceLabel, a.current]), [["Chrome · Windows", true], ["Firefox · Android", false], ["Chrome · Windows", false]]);
    assert.deepEqual(Object.keys(lista.json.data.recentAccesses[0]).sort(), ["current", "deviceLabel", "signedInAt"]);
    for (const segredo of [IP, "203.0", "Mozilla", "hash-", ana.tenantId, bruno.id, doColega, deFora, vencida]) assert.equal(lista.text.includes(segredo), false, segredo);

    // No máximo 10 acessos.
    const extras = await Promise.all(Array.from({ length: 12 }, (_, i) => openSession(ana, { expired: true, ageMinutes: 200 + i })));
    assert.equal((await call(ana, atual, "GET", "/me/sessions")).json.data.recentAccesses.length, 10);
    await admin.authSession.deleteMany({ where: { id: { in: extras } } });

    // Token sem o identificador da sessão: não dá para saber qual manter.
    const semAtual = await call(ana, undefined, "POST", "/me/sessions/revoke-others");
    assert.equal(semAtual.status, 409);
    assert.equal(semAtual.json.error.reason, "current_session_unknown");
    assert.equal(await isLive(celular), true);

    assert.equal((await call(ana, celular, "GET", "/me/account")).status, 200);
    const saiu = await call(ana, atual, "POST", "/me/sessions/revoke-others", { userId: bruno.id });
    assert.deepEqual([saiu.status, saiu.json], [200, { data: { revoked: true } }]);
    assert.deepEqual([await isLive(atual), await isLive(celular), await isLive(doColega), await isLive(deFora)], [true, false, true, true]);
    assert.equal((await call(ana, celular, "GET", "/me/account")).status, 401, "o aparelho derrubado perde o acesso no próximo clique");
    assert.equal((await call(ana, atual, "GET", "/me/account")).status, 200);
    assert.equal((await call(bruno, doColega, "GET", "/me/account")).status, 200);

    const trilha = await admin.auditLog.findMany({ where: { tenant_id: ana.tenantId, action: "account.other_sessions_revoked" } });
    assert.deepEqual(trilha.map((row) => [row.actor_user_id, row.metadata]), [[ana.id, { revokedSessions: 2 }]]);
  });

  test("B-CONFIG-USUARIO T-16: sair deste não alcança sessão de colega", async () => {
    const { ana, bruno, yara } = people;
    const atual = await openSession(ana);
    const outra = await openSession(ana);
    const doColega = await openSession(bruno);
    const deFora = await openSession(yara);
    const inexistente = await call(ana, atual, "POST", `/me/sessions/${randomUUID()}/revoke`);
    assert.equal(inexistente.status, 404);
    assert.equal(inexistente.json.error.reason, "session_not_found", "na main a rota não existe");

    // Colega da mesma organização, pessoa de outra organização e texto qualquer: resposta idêntica à do inexistente.
    for (const alheia of [doColega, deFora, "nao-e-um-id", "%27%20or%201%3D1"]) {
      const resposta = await call(ana, atual, "POST", `/me/sessions/${alheia}/revoke`, { userId: bruno.id, tenantId: yara.tenantId });
      assert.deepEqual([resposta.status, resposta.text], [inexistente.status, inexistente.text], alheia);
    }
    assert.deepEqual([await isLive(doColega), await isLive(deFora)], [true, true]);

    assert.equal((await call(ana, atual, "POST", `/me/sessions/${outra}/revoke`)).status, 200);
    assert.deepEqual([await isLive(outra), await isLive(atual)], [false, true]);
    assert.equal((await call(ana, outra, "GET", "/me/account")).status, 401);
    const repetida = await call(ana, atual, "POST", `/me/sessions/${outra}/revoke`);
    assert.deepEqual([repetida.status, repetida.text], [inexistente.status, inexistente.text], "já encerrada: o mesmo 404");
    const trilha = await admin.auditLog.findMany({ where: { tenant_id: { in: [...tenantIds] }, action: "account.session_revoked" } });
    assert.deepEqual(trilha.map((row) => [row.actor_user_id, row.entity_id, row.metadata]), [[ana.id, outra, {}]], "tentativa alheia não encerra nada");
  });

  test("B-CONFIG-USUARIO T-15: ativar o segundo fator exige a senha", async () => {
    const { ana, bruno } = people;
    const sessao = await openSession(ana);
    const cadastros = () => admin.mfaEnrollment.count({ where: { tenant_id: ana.tenantId } });
    const tentativas = async () => (await admin.localAuthCredential.findFirstOrThrow({ where: { user_id: ana.id } })).failed_attempts;
    const ativar = async (body: unknown) => {
      const r = await call(ana, sessao, "POST", "/auth/mfa/enroll", body);
      return `${r.status} ${r.json.error?.reason ?? "ok"}`;
    };

    assert.equal(await ativar({}), "400 current_password_required", "na main ativa sem senha (201)");
    assert.equal(await tentativas(), 0);
    assert.equal(await ativar({ currentPassword: "errada" }), "401 invalid_credentials");
    assert.equal(await tentativas(), 1, "a errada conta para o bloqueio");
    assert.equal(await cadastros(), 0, "nada é gravado");

    // Certa: começa. A situação mostrada continua "não ativo" até confirmar o código.
    assert.equal(await ativar({ currentPassword: PASSWORD }), "201 ok");
    assert.equal(await cadastros(), 1);
    const pendente = await call(ana, sessao, "GET", "/me/security");
    assert.deepEqual(pendente.json.data, { secondFactorActive: false, secondFactorRequired: false, recoveryCodesRemaining: 0 });

    // Confirmado: ativo, com os códigos que restam; o colega não vê nada disso.
    const cadastro = await admin.mfaEnrollment.findFirstOrThrow({ where: { user_id: ana.id } });
    await admin.mfaEnrollment.update({ where: { id: cadastro.id }, data: { status: "active", verified_at: new Date() } });
    await admin.mfaRecoveryCode.createMany({
      data: [null, null, new Date()].map((used_at) => ({ tenant_id: ana.tenantId, user_id: ana.id, enrollment_id: cadastro.id, code_hash: randomUUID().replaceAll("-", "").repeat(2), used_at })),
    });
    assert.deepEqual((await call(ana, sessao, "GET", "/me/security")).json.data, { secondFactorActive: true, secondFactorRequired: false, recoveryCodesRemaining: 2 });
    assert.deepEqual((await call(bruno, await openSession(bruno), "GET", "/me/security")).json.data, { secondFactorActive: false, secondFactorRequired: false, recoveryCodesRemaining: 0 });

    // Permissão dada direto à pessoa obriga, como na entrada (esta chave nasce por migração).
    const permissao = await admin.permission.findUniqueOrThrow({ where: { key: "charging:reverse_settlement" } });
    const horas = (n: number) => new Date(Date.now() + n * 3_600_000);
    const concessao = await admin.userPermissionGrant.create({
      data: { tenant_id: ana.tenantId, user_id: ana.id, permission_id: permissao.id, effect: "allow", reason: "teste", starts_at: horas(-2), expires_at: horas(1), created_by: bruno.id, updated_by: bruno.id },
    });
    try {
      assert.equal((await call(ana, sessao, "GET", "/me/security")).json.data.secondFactorRequired, true);
      await admin.userPermissionGrant.update({ where: { id: concessao.id }, data: { expires_at: horas(-1) } });
      assert.equal((await call(ana, sessao, "GET", "/me/security")).json.data.secondFactorRequired, false, "permissão vencida não obriga");
    } finally {
      await admin.userPermissionGrant.delete({ where: { id: concessao.id } });
    }

    // Cinco erradas bloqueiam; bloqueada, nem a certa passa, e a troca de senha responde igual.
    for (let i = await tentativas(); i < 5; i += 1) assert.equal(await ativar({ currentPassword: "errada" }), "401 invalid_credentials");
    assert.equal(await ativar({ currentPassword: PASSWORD }), "423 account_locked");
  });
}
