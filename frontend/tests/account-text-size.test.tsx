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

// T-F6-TEXTO: consumo autenticado e troca de sessão permanecem na bateria desta fatia.

import { TextSizeFrame } from "../src/modules/account/text-size-frame";

test("T-F6-TEXTO: o quadro autenticado volta ao padrão ao trocar preferência", () => {
  const render = (textSize: "default" | "large") => renderToStaticMarkup(<TextSizeFrame textSize={textSize}><p>Conteúdo</p></TextSizeFrame>);
  assert.match(render("large"), /zoom:1\.15/);
  assert.doesNotMatch(render("default"), /zoom:/);
  assert.match(render("large"), /Conteúdo/);
});
