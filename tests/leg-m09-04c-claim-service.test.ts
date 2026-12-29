import assert from "node:assert/strict";
import { test } from "node:test";

import type { Prisma } from "@prisma/client";

import { AuthorityRemovalClaimService } from "../src/modules/authority/authority-removal-queue.service.js";
import type {
  AuthorityRemovalClaimReceipt,
  RemovalAssignmentMode,
} from "../src/modules/authority/authority-removal-queue.types.js";
import type { RemovalClaimUnit } from "../src/modules/authority/authority-removal-unit.js";

const actor = { tenantId: "tenant", userId: "driver-a", roles: [], permissions: [] };
const otherDriver = { ...actor, userId: "driver-b" };

type Call = {
  id: string;
  tenant_id: string;
  yard_id: string;
  status: string;
  work_order_id: string | null;
  work_order: { field_dispatches: unknown[] } | null;
};

// O dublê aplica a árvore de filtros entregue pelo serviço à porta de persistência.
function matches(where: Prisma.AuthorityRemovalRequestWhereInput, call: Call): boolean {
  for (const [key, value] of Object.entries(where)) {
    switch (key) {
      case "AND":
        if (!(Array.isArray(value) ? value : [value]).every((part) => matches(part, call))) return false;
        break;
      case "OR":
        if (!value.some((part: Prisma.AuthorityRemovalRequestWhereInput) => matches(part, call))) return false;
        break;
      case "work_order":
        if (value === null ? call.work_order !== null : !call.work_order || call.work_order.field_dispatches.length !== 0) return false;
        break;
      case "status":
      case "yard_id":
      case "work_order_id":
      case "tenant_id":
        if (value && typeof value === "object") {
          if ("in" in value && !value.in.includes(call[key])) return false;
          if ("not" in value && call[key] === value.not) return false;
        } else if (call[key] !== value) return false;
        break;
      default:
        throw new Error(`Unexpected claim filter: ${key}`);
    }
  }
  return true;
}

function fixture(mode: RemovalAssignmentMode = "CLAIM", customCalls?: Call[]) {
  const call = { id: "eligible", tenant_id: actor.tenantId, status: "OPEN", yard_id: "yard-a" };
  const calls: Call[] = customCalls ?? [
    { ...call, work_order_id: "order-a", work_order: { field_dispatches: [] } },
    { ...call, id: "triage", work_order_id: null, work_order: null },
    { ...call, id: "cancelled", status: "CANCELLED", work_order_id: "order-c", work_order: { field_dispatches: [] } },
    { ...call, id: "other-yard", yard_id: "yard-b", status: "RECEIVED", work_order_id: "order-b", work_order: { field_dispatches: [] } },
  ];
  const receipts: AuthorityRemovalClaimReceipt[] = [];
  const writes: unknown[] = [];
  const modeReads: string[] = [];
  const service = new AuthorityRemovalClaimService(
    async (author, run) => {
      const unit: RemovalClaimUnit = {
        resolveDriver: async () => ({
          id: author.userId,
          name: "Condutor",
          vehiclePlate: "ABC1D23",
          yardIds: [author.userId === actor.userId ? "yard-a" : "yard-b"],
        }),
        readMode: async () => {
          modeReads.push(author.userId);
          return mode;
        },
        list: async (where, { limit, offset }) => {
          const visible = calls.filter((row) => matches(where, row));
          return {
            items: visible.slice(offset, offset + limit).map(({ id, work_order_id }) => ({
              id,
              workOrderId: work_order_id!,
              plate: null, city: null, state: null, address: null,
              requestedAt: new Date(0),
            })),
            total: visible.length,
            limit,
            offset,
          };
        },
        markClaimed: async (id, where) => {
          const row = calls.find((call) => call.id === id && matches(where, call));
          if (!row) return undefined;
          row.status = "DISPATCHED";
          writes.push(id);
          assert.ok(row.work_order_id, "triagem sem OS não pode alcançar a escrita");
          return row.work_order_id;
        },
        findCurrent: async (id, where) => {
          const row = calls.find((call) => call.id === id && matches(where, call));
          if (!row) return undefined;
          const receipt = receipts.find((entry) => entry.callId === id);
          return {
            status: row.status,
            workOrderStatus: row.work_order ? "open" : null,
            activeDispatch: receipt && { receipt, operatorUserId: actor.userId, operatorName: "Condutor" },
          };
        },
        createAcceptedDispatch: async (input) => {
          writes.push(input);
          const receipt = {
            callId: input.callId, workOrderId: input.workOrderId,
            dispatchId: "dispatch-a", acceptedAt: new Date(100),
          };
          receipts.push(receipt);
          calls.find((row) => row.id === input.callId)?.work_order?.field_dispatches.push(receipt);
          return receipt;
        },
      };
      return run(unit);
    },
  );
  return { service, writes, receipts, modeReads };
}

