import assert from "node:assert/strict";
import test from "node:test";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "https://api.example.invalid/api/v1";

const {
  invalidateInspectionPhoto,
  listInspectionPhotoHistory,
  uploadInspectionPhoto,
} = await import("../src/modules/patios/processes/processes.service");

const context = {
  token: "synthetic-token",
  tenantId: "00000000-0000-4000-8000-000000000001",
  branchId: "00000000-0000-4000-8000-000000000002",
};

test("B-LEG-M02-06: upload envia etapa, posição e arquivo pelo gate multipart autenticado", async () => {
  const originalFetch = globalThis.fetch;
  let request: { url: string; init?: RequestInit } | undefined;
  globalThis.fetch = async (input, init) => {
    request = { url: String(input), init };
    return Response.json({
      data: {
        id: "photo-1",
        stage: "ENTRY",
        position: "FRONT",
        downloadPath: "/api/v1/impound-processes/process-1/inspection/photos/photo-1/download",
        status: "stored",
        createdAt: "2026-12-01T20:00:00.000Z",
      },
    }, { status: 201 });
  };

  try {
    const file = new File([new Uint8Array([255, 216, 255])], "front.jpg", { type: "image/jpeg" });
    const photo = await uploadInspectionPhoto(context, "process-1", "ENTRY", "FRONT", file);

    assert.equal(request?.url, "https://api.example.invalid/api/v1/impound-processes/process-1/inspection/photos");
    assert.equal(request?.init?.method, "POST");
    assert.equal(new Headers(request?.init?.headers).get("Authorization"), "Bearer synthetic-token");
    assert.equal(new Headers(request?.init?.headers).has("Content-Type"), false, "o runtime define o boundary multipart");
    assert.ok(request?.init?.body instanceof FormData);
    assert.equal(request.init.body.get("stage"), "ENTRY");
    assert.equal(request.init.body.get("position"), "FRONT");
    assert.equal(request.init.body.get("file"), file);
    assert.equal(photo?.stage, "ENTRY");
    assert.equal(photo?.position, "FRONT");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("B-LEG-M02-06: invalidação envia motivo e preserva a prova no histórico", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    if (String(input).endsWith("/invalidate")) {
      return Response.json({ data: historyPhoto() });
    }
    return Response.json([historyPhoto()]);
  };

  try {
    const invalidated = await invalidateInspectionPhoto(context, "process-1", "photo-1", "Imagem sem nitidez");
    const history = await listInspectionPhotoHistory(context, "process-1");

    assert.equal(calls[0].url, "https://api.example.invalid/api/v1/impound-processes/process-1/inspection/photos/photo-1/invalidate");
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { reason: "Imagem sem nitidez" });
    assert.equal(invalidated?.status, "invalidated");
    assert.equal(invalidated?.invalidatedReason, "Imagem sem nitidez");
    assert.equal(history.length, 1);
    assert.equal(history[0].invalidatedBy, "00000000-0000-4000-8000-000000000003");
    assert.equal(history[0].invalidatedAt, "2026-12-01T20:05:00.000Z");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function historyPhoto() {
  return {
    id: "photo-1",
    stage: "ENTRY",
    position: "FRONT",
    downloadPath: "/api/v1/impound-processes/process-1/inspection/photos/photo-1/download",
    status: "invalidated",
    createdAt: "2026-12-01T20:00:00.000Z",
    invalidatedReason: "Imagem sem nitidez",
    invalidatedBy: "00000000-0000-4000-8000-000000000003",
    invalidatedAt: "2026-12-01T20:05:00.000Z",
  };
}
