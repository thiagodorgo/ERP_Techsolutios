// B-GRV-COBRANCA-MANUAL-REENVIO — o reenvio da cobrança manual sem banco (job `backend`), pela rota de produção com o
// repositório de memória: T-01 e T-04 espelhados, a chave relida depois de qualquer recusa e a colisão sem detentor.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import express from "express";

import { InMemoryChargeRepository } from "../src/modules/charging/charge.repository.js";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import { ChargeError } from "../src/modules/charging/charge.types.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";

type Json = Record<string, any>;
type Reply = { readonly status: number; readonly body: Json };

const tenantId = randomUUID();
const userId = randomUUID();
const impound = new InMemoryImpoundRepository();
const charges = new InMemoryChargeRepository(impound);
let currentService = serviceOn(charges);
let server: Server;
let base = "";

function serviceOn(repository: InMemoryChargeRepository): ChargeService {
  return new ChargeService(repository, async () => undefined, undefined, undefined, undefined, undefined, undefined, async () => ({}));
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter(async () => currentService));
  app.use((error: Json, _request: unknown, response: Json, _next: unknown) => {
    response.status(error.statusCode ?? 500).json({ error: { code: error.code, reason: error.reason ?? "internal_error" } });
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function post(processId: string, body: Json, user = userId): Promise<Reply> {
  const response = await fetch(`${base}/impound-processes/${processId}/charges`, {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": user, "x-role": "tenant_admin",
      "x-permissions": "charging:create,screen:impound_charges",
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Json };
}

const newProcess = async () =>
  (await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: new Date(), actorId: undefined,
  })).id;
const lines = (processId: string) => charges.listCharges({ tenantId, processId });
const chargeEvents = async (processId: string) =>
  (await impound.listEvents(tenantId, processId)).filter((event) => event.type === "CHARGE_ACCRUAL" || event.type === "ADJUSTMENT").length;
const additional = (over: Json = {}): Json => ({ kind: "ADDITIONAL", description: "Içamento", quantity: "1", unit_amount: "100.00", ...over });

test("T-01 (memória) reenvio devolve a mesma cobrança: 201 e 200, 1 linha, 1 evento", async () => {
  const processId = await newProcess();
  const target = (await post(processId, additional())).body.data.id as string;
  for (const body of [
    additional({ unit_amount: "50.00" }),
    { kind: "ADJUSTMENT", quantity: "1", unit_amount: "30.00", total_amount: "30.00", adjustment_of_charge_id: target },
    { kind: "ADJUSTMENT", quantity: "1", unit_amount: "20.00", total_amount: "-20.00", adjustment_of_charge_id: target },
  ]) {
    const before = [(await lines(processId)).length, await chargeEvents(processId)] as const;
    const keyed = { ...body, client_action_id: randomUUID() };
    const [first, second] = [await post(processId, keyed), await post(processId, keyed)];
    assert.deepEqual(
      [first.status, second.status, second.body, (await lines(processId)).length - before[0], (await chargeEvents(processId)) - before[1]],
      [201, 200, { data: first.body.data, replayed: true }, 1, 1],
      JSON.stringify(second.body),
    );
    assert.equal("replayed" in first.body, false);
  }
  assert.ok((await lines(processId)).every((line) => line.clientActionId === undefined), "a chave nunca entra em client_action_id");
});

test("T-04 (memória) mesma chave com outro dado, pessoa ou processo: 409, nada gravado", async () => {
  const [processId, other] = [await newProcess(), await newProcess()];
  const target = (await post(processId, additional())).body.data.id as string;
  const body: Json = {
    kind: "ADJUSTMENT", description: "Taxa", quantity: "1", unit_amount: "20.00", total_amount: "20.00", currency: "BRL", ref_date: "2026-12-01",
    adjustment_of_charge_id: target, client_action_id: randomUUID(),
  };
  assert.equal((await post(processId, body)).status, 201);
  const variants: ReadonlyArray<readonly [string, Json, string?, string?]> = [
    ["tipo", { kind: "ADDITIONAL" }],
    ["descrição", { description: "Outra" }],
    ["quantidade", { quantity: "2" }],
    ["unitário", { unit_amount: "21.00" }],
    ["total", { total_amount: "19.00" }],
    ["moeda", { currency: "USD" }],
    ["data", { ref_date: "2026-12-02" }],
    ["encargo corrigido", { adjustment_of_charge_id: randomUUID() }],
    ["pessoa", {}, processId, randomUUID()],
    ["processo", {}, other],
  ];
  for (const [field, over, where, who] of variants) {
    const reply = await post(where ?? processId, { ...body, ...over }, who);
    assert.deepEqual([reply.status, reply.body], [409, { error: { code: "CHARGE_CONFLICT", reason: "client_action_conflict" } }], field);
    assert.deepEqual([(await lines(processId)).length, (await lines(other)).length], [2, 0], field);
  }
});

test("a chave é relida depois de qualquer recusa; sem detentor, a recusa original volta e a colisão vira 409", async () => {
  // A tentativa falha com `failure`; se `winner`, o outro envio grava no meio, depois da leitura da chave.
  const failing = (failure: unknown, winner?: () => Promise<unknown>) =>
    serviceOn(new Proxy(charges, {
      get(target, property) {
        if (property === "createManualCharge") return async () => { await winner?.(); throw failure; };
        const value = Reflect.get(target, property) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }));
  const collision = Object.assign(new Error("unique"), { code: "P2002" });
  const refusal = new ChargeError(422, "CHARGE_INVALID", "no_current_tariff", "x");
  const direct = serviceOn(charges);
  try {
    for (const [label, failure, expected] of [
      ["colisão", collision, [409, "client_action_conflict"]],
      ["recusa de negócio", refusal, [422, "no_current_tariff"]],
      ["falha inesperada", new Error("queda"), [500, "internal_error"]],
    ] as const) {
      const processId = await newProcess();
      const body = additional({ client_action_id: randomUUID() });
      currentService = failing(failure);
      const refused = await post(processId, body);
      assert.deepEqual([refused.status, refused.body.error?.reason], expected, `${label}, sem detentor`);
      assert.equal((await lines(processId)).length, 0, label);

      currentService = failing(failure, () => direct.submitManual({ tenantId, userId }, processId, body, false));
      const replay = await post(processId, body);
      assert.deepEqual([replay.status, replay.body.replayed], [200, true], `${label}, com o outro envio gravado`);
      assert.deepEqual((await lines(processId)).map((line) => line.id), [replay.body.data?.id], label);
    }
  } finally {
    currentService = direct;
  }
});