test("T-040C-OS: a triagem OPEN sem OS fica fora da lista e da escrita da tomada", async () => {
  const { service, writes } = fixture();
  await assert.rejects(service.claim(actor, "triage"), { statusCode: 404, reason: "authority_removal_not_found" });
  assert.deepEqual(writes, []);
  const page = await service.list(actor, { limit: 10, offset: 0 });
  assert.deepEqual(page.items.map((item) => item.id), ["eligible"]);
  assert.equal(page.total, 1);
});

test("A-10: ASSIGN recusa tomada com o contexto do autor", async () => {
  const { service, writes, modeReads } = fixture("ASSIGN");
  await assert.rejects(service.claim(actor, "eligible"), { statusCode: 409, reason: "assignment_mode_assign" });
  await assert.rejects(service.claim(otherDriver, "eligible"), { statusCode: 404, reason: "authority_removal_not_found" });
  assert.deepEqual(modeReads, [actor.userId, otherDriver.userId]);
  assert.deepEqual(writes, []);
});

test("T-19 focal: dois motoristas da mesma organização têm alcances distintos na lista e na tomada", async () => {
  const { service, writes } = fixture();
  const page = await service.list(otherDriver, { limit: 10, offset: 0 });
  assert.deepEqual(page.items.map((item) => item.id), ["other-yard"]);
  assert.equal(page.total, 1);
  for (const id of ["eligible", "missing", "cancelled"]) {
    await assert.rejects(service.claim(otherDriver, id), { statusCode: 404, reason: "authority_removal_not_found" });
  }
  await assert.rejects(service.claim(actor, "cancelled"), { statusCode: 409, reason: "call_cancelled" });
  assert.deepEqual(writes, []);
});

test("T-22 focal: o vencedor repete a identidade original e não grava novos efeitos", async () => {
  const { service, writes, receipts } = fixture();
  const first = await service.claim(actor, "eligible", {
    estimatedKm: 0, estimatedMinutes: 12, driverId: "ignored", latitude: 1,
  });
  assert.equal(first.kind, "accepted");
  assert.equal(first.dispatchId, "dispatch-a");
  assert.deepEqual(writes, ["eligible", {
    callId: "eligible", workOrderId: "order-a", clientActionId: undefined,
    metadata: { towDriverId: actor.userId, towDriverName: "Condutor", towVehiclePlate: "ABC1D23", estimatedKm: 0, estimatedMinutes: 12 },
  }]);
  const replay = await service.claim(actor, "eligible", { estimatedKm: 9 });
  assert.deepEqual(replay, { ...first, kind: "already_applied" });
  assert.equal(receipts.length, 1);
  assert.equal(writes.length, 2);
});

test("T-040C-OSb: na mesma fila OPEN sem OS fica fora, enquanto OPEN e RECEIVED com OS entram e são tomados", async () => {
  const { service, writes, receipts } = fixture("CLAIM", [
    { id: "triagem-sem-os", tenant_id: "tenant", yard_id: "yard-a", status: "OPEN", work_order_id: null, work_order: null },
    { id: "aberta-com-os", tenant_id: "tenant", yard_id: "yard-a", status: "OPEN", work_order_id: "os-aberta", work_order: { field_dispatches: [] } },
    { id: "recebida-com-os", tenant_id: "tenant", yard_id: "yard-a", status: "RECEIVED", work_order_id: "os-recebida", work_order: { field_dispatches: [] } },
    { id: "outro-patio-aberta", tenant_id: "tenant", yard_id: "yard-b", status: "OPEN", work_order_id: "os-b", work_order: { field_dispatches: [] } },
  ]);

  const page = await service.list(actor, { limit: 10, offset: 0 });
  assert.deepEqual(page.items.map((item) => item.id), ["aberta-com-os", "recebida-com-os"]);
  assert.equal(page.total, 2);

  await assert.rejects(service.claim(actor, "triagem-sem-os"), { statusCode: 404, reason: "authority_removal_not_found" });
  await assert.rejects(service.claim(actor, "outro-patio-aberta"), { statusCode: 404, reason: "authority_removal_not_found" });
  assert.deepEqual(writes, []);

  const firstOpen = await service.claim(actor, "aberta-com-os", { clientActionId: "act-open-1" });
  assert.equal(firstOpen.kind, "accepted");
  assert.equal(firstOpen.workOrderId, "os-aberta");
  assert.deepEqual(await service.claim(actor, "aberta-com-os", { clientActionId: "act-open-1" }), { ...firstOpen, kind: "already_applied" });

  const firstReceived = await service.claim(actor, "recebida-com-os", { clientActionId: "act-rec-1" });
  assert.equal(firstReceived.kind, "accepted");
  assert.equal(firstReceived.workOrderId, "os-recebida");
  assert.equal(receipts.length, 2);
});
