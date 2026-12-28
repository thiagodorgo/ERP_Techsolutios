{{flutter_js}}
{{flutter_build_config}}

const base = document.baseURI;

// O Flutter cria editores e formulários auxiliares conforme o foco muda.
// O Chromium pode gravar seus valores no arquivo de restauração da sessão.
const formControls = "form, input, textarea, select";

function disableAutocomplete(element) {
  if (element.matches(formControls) && element.getAttribute("autocomplete") !== "off") {
    element.setAttribute("autocomplete", "off");
  }
}

document.querySelectorAll(formControls).forEach(disableAutocomplete);
new MutationObserver((changes) => {
  for (const change of changes) {
    if (change.type === "attributes") {
      disableAutocomplete(change.target);
    }
    for (const node of change.addedNodes) {
      if (!(node instanceof Element)) continue;
      disableAutocomplete(node);
      node.querySelectorAll(formControls).forEach(disableAutocomplete);
    }
  }
}).observe(document.body, {
  subtree: true,
  childList: true,
  attributeFilter: ["autocomplete"],
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register(new URL("sw.js", base), {
    updateViaCache: "none",
  }).catch((error) => {
    console.warn("Não foi possível preparar a área da autoridade para abrir sem rede.", error);
  });
}

_flutter.loader.load({
  config: {
    canvasKitBaseUrl: new URL("canvaskit/", base).href,
    canvasKitVariant: "full",
    fontFallbackBaseUrl: new URL("fonts/", base).href,
  },
});
