import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

type WorkerRequest = { url: string; method: string; mode: string };
type WorkerEvent = {
  request?: WorkerRequest;
  waitUntil?: (work: Promise<unknown>) => void;
  respondWith?: (response: Promise<Response>) => void;
};

test("a casca só guarda arquivos próprios", async () => {
  const source = await readFile(
    new URL("../mobile/flutter_app/web/sw.js", import.meta.url),
    "utf8",
  );

  for (const path of ["/", "/autoridade/app/"]) {
    const scope = new URL(path, "https://autoridade.example.test");
    const inScope = (name: string) => new URL(name, scope).href;
    const unrelated = new Map([["outro-app", new Response("cache alheio")]]);
    const oldName = `fp9-autoridade-${encodeURIComponent(scope.pathname)}:v0`;
    const otherMount = "fp9-autoridade-%2Foutra%2F:v1";
    const storage = new Map([
      ["outro-app-v1", unrelated],
      [oldName, new Map<string, Response>()],
      [otherMount, new Map<string, Response>()],
    ]);
    const listeners = new Map<string, (event: WorkerEvent) => void>();
    let online = true;
    const fontManifest = inScope("assets/FontManifest.json");
    const roboto = "fonts/fallback/Roboto-Regular.ttf";
    const secondFont = "packages/exemplo/fonts/OutraFonte.otf";
    const fonts = [roboto, secondFont].map((font) => inScope(`assets/${font}`));
    const unlistedFont = inScope("assets/fonts/fallback/nao-publicada.ttf");
    const invalidFonts = [
      "fonts/fallback/dados-sinteticos.json",
      "../fora.ttf",
      "api/v1/dados.ttf",
      "portal/pedidos.ttf",
      "https://alheia.example.test/assets/fonte.ttf",
    ];

    function network(request: string | WorkerRequest) {
      if (!online) return Promise.reject(new TypeError("sem rede"));
      const url = typeof request === "string" ? request : request.url;
      if (url === fontManifest) {
        return Promise.resolve(Response.json([
          { family: "Roboto", fonts: [{ asset: roboto }] },
          { family: "OutraFonte", fonts: [{ asset: secondFont }] },
          { family: "Entradas inválidas", fonts: invalidFonts.map((asset) => ({ asset })) },
        ]));
      }
      return Promise.resolve(new Response(url));
    }

    const key = (request: string | WorkerRequest) =>
      typeof request === "string" ? request : request.url;
    const workerContext = {
      URL,
      Request,
      Response,
      self: {
        registration: { scope: scope.href },
        location: scope,
        clients: { claim: async () => {} },
        addEventListener: (name: string, listener: (event: WorkerEvent) => void) =>
          listeners.set(name, listener),
      },
      fetch: network,
      caches: {
        keys: async () => [...storage.keys()],
        delete: async (name: string) => storage.delete(name),
        open: async (name: string) => {
          const entries = storage.get(name) ?? new Map<string, Response>();
          storage.set(name, entries);
          return {
            addAll: async (requests: Array<string | WorkerRequest>) => {
              for (const request of requests) entries.set(key(request), await network(request));
            },
            match: async (request: string | WorkerRequest) => entries.get(key(request))?.clone(),
            put: async (request: string | WorkerRequest, response: Response) =>
              entries.set(key(request), response),
          };
        },
      },
    };
    runInNewContext(source, { ...workerContext });

    async function lifecycle(name: string) {
      let work: Promise<unknown> | undefined;
      listeners.get(name)!({ waitUntil: (promise) => { work = promise; } });
      assert.ok(work, `${path} ${name} deve aguardar o cache`);
      await work;
    }

    function request(url: string, method = "GET", mode = "same-origin") {
      let response: Promise<Response> | undefined;
      listeners.get("fetch")!({
        request: { url, method, mode },
        respondWith: (promise) => { response = promise; },
      });
      return response;
    }

    await lifecycle("install");
    await lifecycle("activate");
    assert.equal(storage.get("outro-app-v1"), unrelated);
    assert.equal(storage.has(oldName), false);
    assert.equal(storage.has(otherMount), true);
    const cacheNames = [...storage.keys()].filter((name) => name.startsWith(`fp9-autoridade-${encodeURIComponent(scope.pathname)}:`));
    assert.equal(cacheNames.length, 1);
    const shell = storage.get(cacheNames[0]!)!;

    const index = inScope("index.html");
    const script = inScope("flutter_bootstrap.js");
    assert.ok(shell.has(index), `${path} o índice precisa estar instalado`);
    assert.ok(shell.has(script), `${path} o bootstrap precisa estar instalado`);
    assert.equal(await (await request(script))?.text(), script);

    assert.equal(request(script, "POST"), undefined);

    const blocked: Array<[string, string?, string?]> = [
      [inScope("dados-sinteticos.json")],
      [inScope("api/v1/pedidos")],
      [inScope("portal/pedidos")],
      [inScope("portal/pedidos"), "GET", "navigate"],
      [inScope("envio"), "POST"],
      [new URL("flutter_bootstrap.js", "https://alheia.example.test").href],
    ];
    if (path !== "/") {
      blocked.push([new URL("/fora/index.html", scope).href, "GET", "navigate"]);
    }

    for (const [url, method, mode] of blocked) {
      const response = request(url, method, mode);
      await response;
      assert.equal(shell.has(url), false, `o cache da casca guardou ${url}`);
      assert.equal(response, undefined, `o worker interceptou ${url}`);
    }

    for (const asset of invalidFonts) {
      const url = new URL(asset, inScope("assets/")).href;
      assert.equal(shell.has(url), false, `o manifesto incluiu no cache um recurso inválido: ${url}`);
    }
    await request(unlistedFont);
    assert.equal(shell.has(unlistedFont), false, "uma fonte ausente do manifesto não entra no cache");

    assert.equal(await (await request(scope.href, "GET", "navigate"))?.text(), scope.href);
    assert.equal(shell.has(scope.href), false, "a resposta de navegação não entra no cache");
    online = false;
    // Um worker reiniciado precisa servir as fontes que a instalação guardou.
    listeners.clear();
    runInNewContext(source, { ...workerContext });
    for (const url of fonts) {
      assert.equal(await (await request(url))?.text(), url, `${path} a fonte declarada precisa abrir sem rede`);
      assert.ok(shell.has(url), `${path} a fonte declarada precisa estar no cache da instalação`);
    }
    assert.equal(await (await request(scope.href, "GET", "navigate"))?.text(), index);
    assert.equal(await (await request(script))?.text(), script);
  }
});
