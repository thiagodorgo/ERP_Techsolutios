import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

// -----------------------------------------------------------------------------------------------
// B-CONFIGURACOES-USUARIO (F2) — segurança da própria pessoa, SEM banco (dentro do `npm test`): o roteador real, o portão
// de sessão real e token assinado de verdade. A prova com Postgres está em b-config-usuario-seguranca-db.test.ts.
//
//   T-08  situação do segundo fator: cadastro começado não é ativo; "obrigatório" segue a regra da entrada · CA-08 · M-08
//   T-06a o que a foto pode trazer: só a imagem e, no JPG, um perfil de cor pequeno                         · CA-06 · M-06
//   T-15a sem a senha atual (ou com ela errada, ou com a conta bloqueada) a ativação nem começa              · CA-15 · M-15
// -----------------------------------------------------------------------------------------------

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET = "dev-only-change-me";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

async function ouvir(app: { listen(port: number, host: string): Server }): Promise<{ server: Server; base: string }> {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1` };
}

// Arquivos JPG e PNG montados bloco a bloco: a estrutura é a do formato; os dados da imagem são de mentira (o servidor não
// decodifica a imagem).
function segment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

function colorProfile(size: number, pieces = 1): Buffer {
  const profile = Buffer.alloc(size);
  profile.writeUInt32BE(size, 0);
  profile.write("acsp", 36, "latin1");
  return segment(0xe2, Buffer.concat([Buffer.from("ICC_PROFILE\0", "latin1"), Buffer.from([1, pieces]), profile]));
}

type JpegOptions = { width?: number; height?: number; before?: Buffer[]; betweenScans?: Buffer[]; thumbnail?: boolean; pixels?: Buffer };

function jpeg({ width = 512, height = 512, before = [], betweenScans, thumbnail = false, pixels = Buffer.from([1, 2, 3]) }: JpegOptions = {}): Buffer {
  const header = Buffer.concat([Buffer.from("JFIF\0", "latin1"), Buffer.from([1, 1, 0, 0, 1, 0, 1, thumbnail ? 1 : 0, thumbnail ? 1 : 0]), Buffer.alloc(thumbnail ? 3 : 0)]);
  const frame = Buffer.alloc(15);
  frame[0] = 8;
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  frame[5] = 3;
  // Nos dados comprimidos: `FF 00` (byte FF de verdade) e `FF D0` (reinício) não encerram a varredura.
  const scan = Buffer.concat([segment(0xda, Buffer.alloc(10)), pixels, Buffer.from([0xff, 0x00, 0x33, 0xff, 0xd0, 0x44])]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), segment(0xe0, header), ...before, segment(0xdb, Buffer.alloc(65)), segment(0xc0, frame),
    segment(0xc4, Buffer.alloc(28)), scan, ...(betweenScans ? [...betweenScans, scan] : []), Buffer.from([0xff, 0xd9]),
  ]);
}

function pngChunk(name: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(name, "latin1"), data, Buffer.alloc(4)]);
}

function png({ width = 512, height = 512, before = [] }: { width?: number; height?: number; before?: Buffer[] } = {}): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", header), ...before,
    pngChunk("IDAT", Buffer.from([1, 2, 3])), pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("B-CONFIG-USUARIO T-06c: a troca aposenta a foto atual mesmo se a data dela for posterior", async (t) => {
  const [{ AttachmentService }, { InMemoryAttachmentRepository }, { createDefaultAttachmentEntityResolver },
    { LocalChecklistStorageProvider }, { USER_PROFILE_PHOTO_ENTITY_TYPE }] = await Promise.all([
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/attachments/attachment.repository.js"),
    import("../src/modules/attachments/attachment-entity-resolver.js"),
    import("../src/modules/checklists/storage/local-checklist-storage.provider.js"),
    import("../src/modules/attachments/attachment.types.js"),
  ]);
  t.mock.method(LocalChecklistStorageProvider.prototype, "save", async () => ({
    fileUrl: "local://checklist-attachments/nova.jpg",
    fileName: "nova.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 1,
    checksumSha256: "nova",
    storageProvider: "local",
    storageKey: "nova.jpg",
  }));
  const removeFile = t.mock.method(LocalChecklistStorageProvider.prototype, "deleteObject", async () => {});

  const repository = new InMemoryAttachmentRepository();
  const service = new AttachmentService(repository, createDefaultAttachmentEntityResolver());
  const scope = { tenantId: randomUUID(), userId: randomUUID() };

  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T10:00:01Z") });
  const previous = await repository.createAttachment({
    tenantId: scope.tenantId,
    entityId: scope.userId,
    entityType: USER_PROFILE_PHOTO_ENTITY_TYPE,
    fileUrl: "local://checklist-attachments/anterior.jpg",
    storageKey: "anterior.jpg",
    storageProvider: "local",
  });
  assert.ok(previous);
  t.mock.timers.setTime(Date.parse("2026-12-28T10:00:00Z"));

  await service.saveOwnProfilePhoto(scope, { buffer: jpeg(), mimeType: "image/jpeg" });

  const active = await repository.listAttachments(scope.tenantId, USER_PROFILE_PHOTO_ENTITY_TYPE, scope.userId);
  assert.deepEqual(active.map((photo) => photo.storageKey), ["nova.jpg"]);
  assert.equal(await repository.findById(scope.tenantId, previous.id), undefined);
  assert.deepEqual(removeFile.mock.calls.map((call) => call.arguments), [[{ storageKey: "anterior.jpg" }]]);
});

test("B-CONFIG-USUARIO T-06d: tenta limpar de novo sem reativar a foto ou repetir a remoção", async (t) => {
  const [{ AttachmentService }, { InMemoryAttachmentRepository }, { createDefaultAttachmentEntityResolver },
    { LocalChecklistStorageProvider }, { USER_PROFILE_PHOTO_ENTITY_TYPE }] = await Promise.all([
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/attachments/attachment.repository.js"),
    import("../src/modules/attachments/attachment-entity-resolver.js"),
    import("../src/modules/checklists/storage/local-checklist-storage.provider.js"),
    import("../src/modules/attachments/attachment.types.js"),
  ]);
  const repository = new InMemoryAttachmentRepository();
  const service = new AttachmentService(repository, createDefaultAttachmentEntityResolver());
  const scope = { tenantId: randomUUID(), userId: randomUUID() };
  const removeFile = t.mock.method(LocalChecklistStorageProvider.prototype, "deleteObject", async ({ storageKey }) => {
    if (storageKey === "indisponivel.jpg" || removeFile.mock.callCount() === 0) {
      throw new Error("storage unavailable");
    }
  });

  for (const storageKey of ["transitorio.jpg", "indisponivel.jpg"]) {
    const photo = await repository.createAttachment({
      tenantId: scope.tenantId,
      entityId: scope.userId,
      entityType: USER_PROFILE_PHOTO_ENTITY_TYPE,
      fileUrl: `local://checklist-attachments/${storageKey}`,
      storageKey,
      storageProvider: "local",
    });
    assert.ok(photo);
    assert.equal(await service.removeOwnProfilePhotos(scope), 1);
    assert.equal(await service.removeOwnProfilePhotos(scope), 0);
    await assert.rejects(service.getOwnProfilePhotoDownload(scope), { statusCode: 404 });
  }
  assert.deepEqual(removeFile.mock.calls.map(({ arguments: [request] }) => request.storageKey), [
    "transitorio.jpg", "transitorio.jpg", "indisponivel.jpg", "indisponivel.jpg",
  ]);
});

