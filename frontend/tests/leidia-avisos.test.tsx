import assert from "node:assert/strict";
import test from "node:test";
import { auctionActionErrorMessage } from "../src/modules/patios/auction/auction.adapter.js";

test("recusa por falta de aviso em portugues", () => {
  assert.equal(auctionActionErrorMessage("owner_notice_missing", 409), "Falta o aviso ao proprietário.");
  assert.match(auctionActionErrorMessage("recycling_term_not_reached", 409), /60 dias desde a entrada/);
});
