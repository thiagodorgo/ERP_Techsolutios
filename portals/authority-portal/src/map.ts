import { Map as MapLibre, Marker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import { loadPortalMapStyle } from "./map-style.js";

// Só é baixado quando o Início abre com a chave de mapa configurada.
export type PortalMap = {
  readonly show: (position: { readonly latitude: number; readonly longitude: number }) => void;
  readonly remove: () => void;
};

const ZOOM = 16;

export async function openMap(
  container: HTMLElement,
  position: { readonly latitude: number; readonly longitude: number },
  config: { readonly key: string; readonly region: string },
): Promise<PortalMap> {
  const style = await loadPortalMapStyle(config.key, config.region);
  const center: [number, number] = [position.longitude, position.latitude];
  const map = new MapLibre({
    container, style, center, zoom: ZOOM,
    dragRotate: false, pitchWithRotate: false, attributionControl: { compact: true },
    locale: { "Map.Title": "Mapa com a posição do aparelho", "AttributionControl.ToggleAttribution": "Mostrar os créditos do mapa" },
  });
  map.touchZoomRotate.disableRotation();
  const dot = document.createElement("span");
  dot.className = "ini-ponto";
  const marker = new Marker({ element: dot }).setLngLat(center).addTo(map);
  return {
    show: (next) => {
      const target: [number, number] = [next.longitude, next.latitude];
      marker.setLngLat(target);
      map.easeTo({ center: target, zoom: ZOOM });
    },
    remove: () => map.remove(),
  };
}
