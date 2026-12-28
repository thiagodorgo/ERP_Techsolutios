{{flutter_js}}
{{flutter_build_config}}

const base = document.baseURI;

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
