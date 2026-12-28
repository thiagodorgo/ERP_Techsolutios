import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppearanceSection } from "../src/modules/account/components/AppearanceSection";

test("T-F6-TEXTO: aparência mostra o tamanho salvo", () => {
  const render = (textSize: "default" | "large") => renderToStaticMarkup(<AppearanceSection
    scheme="grafite" sidebarStart="open" textSize={textSize} onSchemeChange={() => {}}
    onSidebarStartChange={() => {}} onTextSizeChange={() => {}} />);
  assert.match(render("default"), /aria-checked="true" tabindex="0">Padrão/);
  assert.match(render("large"), /aria-checked="true" tabindex="0">Maior/);
});
