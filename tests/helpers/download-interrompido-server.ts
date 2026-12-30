// B-GRV-DOWNLOAD-DERRUBA-API — servidor HTTP REAL, num processo PRÓPRIO, para a prova de que interromper um download não
// afeta as outras requisições. Só um processo filho prova isso: no processo do teste, o `node:test` captura a exceção que
// em produção encerraria o servidor. O egresso, os provedores de armazenamento, a rota do lote e o app do portal são os do
// produto; só a fonte dos bytes e a "porta" que segura cada espera são do teste.
// Imprime `PORT <n>` ao subir. `GET /estado` conta as fontes abertas, as já fechadas e as respostas interrompidas.
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import { crc32 } from "node:zlib";

import { S3Client } from "@aws-sdk/client-s3";
import express, { type Request, type Response } from "express";

process.env.PORTAL_AUCTIONEER_LINK_SECRET = "test-secret-with-more-than-thirty-two-bytes";

const { sendVerifiedFile, sendVerifiedLogoFile } = await import("../../src/modules/evidence/serve-verified-file.js");
const { LocalChecklistStorageProvider } = await import("../../src/modules/checklists/storage/local-checklist-storage.provider.js");
const { S3ChecklistStorageProvider } = await import("../../src/modules/checklists/storage/s3-checklist-storage.provider.js");
const { LocalAuctionLotArtifactStore, S3AuctionLotArtifactStore } = await import("../../src/modules/auction/auction-lot-artifact-store.js");
const { createAuctioneerLinkRouter } = await import("../../src/modules/auction/auction-lot-public.routes.js");
const { issueLotLink } = await import("../../src/modules/auction/auction-lot-link.js");
const { createPortalApp } = await import("../../src/portal-app.js");

const PDF_HEAD = Buffer.from("%PDF-1.7\n");
const BIG = Buffer.concat([PDF_HEAD, randomBytes(8 * 1024 * 1024)]);
// A pasta é criada e apagada pelo teste (processo pai): este processo morre sem aviso e não limparia nada.
const root = process.argv[2] as string;

const opened: Readable[] = [];
const waiting: Array<() => void> = [];
function track<T>(body: T): T {
  if (body instanceof Readable) opened.push(body);
  return body;
}
/** Uma espera que só termina quando o teste chama `/libera`: põe o corte no ponto exato, sem relógio. */
function gate(): Promise<void> {
  return new Promise((resolve) => waiting.push(resolve));
}

/** Fonte que não entrega nada até o `/libera`, e então entrega o corpo inteiro (ou falha). */
function heldSource(body: Buffer, failure?: { readonly after: number }): Readable {
  let started = false;
  const source: Readable = new Readable({
    read() {
      if (started) return;
      started = true;
      void gate().then(() => {
        source.push(failure ? body.subarray(0, failure.after) : body);
        if (failure) source.destroy(new Error("falha de leitura do armazenamento em /segredo/caminho.pdf"));
        else source.push(null);
      });
    },
  });
  return track(source);
}

/** Entrega `after` bytes e só falha no `/libera`: o cliente já recebeu os cabeçalhos quando a fonte cai. */
function sourceFailingMidway(body: Buffer, after: number): Readable {
  let step = 0;
  const source: Readable = new Readable({
    read() {
      step += 1;
      if (step === 1) this.push(body.subarray(0, after));
      if (step === 2) void gate().then(() => source.destroy(new Error("falha de leitura do armazenamento em /segredo/caminho.pdf")));
    },
  });
  return track(source);
}

const app = express();
let interrompidas = 0;
app.use((_request, response, next) => {
  response.once("close", () => { if (!response.writableFinished) interrompidas += 1; });
  next();
});
app.get("/estado", (_request, response) =>
  void response.json({ abertas: opened.length, fechadas: opened.filter((source) => source.closed).length, esperando: waiting.length, interrompidas, soquetesS3: s3Sockets.size, abortosS3: s3Aborted, pedidosComChecksum }));
