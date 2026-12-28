import assert from "node:assert/strict";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { enqueueAuctionLotRestrictionNotice } from "../src/modules/auction/auction-lot-restriction-outbox.js";

const tenantId = "organização";
const processId = "processo";

type Dispatch = {
  id: string;
  created_at: Date;
  auctioneer_id: string;
  status: string;
  confirmed_at: Date | null;
  attempts: Array<{ tenant_id: string; status: string }>;
};

function memoryTransaction(dispatches: Dispatch[]) {
  const notices: Prisma.AuctionLotDispatchOutboxCreateManyInput[] = [];
  const tx = {
    auctionLotDispatchItem: {
      async findMany({ where, orderBy }: Prisma.AuctionLotDispatchItemFindManyArgs) {
        const dispatchFilter = where?.dispatch as Prisma.AuctionLotDispatchWhereInput;
        const excludedStatus = (dispatchFilter.status as Prisma.StringFilter | undefined)?.not;
        const eligible = dispatches.filter((dispatch) =>
          dispatch.status !== excludedStatus && dispatchFilter.OR?.some((condition) => {
            const statuses = (condition.status as Prisma.StringFilter | undefined)?.in;
            if (statuses) return Array.isArray(statuses) && statuses.includes(dispatch.status);
            if (condition.confirmed_at) return dispatch.confirmed_at !== null;
            const attempt = condition.attempts?.some;
            return attempt && dispatch.attempts.some(
              (row) => row.status === attempt.status && row.tenant_id === attempt.tenant_id,
            );
          }),
        );
        const dispatchOrder = (Array.isArray(orderBy) ? orderBy[0] : orderBy)?.dispatch?.created_at;
        if (dispatchOrder === "desc") {
          eligible.sort((left, right) => right.created_at.getTime() - left.created_at.getTime());
        }
        return eligible.map(({ id, auctioneer_id }) => ({
          dispatch_id: id,
          lot_id: "lote",
          lot: { lot_number: "007", process: { vehicle_plate: "ABC1D23" } },
          dispatch: { auctioneer_id },
        }));
      },
    },
    auctionLotDispatchOutbox: {
      async createMany({ data }: Prisma.AuctionLotDispatchOutboxCreateManyArgs) {
        notices.push(...(Array.isArray(data) ? data : [data]));
        return { count: notices.length };
      },
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, notices };
}

test("T-E10: aviso acompanha o último despacho entregue antes, durante e depois da substituição", async (t) => {
  for (const proof of ["confirmed_at", "tentativa SENT"] as const) {
    await t.test(proof, async () => {
      const original: Dispatch = {
        id: "original",
        created_at: new Date("2026-12-01T00:00:00Z"),
        auctioneer_id: "leiloeiro",
        status: proof === "confirmed_at" ? "CONFIRMED" : "SENT",
        confirmed_at: proof === "confirmed_at" ? new Date("2026-12-01T01:00:00Z") : null,
        attempts: proof === "tentativa SENT" ? [{ tenant_id: tenantId, status: "SENT" }] : [],
      };
      const replacement: Dispatch = {
        id: "substituto",
        created_at: new Date("2026-12-02T00:00:00Z"),
        auctioneer_id: original.auctioneer_id,
        status: "PREPARING",
        confirmed_at: null,
        attempts: [],
      };
      const check = async (dispatches: Dispatch[], expectedIds: string[], phase: string) => {
        const { tx, notices } = memoryTransaction(dispatches);
        await enqueueAuctionLotRestrictionNotice(tx, { tenantId, processId, restrictionId: phase, type: "BLOCK" });
        assert.deepEqual(notices.map((row) => row.dispatch_id), expectedIds, phase);
      };

      await check([replacement], [], "antes do primeiro envio");
      await check([original], ["original"], "antes da troca");
      original.status = "SUPERSEDED";
      await check([original, replacement], ["original"], "durante a troca");
      replacement.status = "SENT";
      await check([original, replacement], ["substituto"], "depois da troca");
    });
  }
});