test("B-CONFIG-USUARIO G-01: POST, troca e DELETE travam e listam uma vez, sem savepoint", async (t) => {
  const [
    { default: express }, { attachAuthenticatedActor, signAccessToken }, { createAccountRouter }, { AccountPhotoService },
    { AttachmentService }, { createDefaultAttachmentEntityResolver }, { PrismaAttachmentRepository, RlsPrismaAttachmentRepository },
    { LocalChecklistStorageProvider }, { USER_PROFILE_PHOTO_ENTITY_TYPE },
  ] = await Promise.all([
    import("express"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/account/account.routes.js"),
    import("../src/modules/account/account-photo.js"),
    import("../src/modules/attachments/attachment.service.js"),
    import("../src/modules/attachments/attachment-entity-resolver.js"),
    import("../src/modules/attachments/attachment-prisma.repository.js"),
    import("../src/modules/checklists/storage/local-checklist-storage.provider.js"),
    import("../src/modules/attachments/attachment.types.js"),
  ]);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const events: unknown[] = [];
  const photo = jpeg();
  const stored = {
    fileUrl: "local://checklist-attachments/foto.jpg",
    fileName: "foto.jpg",
    mimeType: "image/jpeg",
    sizeBytes: photo.length,
    checksumSha256: "foto",
    storageProvider: "local",
    storageKey: "foto.jpg",
  };
  t.mock.method(LocalChecklistStorageProvider.prototype, "save", async () => stored);
  t.mock.method(LocalChecklistStorageProvider.prototype, "deleteObject", async () => {});

  const tx = {
    async $transaction() {
      events.push(["savepoint"]);
      throw new Error("A alteração da foto tentou abrir uma transação aninhada.");
    },
    async $executeRaw(query: TemplateStringsArray, key: string) {
      const operation = query.join("").includes("pg_advisory_xact_lock") ? "lock" : "context";
      events.push([operation, key]);
      return 1;
    },
  };
  const client = {
    async $transaction<T>(work: (executor: typeof tx) => Promise<T>, options: unknown) {
      events.push(["begin", options]);
      const result = await work(tx);
      events.push(["commit"]);
      return result;
    },
  };

  const photos = new Map<string, import("../src/modules/attachments/attachment.types.js").Attachment>();
  t.mock.method(PrismaAttachmentRepository.prototype, "listAttachments", async (...args: unknown[]) => {
    events.push(["list", ...args]);
    return [...photos.values()];
  });
  t.mock.method(PrismaAttachmentRepository.prototype, "createAttachment", async (input: import("../src/modules/attachments/attachment.types.js").CreateAttachmentInput) => {
    events.push(["insert", input]);
    const saved = { ...input, id: randomUUID(), status: "stored", metadata: {}, createdAt: new Date(), uploadedAt: new Date() } as const;
    photos.set(saved.id, saved);
    return saved;
  });
  t.mock.method(PrismaAttachmentRepository.prototype, "deleteAttachment", async (tenant: string, id: string) => {
    events.push(["retire", tenant, id]);
    const previous = photos.get(id);
    photos.delete(id);
    return previous && { ...previous, deletedAt: new Date() };
  });

  const storage = new AttachmentService(new RlsPrismaAttachmentRepository(client as never), createDefaultAttachmentEntityResolver());
  const service = new AccountPhotoService(storage, { async record() {} });
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createAccountRouter(undefined, { resolvePhotoService: async () => service }));
  const { server, base } = await ouvir(app);
  try {
    const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: "p@example.invalid", roles: ["operator"] as never });
    const headers = { authorization: `Bearer ${token}` };
    const firstOperations = [
      ["begin", { isolationLevel: "ReadCommitted" }],
      ["context", tenantId],
      ["lock", `account_profile_photo:${tenantId}:${userId}`],
      ["list", tenantId, USER_PROFILE_PHOTO_ENTITY_TYPE, userId],
    ];
    const insert = ["insert", {
      fileUrl: stored.fileUrl, fileName: stored.fileName, extension: "jpg", contentType: stored.mimeType,
      sizeBytes: stored.sizeBytes, checksumSha256: stored.checksumSha256, storageProvider: stored.storageProvider,
      storageKey: stored.storageKey, tenantId, entityId: userId, entityType: USER_PROFILE_PHOTO_ENTITY_TYPE,
      uploadedBy: userId, createdBy: userId,
    }];
    const post = async () => {
      const body = new FormData();
      body.append("file", new Blob([Uint8Array.from(photo)], { type: stored.mimeType }), stored.fileName);
      const response = await fetch(base + "/me/photo", { method: "POST", headers, body });
      await response.text();
      return response.status;
    };

    const initialStatus = await post();
    assert.deepEqual(events, [...firstOperations, insert, ["commit"]], "POST inicial");
    assert.equal(initialStatus, 201);
    assert.equal(photos.size, 1);
    const [firstId] = photos.keys();

    events.length = 0;
    assert.equal(await post(), 201);
    assert.deepEqual(events, [...firstOperations, insert, ["retire", tenantId, firstId], ["commit"]], "Troca");
    assert.equal(photos.size, 1);
    assert.equal(photos.has(firstId), false);
    const [replacementId] = photos.keys();

    events.length = 0;
    const removed = await fetch(base + "/me/photo", { method: "DELETE", headers });
    assert.equal(removed.status, 204);
    assert.deepEqual(events, [...firstOperations, ["retire", tenantId, replacementId], ["commit"]], "DELETE");
    assert.equal(photos.size, 0);
  } finally {
    server.close();
  }
});

