import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import { collectPortalRouteCensus } from "../scripts/owner-portal-route-census.mjs";
import { createOwnerPortalRouter } from "../src/modules/owner-portal/owner-portal.routes.js";
import { instalarRegistroDeCaminhos } from "./helpers/route-walk.js";

test("o censo do portal distingue rotas padrão e rotas condicionadas ao portão de pagamento", () => {
  instalarRegistroDeCaminhos();
  const unopened = async () => { throw new Error("O censo só enumera rotas"); };
  const off = express();
  const on = express();
  off.use("/portal/v1/owner", createOwnerPortalRouter(unopened, null));
  on.use("/portal/v1/owner", createOwnerPortalRouter(unopened, {
    tenantId: "sintetico", sessionSecret: "sintetico", logSecret: "sintetico",
    resolvePayments: unopened, resolveAudit: unopened,
  }));
  const base = collectPortalRouteCensus(off);
  const routes = collectPortalRouteCensus(on);
  assert.deepEqual(base.filter(route => !routes.includes(route)), []);
  assert.deepEqual(routes.filter(route => !base.includes(route)), [
    "GET /portal/v1/owner/payment-intent",
    "GET /portal/v1/owner/payment-projection",
    "POST /portal/v1/owner/payment-intent",
    "POST /portal/v1/owner/payment-intent/checkout",
    "POST /portal/v1/owner/payment-intent/checkout-handoff",
    "POST /portal/v1/owner/payment-intent/requery",
    "POST /portal/v1/owner/qr-session",
  ]);
});