app.get("/libera", (_request, response) => {
  for (const release of waiting.splice(0)) release();
  // A resposta só sai depois de as fontes terem corrido (duas voltas do laço de eventos): se algo cair, cai antes dela.
  setImmediate(() => setImmediate(() => response.json({ ok: true })));
});

// ── provedor local real (createReadStream) ──────────────────────────────────────────────────────────────────────────
const local = new LocalChecklistStorageProvider(root);
await mkdir(path.join(root, "org", "run"), { recursive: true });
await writeFile(path.join(root, "org", "run", "grande.pdf"), BIG);
await writeFile(path.join(root, "org", "run", "curto.pdf"), BIG.subarray(0, 5));
async function sendLocal(response: Response, name: string, sizeBytes?: (real: number) => number | undefined): Promise<void> {
  const object = await local.getObject({ storageKey: `org/run/${name}` });
  const size = sizeBytes ? sizeBytes(object.sizeBytes ?? 0) : object.sizeBytes;
  await sendVerifiedFile(response, { body: track(object.body), fileName: "laudo é.pdf", sizeBytes: size });
}
app.get("/arquivo", (_request, response) => void sendLocal(response, "grande.pdf"));
app.get("/arquivo-curto", (_request, response) => void sendLocal(response, "curto.pdf"));
app.get("/arquivo-sem-tamanho", (_request, response) => void sendLocal(response, "grande.pdf", () => undefined));
app.get("/tamanho-declarado-maior", (_request, response) => void sendLocal(response, "grande.pdf", (real) => real + 1000));
app.get("/tamanho-declarado-menor", (_request, response) => void sendLocal(response, "grande.pdf", (real) => real - 1000));
app.get("/conteudo", (_request, response) => void response.type("application/octet-stream").send(BIG));

// ── fontes controladas ──────────────────────────────────────────────────────────────────────────────────────────────
const small = BIG.subarray(0, 300_000);
app.get("/fonte-lenta", (_request, response) =>
  void sendVerifiedFile(response, { body: heldSource(small), fileName: "a.pdf", sizeBytes: small.length }));
app.get("/fonte-falha-antes", (_request, response) =>
  void sendVerifiedFile(response, { body: heldSource(small, { after: 4 }), fileName: "a.pdf", sizeBytes: small.length }));
app.get("/fonte-falha-no-meio", (_request, response) =>
  void sendVerifiedFile(response, { body: sourceFailingMidway(small, 100_000), fileName: "a.pdf", sizeBytes: small.length }));
app.get("/logo-lento", (_request, response) =>
  void sendVerifiedLogoFile(response, { body: heldSource(small), fileName: "logo.png", sizeBytes: small.length }, 1024 * 1024));

// ── S3 de mentira NESTA máquina, com o cliente real do SDK: é o SDK que embrulha o corpo para conferir o checksum ─────
const s3Sockets = new Set<object>();
let s3Aborted = 0;
let pedidosComChecksum = 0;
const checksum = Buffer.alloc(4);
checksum.writeUInt32BE(crc32(BIG));
const fakeS3 = createServer((request, response) => {
  if (request.headers["x-amz-checksum-mode"] === "ENABLED") pedidosComChecksum += 1;
  response.once("close", () => { if (!response.writableFinished) s3Aborted += 1; });
  response.writeHead(200, {
    "Content-Length": BIG.length,
    "Content-Type": "application/pdf",
    "x-amz-checksum-type": "FULL_OBJECT",
    "x-amz-checksum-crc32": request.url?.includes("corrompido") ? "AAAAAA==" : checksum.toString("base64"),
  });
  response.end(BIG);
});
fakeS3.on("connection", (socket) => {
  s3Sockets.add(socket);
  socket.once("close", () => s3Sockets.delete(socket));
});
await new Promise<void>((resolve) => fakeS3.listen(0, "127.0.0.1", resolve));
const s3Config = { region: "us-east-1", endpoint: `http://127.0.0.1:${(fakeS3.address() as AddressInfo).port}`, forcePathStyle: true };
const s3Keys = { accessKeyId: "teste", secretAccessKey: "teste" };
const s3Real = new S3ChecklistStorageProvider({ ...s3Config, ...s3Keys, bucket: "b", prefix: "" });
app.get("/s3/:nome", async (request: Request, response: Response) => {
  const object = await s3Real.getObject({ storageKey: `org/run/${request.params.nome}` });
  await sendVerifiedFile(response, { body: track(object.body), fileName: "a.pdf", sizeBytes: object.sizeBytes });
});
const s3LotStore = new S3AuctionLotArtifactStore(new S3Client({ ...s3Config, credentials: s3Keys }), "b", "lotes");

