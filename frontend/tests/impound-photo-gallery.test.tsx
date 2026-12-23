import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "https://api.example.invalid/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { InspectionSection } = await import("../src/modules/patios/processes/components/InspectionSection");
const { adaptInspectionResponse } = await import("../src/modules/patios/processes/processes.adapter");
const { authSessionStorageKey } = await import("../src/modules/auth/auth.storage");

function view(id = "photo-1") {
  return adaptInspectionResponse({
    inspection: { id: "inspection-1", processId: "process-1" },
    photos: [{ id, stage: "ENTRY", position: "FRONT", status: "stored",
      downloadPath: `/api/v1/impound-processes/process-1/inspection/photos/${id}/download` }],
    requiredSets: ["FRONT"], complete: false,
  });
}

test("R669-S3: galeria carrega bytes autenticados, usa blob no link/imagem e libera URL ao desmontar", async () => {
  window.localStorage.setItem(authSessionStorageKey, JSON.stringify({ accessToken: "synthetic-token" }));
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const revoked: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), authorization: new Headers(init?.headers).get("Authorization") });
    return new Response(new Uint8Array([255, 216, 255]), { headers: { "content-type": "image/jpeg" } });
  };
  URL.createObjectURL = (blob) => { assert.ok(blob instanceof Blob); assert.equal(blob.size, 3); return "blob:inspection-photo"; };
  URL.revokeObjectURL = (url) => { revoked.push(url); };
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => { root.render(React.createElement(InspectionSection, { view: view() })); });
    assert.deepEqual(calls, [{
      url: "https://api.example.invalid/api/v1/impound-processes/process-1/inspection/photos/photo-1/download",
      authorization: "Bearer synthetic-token",
    }]);
    assert.equal(propsOf(elements(container, (el) => el.localName === "img")[0]).src, "blob:inspection-photo");
    assert.equal(propsOf(elements(container, (el) => el.localName === "a")[0]).href, "blob:inspection-photo");
  } finally {
    await React.act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    window.localStorage.clear();
  }
  assert.deepEqual(revoked, ["blob:inspection-photo"]);
});

test("R669-S3: acesso recusado não vira imagem quebrada; tentar novamente recupera a foto", async () => {
  const originalFetch = globalThis.fetch;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  let calls = 0;
  globalThis.fetch = async () => ++calls === 1
    ? new Response(JSON.stringify({ error: { message: "internal storage detail" } }), { status: 403 })
    : new Response(new Uint8Array([255, 216, 255]));
  URL.createObjectURL = () => "blob:retry-photo";
  URL.revokeObjectURL = () => {};
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => root.render(React.createElement(InspectionSection, { view: view() })));
    assert.match(container.textContent, /Acesso à foto não permitido/);
    assert.doesNotMatch(container.textContent, /internal storage detail/);
    assert.equal(elements(container, (el) => el.localName === "img" || el.localName === "a").length, 0);
    const retry = elements(container, (el) => el.localName === "button")[0];
    await React.act(async () => (propsOf(retry).onClick as () => void)());
    assert.equal(calls, 2);
    assert.equal(propsOf(elements(container, (el) => el.localName === "img")[0]).src, "blob:retry-photo");
  } finally {
    await React.act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test("R669-S3: trocar foto cancela a anterior e ignora resposta tardia", async () => {
  const originalFetch = globalThis.fetch;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const pending: Array<{ signal?: AbortSignal | null; resolve: (response: Response) => void }> = [];
  const created: number[] = [];
  const revoked: string[] = [];
  globalThis.fetch = (_input, init) => new Promise<Response>((resolve) => pending.push({ signal: init?.signal, resolve }));
  URL.createObjectURL = (blob) => { assert.ok(blob instanceof Blob); created.push(blob.size); return `blob:photo-${blob.size}`; };
  URL.revokeObjectURL = (url) => { revoked.push(url); };
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => root.render(React.createElement(InspectionSection, { view: view("first") })));
    assert.match(container.textContent, /Carregando foto/);
    await React.act(async () => root.render(React.createElement(InspectionSection, { view: view("second") })));
    assert.equal(pending.length, 2);
    assert.equal(pending[0].signal?.aborted, true);
    await React.act(async () => pending[1].resolve(new Response(new Uint8Array([1, 2]))));
    await React.act(async () => pending[0].resolve(new Response(new Uint8Array([1]))));
    assert.deepEqual(created, [2], "a resposta velha não pode criar nem exibir URL");
    assert.equal(propsOf(elements(container, (el) => el.localName === "img")[0]).src, "blob:photo-2");
  } finally {
    await React.act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
  assert.deepEqual(revoked, ["blob:photo-2"]);
});
