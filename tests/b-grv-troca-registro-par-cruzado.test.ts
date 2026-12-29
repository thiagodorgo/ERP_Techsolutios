import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { InMemoryChecklistRepository, resetChecklistRuntimeForTests } from "../src/modules/checklists/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { resetProcessPartyRuntimeForTests } from "../src/modules/parties/process-party.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { contatosDoProprietario } from "./helpers/pessoa-completa.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

// B-GRV-TELA-TROCA-DE-REGISTRO (F1c) — os pares cruzados que o servidor sabe reconhecer: o registro é do processo A e o
// endereço do pedido é do B. A tela já não monta esse pedido; aqui se prova que, se ele chegar, é recusado e nada muda.
// Aplicação real em memória, dados sintéticos. A trava já existia: quem a prende é a mutação M-09.
type Reply = { readonly status: number; readonly body: any };
const outcome = ({ status, body }: Reply) => ({ status, reason: body?.error?.reason });

async function withApi(run: (call: (method: string, route: string, body?: unknown) => Promise<Reply>, tenantId: string) => Promise<void>): Promise<void> {
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const reset = () => [resetImpoundRuntimeForTests, resetPartyRuntimeForTests, resetProcessPartyRuntimeForTests, resetYardRuntimeForTests, resetChecklistRuntimeForTests].forEach((clear) => clear());
  reset();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização Sintética" });
  const user = core.createUser({ tenantId: tenant.id, name: "Pessoa Sintética", email: "par-cruzado@example.invalid", roles: ["tenant_admin"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  if (!server.listening) await new Promise<void>((resolve) => void server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  try {
    await run(async (method, route, body) => {
      const response = await fetch(`${base}${route}`, {
        method,
        headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "tenant_admin" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    }, tenant.id);
  } finally {
    await new Promise<void>((resolve) => void server.close(() => resolve()));
    reset();
  }
}
const openProcess = async (tenantId: string) =>
  (
    await getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({
      tenantId,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Autoridade Sintética",
      unidentifiedReason: "Aguardando vistoria",
      completedAt: new Date(),
      actorId: undefined,
    })
  ).id;

test("T-07 o servidor recusa papel, resposta e vaga de outro processo e nada muda", async (t) => {
  await t.test("encerrar no B o papel de uma pessoa do A: 404, e o papel continua ativo", async () => {
    await withApi(async (call, tenantId) => {
      const [a, b] = [await openProcess(tenantId), await openProcess(tenantId)];
      const created = await call("POST", `/impound-processes/${a}/parties`, { role: "OWNER", display_name: "Pessoa Sintética Alfa", document_type: "CPF", document: "52998224725", contacts: contatosDoProprietario() });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const before = await call("GET", `/impound-processes/${a}/parties`);
      const roleId = before.body.data[0].id as string;
      assert.equal(before.body.data[0].endedAt ?? null, null);

      assert.deepEqual(outcome(await call("POST", `/impound-processes/${b}/parties/${roleId}/end`, {})), { status: 404, reason: "role_not_found" });
      assert.deepEqual((await call("GET", `/impound-processes/${a}/parties`)).body, before.body, "o papel do A mudou");
      assert.deepEqual((await call("GET", `/impound-processes/${b}/parties`)).body.data, []);

      const own = await call("POST", `/impound-processes/${a}/parties/${roleId}/end`, {});
      assert.ok(own.status < 300, `controle: no próprio processo encerra: ${JSON.stringify(own.body)}`);
      assert.notDeepEqual((await call("GET", `/impound-processes/${a}/parties`)).body, before.body);
    });
  });

  await t.test("resposta de outro modelo de checklist: 404, e nada é gravado", async (st) => {
    const store: { current: InMemoryChecklistRepository | null } = { current: null };
    const updateRun = InMemoryChecklistRepository.prototype.updateRun;
    st.mock.method(InMemoryChecklistRepository.prototype, "updateRun", function (this: InMemoryChecklistRepository, ...args: Parameters<typeof updateRun>) {
      store.current = this;
      return updateRun.apply(this, args);
    });
    await withApi(async (call, tenantId) => {
      const model = async (name: string) => {
        const created = await call("POST", "/tenant/checklists", { name, type: "towing_collection", schema: {}, components: [{ componentKey: "obs", type: "observation", label: "Observação", required: false }] });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const { id, updatedAt } = created.body.data;
        const published = await call("POST", `/tenant/checklists/${id}/publish`, { expectedUpdatedAt: updatedAt, applicability: regraSemEfeito() });
        assert.equal(published.status, 200, JSON.stringify(published.body));
        return { id: id as string, componentId: published.body.data.components[0].id as string };
      };
      const [a, b] = [await model("Modelo A"), await model("Modelo B")];
      const run = await call("POST", "/mobile/checklist-runs", { checklistId: b.id, collectionJustification: "Não foi possível concluir no local." });
      assert.equal(run.status, 201, JSON.stringify(run.body));
      const route = `/mobile/checklist-runs/${run.body.data.id}`;
      // O que está guardado, lido do próprio repositório da aplicação (não há leitura desta execução pela API).
      const stored = async () => JSON.stringify((await store.current!.getRun(tenantId, run.body.data.id))!.answers.map(({ componentId, value }) => ({ componentId, value })));
      const own = await call("PATCH", route, { answers: [{ componentId: b.componentId, value: "Escrito no B" }] });
      assert.equal(own.status, 200, "controle: a resposta do próprio modelo grava");
      const before = await stored();
      assert.match(before, /Escrito no B/);

      const crossed = { answers: [{ componentId: b.componentId, value: "Reescrito" }, { componentId: a.componentId, value: "Digitado no A" }] };
      assert.deepEqual(outcome(await call("PATCH", route, crossed)), { status: 404, reason: "checklist_component_not_found" });
      assert.equal(await stored(), before, "a execução do B mudou, em parte ou inteira");
    });
  });

  await t.test("mover e liberar pelo B a vaga do A: 409, e a vaga continua do A", async () => {
    await withApi(async (call, tenantId) => {
      const yards = getMemoryYardRepositoryForTests();
      const yard = await yards.createYard({ tenantId, name: "Pátio Sintético", address: "Rua Exemplo, 1", timezone: "America/Sao_Paulo" });
      const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
      const [mine, free] = [await yards.createSpot({ tenantId, areaId: area.id, code: "S1" }), await yards.createSpot({ tenantId, areaId: area.id, code: "S2" })];
      const [a, b] = [await openProcess(tenantId), await openProcess(tenantId)];
      const parked = await call("POST", `/impound-processes/${a}/spot`, { spot_id: mine.id });
      assert.ok(parked.status < 300, JSON.stringify(parked.body));
      const spots = async () => Promise.all([mine, free].map(async ({ id }) => {
        const spot = await yards.findSpotById(tenantId, id);
        return [spot?.status, spot?.currentProcessId ?? null];
      }));
      const before = await spots();
      assert.deepEqual(before, [["OCCUPIED", a], ["FREE", null]]);

      const refused = { status: 409, reason: "spot_process_mismatch" };
      assert.deepEqual(outcome(await call("POST", `/impound-processes/${b}/spot/move`, { from_spot_id: mine.id, to_spot_id: free.id })), refused);
      assert.deepEqual(outcome(await call("DELETE", `/impound-processes/${b}/spot`, { spot_id: mine.id })), refused);
      assert.deepEqual(await spots(), before);

      const own = await call("DELETE", `/impound-processes/${a}/spot`, { spot_id: mine.id });
      assert.ok(own.status < 300, `controle: o próprio processo libera: ${JSON.stringify(own.body)}`);
      assert.deepEqual(await spots(), [["FREE", null], ["FREE", null]]);
    });
  });
});
