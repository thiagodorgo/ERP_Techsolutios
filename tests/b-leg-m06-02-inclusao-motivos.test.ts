import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";

import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import { AuctionEventService, type AuctionEligibilityCandidateData } from "../src/modules/auction/auction.service.js";
import { LEITOR_DA_EMPRESA_INTEIRA } from "./helpers/whole-company-access.js";

const DAY = 86_400_000;

function candidate(processId: string, overrides: Partial<AuctionEligibilityCandidateData> = {}): AuctionEligibilityCandidateData {
  const enteredAt = new Date(Date.now() - 90 * DAY);
  return {
    processId,
    yardId: null,
    authorityId: randomUUID(),
    enteredAt,
    ownerArAt: enteredAt,
    branchId: null,
    auctionEligibleDay: 60,
    plate: null,
    vehicleLabel: null,
    timezone: "America/Sao_Paulo",
    restrictionAlerts: [],
    notificationTrailComplete: true,
    chainOk: true,
    hasActiveRelease: false,
    ...overrides,
  };
}

async function setup(t: TestContext) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const ids = {
    apt: randomUUID(),
    theft: randomUUID(),
    incomplete: randomUUID(),
    withoutCustody: randomUUID(),
    unrequested: randomUUID(),
  };
  const existingProcesses = new Set(Object.values(ids));
  const repo = new InMemoryAuctionEventRepository(async (_, id) => existingProcesses.has(id), async () => false, async () => true);
  const fields = {
    branchId: null,
    name: "Leilão de teste",
    auctionOn: new Date(Date.now() + 2 * DAY),
    edictOn: null,
    classification: "SCRAP" as const,
    legacyClassificationLabel: null,
  };
  const createEvent = async () => (await repo.create(tenantId, userId, randomUUID(), fields)).event;
  const event = await createEvent();
  let snapshots = 0;
  const service = new AuctionEventService(
    repo,
    LEITOR_DA_EMPRESA_INTEIRA,
    async () => [
      candidate(ids.apt),
      candidate(ids.theft, { restrictionAlerts: [{ type: "THEFT", label: "Furto" }], chainOk: false }),
      candidate(ids.incomplete, { notificationTrailComplete: false, hasActiveRelease: true }),
      candidate(ids.unrequested, { chainOk: false }),
    ],
    async () => {
      snapshots++;
      return { projectionBalance: "10.00", asOf: event.auctionOn.toISOString(), asOfSource: "requested" };
    },
  );
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createAuctionRouter(undefined, undefined, async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  return {
    ids,
    createEvent,
    snapshots: () => snapshots,
    lots: () => repo.listLots(tenantId, event.id, 0, 50),
    async post(body: unknown, eventId = event.id) {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/auction-events/${eventId}/lots`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": tenantId,
          "x-user-id": userId,
          "x-role": "manager",
          "x-permissions": "auction:manage",
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
  };
}

test("massa devolve todos os motivos por processo e não inclui nenhum lote", async (t) => {
  const fixture = await setup(t);
  const { apt, theft, incomplete, withoutCustody } = fixture.ids;
  const response = await fixture.post({ process_ids: [apt, theft, withoutCustody, incomplete] });

  assert.equal(fixture.snapshots(), 0);
  assert.equal((await fixture.lots()).total, 0);
  assert.equal(response.status, 422);
  assert.equal(response.body.error.code, "AUCTION_INVALID");
  assert.equal(response.body.error.reason, "process_not_eligible");
  assert.deepEqual(response.body.error.items, [
    { process_id: theft, reasons: ["theft_restriction", "chain_broken"] },
    { process_id: withoutCustody, reasons: ["active_custody_required"] },
    { process_id: incomplete, reasons: ["notification_incomplete", "release_in_progress"] },
  ]);

  const accepted = await fixture.post({ process_ids: [apt], classification: "CONSERVED" });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.created_count, 1);
  assert.equal(fixture.snapshots(), 1);
  assert.equal((await fixture.lots()).total, 1);
});

test("processo não encontrado mantém o 404 antes dos motivos da massa", async (t) => {
  const fixture = await setup(t);
  const response = await fixture.post({ process_ids: [fixture.ids.theft, randomUUID()] });

  assert.equal(response.status, 404);
  assert.deepEqual(response.body, {
    error: {
      code: "AUCTION_PROCESS_NOT_FOUND",
      reason: "process_not_found",
      message: "Custody process was not found.",
    },
  });
  assert.equal((await fixture.lots()).total, 0);
});

test("validação comum e inclusão avulsa preservam o envelope anterior", async (t) => {
  const fixture = await setup(t);
  const { theft } = fixture.ids;
  const duplicate = await fixture.post({ process_ids: [theft, theft] });
  assert.deepEqual(duplicate, {
    status: 400,
    body: {
      error: {
        code: "PROCESS_IDS_INVALID",
        reason: "process_ids_duplicate",
        message: "process_ids must contain unique UUIDs.",
      },
    },
  });

  const single = await fixture.post({ process_id: theft });
  assert.deepEqual(single, {
    status: 422,
    body: {
      error: {
        code: "AUCTION_INVALID",
        reason: "process_not_eligible",
        message: `Process ${theft} is not eligible: theft_restriction, chain_broken.`,
        items: [{ process_id: theft, reasons: ["theft_restriction", "chain_broken"] }],
      },
    },
  });
  assert.equal((await fixture.lots()).total, 0);
});

test("processo com lote em outro evento mantém a recusa 409", async (t) => {
  const fixture = await setup(t);
  const other = await fixture.createEvent();
  const { apt } = fixture.ids;
  const created = await fixture.post({ process_ids: [apt], classification: "CONSERVED" }, other.id);
  assert.equal(created.status, 201);

  const conflict = await fixture.post({ process_ids: [apt] });
  assert.deepEqual(conflict, {
    status: 409,
    body: {
      error: {
        code: "AUCTION_CONFLICT",
        reason: "process_already_lotted",
        message: `Process ${apt} already has an active lot.`,
        items: [{ process_id: apt, reasons: ["already_lotted"] }],
      },
    },
  });
  assert.equal((await fixture.lots()).total, 0);
});
