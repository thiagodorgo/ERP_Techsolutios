import assert from "node:assert/strict";
import test from "node:test";
import { authorityPasswordWork, PasswordWorkBusy, PasswordWorkPool, passwordWork, sendPasswordWorkBusy } from "../src/infra/http/password-work.js";
import { hashPassword as hashAuthority, verifyPassword as verifyAuthority } from "../src/modules/authority/authority-password.js";
import { hashPassword as hashErp, verifyPassword as verifyErp } from "../src/modules/auth/services/password.service.js";
import type { Response } from "express";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("D01-CAP-4 each password format is bounded and remains interoperable", async () => {
  const held = deferred();
  const jobs = [
    ...Array.from({ length: 8 }, () => authorityPasswordWork.run(() => held.promise)),
    ...Array.from({ length: 62 }, () => passwordWork.run(() => held.promise)),
  ];
  try {
    await assert.rejects(hashAuthority("fixture-password"), PasswordWorkBusy);
    await assert.rejects(hashErp("fixture-password"), PasswordWorkBusy);
  } finally {
    held.resolve();
    await Promise.all(jobs);
  }
  const authority = await hashAuthority("fixture-password", { N: 1024, r: 8, p: 1, keylen: 32 });
  assert.equal(await verifyAuthority("fixture-password", authority), true);
  const erp = await hashErp("fixture-password");
  assert.equal(await verifyErp("fixture-password", erp.password_hash), true);
});

test("K01-CAP-6 capacity spent on the portal never refuses an ERP password", async () => {
  const held = deferred();
  const jobs = Array.from({ length: 8 }, () => authorityPasswordWork.run(() => held.promise));
  try {
    const hash = await hashErp("fixture-password");
    assert.equal(await verifyErp("fixture-password", hash.password_hash), true);
  } finally {
    held.resolve();
    await Promise.all(jobs);
  }
});

test("K01-CAP-7 forty people signing in to the ERP together are all served", async () => {
  const hash = (await hashErp("fixture-password")).password_hash;
  const answers = await Promise.all(Array.from({ length: 40 }, () => verifyErp("fixture-password", hash)));
  assert.equal(answers.every(Boolean), true);
});

test("D01-CAP-1 bounded admission transfers slots and recovers after work failure", async () => {
  const pool = new PasswordWorkPool(1, 1);
  const first = deferred();
  const events: string[] = [];
  const running = pool.run(() => first.promise);
  const queued = pool.run(async () => { events.push("queued"); throw new Error("fixture"); });
  const failure = assert.rejects(queued, /fixture/);
  await assert.rejects(pool.run(async () => { events.push("overflow"); }), PasswordWorkBusy);
  assert.deepEqual(events, []);
  first.resolve();
  await running;
  await failure;
  assert.deepEqual(events, ["queued"]);
  assert.equal(await pool.run(async () => 42), 42);
});

test("D01-CAP-2 expired waiting work never starts and capacity remains usable", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pool = new PasswordWorkPool(1, 1, 20);
  const first = deferred();
  const running = pool.run(() => first.promise);
  let started = false;
  const queued = pool.run(async () => { started = true; });
  const expired = assert.rejects(queued, PasswordWorkBusy);
  t.mock.timers.tick(21);
  await expired;
  first.resolve();
  await running;
  assert.equal(started, false);
  assert.equal(await pool.run(async () => "ok"), "ok");
});

test("D01-CAP-3 capacity has a retryable HTTP response without exception details", () => {
  const result: { status?: number; body?: unknown; retry?: unknown } = {};
  const response = {
    setHeader(_key: string, value: unknown) { result.retry = value; },
    status(status: number) { result.status = status; return this; },
    json(body: unknown) { result.body = body; return this; },
  } as Response;
  assert.equal(sendPasswordWorkBusy(response, new PasswordWorkBusy()), true);
  assert.equal(result.status, 503);
  assert.equal(result.retry, "2");
  assert.deepEqual(result.body, { error: { code: "SERVICE_UNAVAILABLE", reason: "password_processing_busy", message: "Tente novamente em instantes." } });
  assert.equal(sendPasswordWorkBusy(response, new Error("private")), false);
});

test("D01-CAP-5 deadline is enforced even before the delayed timer callback runs", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const pool = new PasswordWorkPool(1, 1, 20);
  const held = deferred();
  const running = pool.run(() => held.promise);
  let started = false;
  const waiting = pool.run(async () => { started = true; });
  const result = waiting.then(() => "started", (error) => error);
  t.mock.timers.setTime(21);
  held.resolve();
  await running;
  assert.ok(await result instanceof PasswordWorkBusy);
  assert.equal(started, false);
  assert.equal(await pool.run(async () => "available"), "available");
});