test("B-CONFIG-USUARIO T-08: situação do segundo fator", async () => {
  const [{ default: express }, { attachAuthenticatedActor, signAccessToken }, { createAccountRouter }, { AccountService }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/account/account.routes.js"),
    import("../src/modules/account/account.service.js"),
  ]);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const outraPessoa = randomUUID();
  const pedidos: Array<{ tenantId: string; userId: string }> = [];
  let estado: { enrollment: { status: string } | null; unusedRecoveryCodes: number; grantedPermissions: string[] } = {
    enrollment: null, unusedRecoveryCodes: 0, grantedPermissions: [],
  };
  const service = new AccountService({} as never, { loadSecurity: async (scope) => { pedidos.push(scope); return estado; } });
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createAccountRouter(async () => service));
  const { server, base } = await ouvir(app);
  try {
    const ler = async (roles: string[], extra: { scope?: "password_change" } = {}) => {
      const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: "p@example.invalid", roles: roles as never, ...extra });
      const resposta = await fetch(`${base}/me/security?userId=${outraPessoa}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: resposta.status, json: (await resposta.json()) as Record<string, any>, cache: resposta.headers.get("cache-control") };
    };

    // Operador recebe Caixa no perfil e por isso o segundo fator é obrigatório.
    const nunca = await ler(["operator"]);
    assert.equal(nunca.status, 200, "na main a rota dá 404");
    assert.deepEqual(nunca.json, { data: { secondFactorActive: false, secondFactorRequired: true, recoveryCodesRemaining: 0 } });
    assert.equal(nunca.cache, "no-store");
    assert.deepEqual(pedidos.at(-1), { tenantId, userId }, "a pessoa vem do token, nunca do endereço");

    // Começou e não confirmou, ou foi refeito por quem administra: não está ativo, e códigos velhos não contam.
    for (const status of ["pending", "revoked"]) {
      estado = { enrollment: { status }, unusedRecoveryCodes: 7, grantedPermissions: [] };
      assert.deepEqual((await ler(["operator"])).json.data, { secondFactorActive: false, secondFactorRequired: true, recoveryCodesRemaining: 0 }, status);
    }

    estado = { enrollment: { status: "active" }, unusedRecoveryCodes: 8, grantedPermissions: [] };
    assert.deepEqual((await ler(["operator"])).json.data, { secondFactorActive: true, secondFactorRequired: true, recoveryCodesRemaining: 8 });
    for (const papel of ["tenant_admin", "manager", "finance", "operator"]) {
      assert.equal((await ler([papel])).json.data.secondFactorRequired, true, papel);
    }
    assert.equal((await ler(["field_technician"])).json.data.secondFactorRequired, false);
    // Permissão dada direto à pessoa também obriga, como na entrada.
    estado = { ...estado, grantedPermissions: ["financial_period:close"] };
    assert.equal((await ler(["field_technician"])).json.data.secondFactorRequired, true);

    // Sem sessão, 401; com a senha provisória, nada daqui abre.
    for (const [metodo, rota] of [
      ["GET", "/me/security"], ["GET", "/me/sessions"], ["GET", "/me/photo"], ["POST", "/me/photo"], ["DELETE", "/me/photo"],
      ["POST", "/me/sessions/revoke-others"], ["POST", `/me/sessions/${randomUUID()}/revoke`],
    ]) {
      const semSessao = await fetch(base + rota, { method: metodo, headers: { "x-tenant-id": tenantId, "x-user-id": userId } });
      assert.equal(semSessao.status, 401, `${metodo} ${rota}`);
      const provisoria = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: "p@example.invalid", roles: ["operator"], scope: "password_change" });
      const comProvisoria = await fetch(base + rota, { method: metodo, headers: { authorization: `Bearer ${provisoria}` } });
      assert.equal(comProvisoria.status, 403, `${metodo} ${rota} com senha provisória`);
    }
  } finally {
    server.close();
  }
});

test("B-CONFIG-USUARIO T-06a: a foto só pode trazer a imagem", async () => {
  const { assertProfilePhotoAcceptable, hasEmbeddedMetadata, PROFILE_PHOTO_MAX_BYTES } = await import("../src/modules/account/account-photo.js");
  const recusa = (buffer: Buffer, mimeType: string) => {
    try {
      assertProfilePhotoAcceptable({ buffer, mimeType });
      return "aceita";
    } catch (error) {
      const recusada = error as { statusCode: number; reason: string; message: string };
      assert.doesNotMatch(recusada.message, /metadad|exif|icc|byte|payload|mime|pixel|dados embutidos/iu, "recusa em português simples");
      return `${recusada.statusCode} ${recusada.reason}`;
    }
  };
  const comDados = "422 photo_metadata_present";

  assert.equal(recusa(jpeg(), "image/jpeg"), "aceita");
  assert.equal(recusa(png(), "image/png"), "aceita");
  assert.equal(recusa(jpeg({ before: [colorProfile(456)] }), "image/jpeg"), "aceita", "o recorte do Chrome e do Edge leva um perfil de cor");
  assert.equal(recusa(jpeg({ betweenScans: [segment(0xc4, Buffer.alloc(20))] }), "image/jpeg"), "aceita", "JPG progressivo");

  const jpegsRecusados: Record<string, Buffer> = {
    "câmera e localização (Exif)": jpeg({ before: [segment(0xe1, Buffer.from("Exif\0\0MM"))] }),
    "texto (XMP)": jpeg({ before: [segment(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x/>"))] }),
    "legenda (Photoshop)": jpeg({ before: [segment(0xed, Buffer.from("Photoshop 3.0\0"))] }),
    "comentário": jpeg({ before: [segment(0xfe, Buffer.from("oi"))] }),
    "comentário entre varreduras": jpeg({ betweenScans: [segment(0xfe, Buffer.from("oi"))] }),
    "miniatura no cabeçalho": jpeg({ thumbnail: true }),
    "bytes depois do fim": Buffer.concat([jpeg(), Buffer.from("extra")]),
    "segunda imagem depois do fim": Buffer.concat([jpeg(), jpeg()]),
    "dois perfis de cor": jpeg({ before: [colorProfile(456), colorProfile(456)] }),
    "perfil de cor grande": jpeg({ before: [colorProfile(5000)] }),
    "perfil de cor falso": jpeg({ before: [segment(0xe2, Buffer.concat([Buffer.from("ICC_PROFILE\0\x01\x01", "latin1"), Buffer.alloc(200, 0x41)]))] }),
    "perfil de cor em pedaços": jpeg({ before: [colorProfile(456, 2)] }),
    "várias imagens (MPF)": jpeg({ before: [segment(0xe2, Buffer.from("MPF\0"))] }),
    "cortado no meio": jpeg().subarray(0, 40),
    "sem o fim": jpeg().subarray(0, -2),
  };
  for (const [caso, arquivo] of Object.entries(jpegsRecusados)) assert.equal(recusa(arquivo, "image/jpeg"), comDados, caso);

  for (const bloco of ["eXIf", "tEXt", "zTXt", "iTXt", "tIME", "iCCP", "acTL", "prVt"]) {
    assert.equal(recusa(png({ before: [pngChunk(bloco, Buffer.from("x"))] }), "image/png"), comDados, bloco);
  }
  assert.equal(recusa(png({ before: [pngChunk("gAMA", Buffer.alloc(2000, 0x41))] }), "image/png"), comDados, "texto num bloco de cor");
  assert.equal(recusa(Buffer.concat([png(), Buffer.from("extra")]), "image/png"), comDados, "bytes depois do fim no PNG");
  assert.equal(hasEmbeddedMetadata(Buffer.from("nada")), true, "o que não se reconhece não passa por limpo");

  for (const lado of [511, 513]) {
    assert.equal(recusa(jpeg({ width: lado }), "image/jpeg"), "422 photo_dimensions_invalid");
    assert.equal(recusa(png({ height: lado }), "image/png"), "422 photo_dimensions_invalid");
  }
  assert.equal(recusa(Buffer.from("%PDF-1.7 texto"), "image/jpeg"), "415 unsupported_media_type");
  assert.equal(recusa(Buffer.from("RIFF\0\0\0\0WEBPVP8 "), "image/webp"), "415 unsupported_media_type");
  assert.equal(recusa(png(), "image/jpeg"), "415 unsupported_media_type");
  assert.equal(recusa(Buffer.concat([jpeg(), Buffer.alloc(PROFILE_PHOTO_MAX_BYTES)]), "image/jpeg"), "413 file_too_large");
});

test("B-CONFIG-USUARIO T-15a: sem a senha atual a ativação do segundo fator não começa", async () => {
  const [{ default: express }, { createAuthRouter }, { signAccessToken }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/routes/auth.routes.js"),
    import("../src/modules/auth/index.js"),
  ]);
  let iniciadas = 0;
  let conferidas: string[] = [];
  const recusas: Record<string, object> = {
    errada: { statusCode: 401, code: "UNAUTHORIZED", reason: "invalid_credentials", message: "Invalid credentials." },
    bloqueada: { statusCode: 423, code: "LOCKED", reason: "account_locked", message: "Account is locked." },
  };
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getAccountSecurityService: async () => ({
      startMfaEnrollment: async () => { iniciadas += 1; return { secret: "SEGREDO", otpauthUri: "otpauth://x" }; },
    } as never),
    getIdentityLinkService: async () => ({
      verifyOwnPassword: async (_actor: unknown, password: string) => {
        conferidas.push(password);
        if (recusas[password]) throw recusas[password];
        return { email: "p@example.invalid" };
      },
    } as never),
  }));
  const { server, base } = await ouvir(app);
  try {
    const token = await signAccessToken({ user_id: randomUUID(), tenant_id: randomUUID(), email: "p@example.invalid", roles: ["operator"] });
    const ativar = async (body: unknown) => {
      const resposta = await fetch(`${base}/auth/mfa/enroll`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const json = (await resposta.json()) as Record<string, any>;
      return `${resposta.status} ${json.error?.reason ?? "ok"}`;
    };
    for (const semSenha of [{}, { currentPassword: "" }, { currentPassword: 123 }, { password: "certa" }]) {
      assert.equal(await ativar(semSenha), "400 current_password_required", "na main ativa sem senha (201)");
    }
    assert.deepEqual(conferidas, []);
    assert.equal(await ativar({ currentPassword: "errada" }), "401 invalid_credentials");
    assert.equal(await ativar({ currentPassword: "bloqueada" }), "423 account_locked");
    assert.equal(iniciadas, 0, "nada começou");
    assert.equal(await ativar({ currentPassword: "certa" }), "201 ok");
    assert.equal(iniciadas, 1);
    conferidas = [];
  } finally {
    server.close();
  }
});
