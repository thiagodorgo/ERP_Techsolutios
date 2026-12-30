import { useMemo } from "react";
import { Link } from "react-router-dom";

import { DOSSIE_PARAM } from "../../../processes/dossieDeepLink";
import type { YardItem, YardsApiContext, YardSpotItem, YardSpotStatus } from "../../yards.types";
import { useYardSpotBoard } from "./useYardSpotBoard";

// B-APARENCIA-USUARIO — mapa resumido das vagas de um pátio (`patios-3opcoes.reference.html`, `miniMapa`).
// A vaga OCUPADA leva ao dossiê do veículo na página do pátio (`?dossie=`, o mesmo deep-link do OccupancyMap).
// As ações da vaga (alocar, mover, liberar, editar) ficam na página completa do pátio, como a referência anota.

const STATUS_LABEL: Readonly<Record<YardSpotStatus, string>> = { FREE: "Livre", OCCUPIED: "Ocupada", BLOCKED: "Bloqueada" };
const STATUS_CLASS: Readonly<Record<YardSpotStatus, string>> = { FREE: "livre", OCCUPIED: "ocupada", BLOCKED: "bloqueada" };

function dossieHref(yardId: string, processId: string): string {
  return `/patios/patios/${yardId}?${DOSSIE_PARAM}=${encodeURIComponent(processId)}`;
}

function spotsByArea(spots: readonly YardSpotItem[]): Map<string, YardSpotItem[]> {
  const index = new Map<string, YardSpotItem[]>();
  for (const spot of spots) {
    const list = index.get(spot.areaId) ?? [];
    list.push(spot);
    index.set(spot.areaId, list);
  }
  for (const list of index.values()) list.sort((a, b) => a.code.localeCompare(b.code, "pt-BR", { numeric: true }));
  return index;
}

export function YardSpotMiniMap({ yard, apiContext }: { readonly yard: YardItem; readonly apiContext: YardsApiContext }) {
  const { state, retry } = useYardSpotBoard(apiContext, yard.id);
  const grouped = useMemo(() => (state.status === "success" ? spotsByArea(state.spots) : new Map<string, YardSpotItem[]>()), [state]);

  return (
    <div className="pat-minimapa" role="group" aria-label={`Mapa resumido das vagas do ${yard.name}`}>
      <div className="pat-minimapa__titulo">
        <span>Vagas do pátio · clique numa ocupada para abrir o dossiê</span>
        <span className="pat-minimapa__legenda" aria-hidden="true">
          <span>
            <i className="pat-mini pat-mini--livre" /> Livre
          </span>
          <span>
            <i className="pat-mini pat-mini--ocupada" /> Ocupada
          </span>
          <span>
            <i className="pat-mini pat-mini--bloqueada" /> Bloqueada
          </span>
        </span>
      </div>
      {state.status === "loading" || state.status === "idle" ? <div className="pat-skel" style={{ height: 40 }} aria-hidden="true" /> : null}
      {state.status === "error" ? (
        <div className="pat-cell-muted">
          {state.message}{" "}
          <button type="button" className="pat-link" onClick={retry}>
            Tentar novamente
          </button>
        </div>
      ) : null}
      {state.status === "success" && state.areas.length === 0 ? <div className="pat-cell-muted">Nenhuma área cadastrada neste pátio.</div> : null}
      {state.status === "success"
        ? state.areas.map((area) => (
            <div key={area.id} className="pat-minimapa__linha">
              <span className="pat-minimapa__area" title={`${area.name} · ${area.vehicleClassLabel}`}>
                {area.name}
              </span>
              <span className="pat-minimapa__quadros">
                {(grouped.get(area.id) ?? []).length === 0 ? <span className="pat-cell-muted">sem vagas</span> : null}
                {(grouped.get(area.id) ?? []).map((spot) => {
                  const plate = spot.currentProcessId ? state.plateByProcess.get(spot.currentProcessId) : undefined;
                  const title = `${spot.code} · ${plate ?? STATUS_LABEL[spot.status]}`;
                  return spot.status === "OCCUPIED" && spot.currentProcessId ? (
                    <Link
                      key={spot.id}
                      to={dossieHref(yard.id, spot.currentProcessId)}
                      className="pat-mini pat-mini--ocupada"
                      title={title}
                      aria-label={`Vaga ${spot.code} ocupada${plate ? ` — ${plate}` : ""}, abrir o dossiê`}
                    />
                  ) : (
                    <i key={spot.id} className={`pat-mini pat-mini--${STATUS_CLASS[spot.status]}`} title={title} />
                  );
                })}
              </span>
            </div>
          ))
        : null}
    </div>
  );
}
