import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { CepAddressFields } from "../src/components/patterns/CepAddressFields";

test("endereço padrão permite completar número e complemento", () => {
  const html = renderToString(<CepAddressFields />);
  assert.match(html, /id="address-numero"/);
  assert.match(html, />Número</);
  assert.match(html, /id="address-complemento"/);
});