// ── a janela entre abrir o arquivo e responder (vistoria e custódia gravam o acesso nesse intervalo) ────────────────
const s3 = new S3ChecklistStorageProvider(
  { bucket: "b", region: "r", forcePathStyle: true, prefix: "" } as never,
  { send: async () => ({ Body: Readable.from([small]), ContentLength: small.length }) } as never,
);
app.get("/janela/:provedor", async (request: Request, response: Response) => {
  const provider = request.params.provedor === "s3" ? s3 : local;
  const object = await provider.getObject({ storageKey: "org/run/grande.pdf" });
  const body = track(object.body) as Readable;
  body.destroy(new Error("conexão com o armazenamento caiu em /segredo/caminho.pdf"));
  await gate(); // o que a rota real faz aqui é gravar a auditoria no banco
  await sendVerifiedFile(response, { body, fileName: "a.pdf", sizeBytes: object.sizeBytes });
});

// ── rota PÚBLICA do lote, no app real do portal ─────────────────────────────────────────────────────────────────────
const tenantId = "11111111-1111-4111-8111-111111111111";
const tokenId = "22222222-2222-4222-8222-222222222222";
const dispatchId = "33333333-3333-4333-8333-333333333333";
const link = await issueLotLink({ tenantId, tokenId, kind: "DOWNLOAD", now: new Date() });
await mkdir(path.join(root, dispatchId), { recursive: true });
await writeFile(path.join(root, dispatchId, "v1.zip"), BIG);
const localLotStore = new LocalAuctionLotArtifactStore(root);
let lotMode = "arquivo";
app.get("/lote/modo/:modo", (request, response) => {
  lotMode = request.params.modo as string;
  response.json({ caminho: `/portal/v1/auctioneer/links/${link.envelope}/download` });
});
// Aqui se medem conexões, não o limite por origem da rota pública (30 pedidos): o relógio do limite anda uma hora por pedido.
let relogioDoLimite = Date.now();
const lotRouter = createAuctioneerLinkRouter(
  {
    findToken: async () => ({
      token_id: tokenId, token_hash: link.nonceHash, kind: "DOWNLOAD", expires_at: link.expiresAt, revoked_at: null, used_at: null,
      dispatch_id: dispatchId, artifact_ref: `${dispatchId}/${lotMode === "ausente" ? "v9" : "v1"}.zip`,
      event_id: "44444444-4444-4444-8444-444444444444", version: 1,
    }),
    countDownload: async () => {
      if (lotMode === "ausente") await gate();
      if (lotMode === "contagem-falha") throw new Error("banco indisponível");
      return true;
    },
    confirm: async () => false,
  },
  {
    retention: "permanent",
    put: async () => ({ ref: "" }),
    head: async () => ({ bytes: 0 }),
    open: async (input) => {
      if (lotMode === "falha-no-meio") return sourceFailingMidway(small, 100_000);
      if (lotMode === "lenta") return heldSource(small);
      if (lotMode === "s3") return track(await s3LotStore.open(input));
      return track(await localLotStore.open(input));
    },
    assertPermanentRetention: async () => undefined,
  },
  () => (relogioDoLimite += 3_600_000),
);
app.use(createPortalApp({ auctioneerRouter: lotRouter }));

const server = app.listen(0, "127.0.0.1", () => {
  process.stdout.write(`PORT ${(server.address() as AddressInfo).port}\n`);
});
