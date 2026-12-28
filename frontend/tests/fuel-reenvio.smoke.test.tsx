import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// F0a (B-FROTA-INTERLIGADA) — T-18: a chave de reenvio (client_action_id) do formulário de
// abastecimento. Modelo: frontend/tests/dispatch-create-idempotency.test.ts (B-O6R-09 T12).
// NOTA DO ORQUESTRADOR (22/12, prevalece sobre C-18): a chave persiste em sessionStorage desde o
// primeiro envio até a confirmação do servidor ou o descarte pela pessoa — recarregar a página
// reaproveita a MESMA chave (gravou, a resposta se perdeu, recarregou, reenviou: um abastecimento,
// um movimento, saldo abatido uma vez).

// Shim NÃO-destrutivo de window/localStorage/sessionStorage ANTES dos imports dinâmicos:
// o service importa api/client (auth.storage usa window.localStorage).
const g = globalThis as unknown as {
  window?: { localStorage?: unknown; sessionStorage?: unknown; dispatchEvent?: unknown };
};
g.window ??= {};
const localStore = new Map<string, string>();
g.window.localStorage ??= {
  getItem: (key: string) => localStore.get(key) ?? null,
  setItem: (key: string, value: string) => {
    localStore.set(key, value);
  },
  removeItem: (key: string) => {
    localStore.delete(key);
  },
};
const sessionStore = new Map<string, string>();
g.window.sessionStorage ??= {
  getItem: (key: string) => sessionStore.get(key) ?? null,
  setItem: (key: string, value: string) => {
    sessionStore.set(key, value);
  },
  removeItem: (key: string) => {
    sessionStore.delete(key);
  },
};
g.window.dispatchEvent ??= () => true;

const FUEL_DIR = new URL("../src/modules/fleet/fuel/", import.meta.url);
const readSrc = (rel: string) => readFileSync(fileURLToPath(new URL(rel, FUEL_DIR)), "utf8");

const CHAVE_FORMATO = /^[A-Za-z0-9._:-]{8,128}$/;

function storageFake() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

test("[F0-18] POST /fuel-logs leva operador e clientActionId no corpo", async () => {
  const { createFuelLog } = await import("../src/modules/fleet/fuel/fuel-logs.service");
  const original = globalThis.fetch;
  const bodies: unknown[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(init?.body ? JSON.parse(String(init.body)) : undefined);
    return new Response(
      JSON.stringify({
        data: {
          id: "11111111-1111-4111-8111-111111111111",
          vehicleId: "v-1",
          fueledAt: "2026-01-02T10:00:00.000Z",
          fuelType: "diesel",
          liters: 100,
          totalValue: 550,
          odometer: 50000,
          isActive: true,
        },
      }),
      { status: 201, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    await createFuelLog(
      { token: "t", tenantId: "tenant-1", permissions: ["fuel_logs:create"] },
      {
        vehicleId: "v-1",
        fueledAt: "2026-01-02T10:00:00.000Z",
        fuelType: "diesel",
        liters: 100,
        totalValue: 550,
        odometer: 50000,
        stationType: "internal",
        operatorId: "22222222-2222-4222-8222-222222222222",
        clientActionId: "web-chave-0001",
      },
    );
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(bodies.length, 1);
  assert.equal((bodies[0] as { operatorId?: string }).operatorId, "22222222-2222-4222-8222-222222222222");
  assert.equal(
    (bodies[0] as { clientActionId?: string }).clientActionId,
    "web-chave-0001",
    "o pedido de criação não levou a chave de reenvio (sem chave no pedido)",
  );
});

test("[F0-18] nova tentativa repete a chave e formulário novo troca", async () => {
  const { createFuelLogClientActionKeySource } = await import("../src/modules/fleet/fuel/fuel-logs.adapter");
  const storage = storageFake();
  const source = createFuelLogClientActionKeySource(storage);

  const first = source.take();
  assert.match(first, CHAVE_FORMATO, "a chave tem o formato que o servidor aceita (UUID)");
  assert.equal(source.take(), first, "nova tentativa depois de erro REPETE a mesma chave");

  // NOTA DO ORQUESTRADOR: recarregou a página (fonte nova, MESMO sessionStorage) → mesma chave.
  const aposReload = createFuelLogClientActionKeySource(storage);
  assert.equal(aposReload.take(), first, "gravou, a resposta se perdeu, recarregou, reenviou: MESMA chave");

  // Sucesso OU descarte pela pessoa (fechar o formulário) → a próxima abertura gera OUTRA.
  source.release();
  const outra = source.take();
  assert.notEqual(outra, first, "depois de confirmado/descartado, formulário novo troca a chave");
  assert.match(outra, CHAVE_FORMATO);

  // Fonte real (sem storage injetado): usa o sessionStorage do shim e cabe no formato do servidor.
  const real = createFuelLogClientActionKeySource();
  assert.match(real.take(), CHAVE_FORMATO, "a chave padrão cabe no formato do servidor");
  assert.equal(real.take(), real.take(), "a fonte real também repete a chave enquanto não confirmada");
  real.release();
});

test("[F0-18] o modal envia a chave da intenção e só a troca depois do sucesso", () => {
  const src = readSrc("components/FuelLogFormModal.tsx");
  assert.match(src, /createFuelLogClientActionKeySource\(\)/, "o modal não usa a fonte de chave de reenvio (sessionStorage)");
  assert.match(src, /\.take\(\)/, "o modal não hidrata a chave ao abrir");

  const call = src.indexOf("createFuelLog(context,");
  assert.ok(call >= 0, "o modal não chama createFuelLog(context, …)");

  const keyed = src.indexOf("clientActionId: actionIdRef.current,");
  assert.ok(keyed >= 0, "o modal não envia a chave da intenção a createFuelLog (sem chave no pedido)");
  assert.ok(keyed < call, "a chave entra no pedido DEPOIS da chamada de criação");

  const released = src.indexOf(".release();", call);
  assert.ok(released > call, "o modal não troca a chave depois do sucesso");
  const catchAt = src.indexOf("catch", call);
  assert.ok(
    catchAt < 0 || released < catchAt,
    "o modal troca a chave também no erro (a nova tentativa criaria um 2º abastecimento)",
  );
  const trocas = src.split(".release();").length - 1;
  assert.ok(trocas >= 2, "fechar o formulário (descarte pela pessoa) também tem de trocar a chave");
});
