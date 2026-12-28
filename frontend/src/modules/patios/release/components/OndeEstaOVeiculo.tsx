import { useEffect, useRef, useState, type CSSProperties } from "react";

import { Alert, Button, Select } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { getYardOccupancy } from "../../yards/yards.service";
import type { YardSpotItem } from "../../yards/yards.types";
import type { ReleaseApiContext, ReversalVehicleLocation } from "../release.types";

// B-LEG-M03-08c — quitação errada descoberta depois da saída: quem estorna diz onde o veículo está (decisão do dono de
// 22/12). Nenhuma opção vem marcada, porque cada uma faz uma coisa diferente. A vaga vem do pátio do processo: o servidor
// recusa vaga de outro pátio, e quem decide se ela segue livre é ele.
const OPTIONS: readonly { readonly value: ReversalVehicleLocation; readonly label: string; readonly effect: string }[] = [
  { value: "IN_YARD", label: "Ainda está no pátio", effect: "A saída também é desfeita, e o veículo volta para uma vaga." },
  { value: "OUTSIDE", label: "Já foi embora", effect: "O valor é devolvido e o débito fica em aberto." },
];
const oneColumn: CSSProperties = { gridTemplateColumns: "minmax(0, 1fr)" };
const optionText: CSSProperties = { display: "grid", gap: "var(--space-2)", minWidth: 0 };
const effectText: CSSProperties = { fontWeight: 400 };
const touchable: CSSProperties = { minHeight: 44 };

export type FreeSpots =
  | { readonly status: "idle" | "loading" | "error" | "forbidden" | "no_yard" }
  | { readonly status: "ready"; readonly items: readonly YardSpotItem[] };

/** As vagas livres do pátio, lidas só quando a escolha precisa delas. */
export function useFreeSpots(context: ReleaseApiContext, yardId: string | null, wanted: boolean): { readonly spots: FreeSpots; readonly reload: () => void } {
  const [spots, setSpots] = useState<FreeSpots>({ status: "idle" });
  const [round, setRound] = useState(0);
  // O contexto da tela pode nascer de novo a cada desenho; ele não é motivo para ler de novo.
  const contextRef = useRef(context);
  contextRef.current = context;
  useEffect(() => {
    if (!wanted) return;
    if (!yardId) return setSpots({ status: "no_yard" });
    let current = true;
    setSpots({ status: "loading" });
    getYardOccupancy(contextRef.current, yardId).then(
      (occupancy) => {
        if (current) setSpots({ status: "ready", items: occupancy.items.filter((spot) => spot.status === "FREE") }); // FREE_SPOTS_ONLY
      },
      (error: unknown) => {
        if (current) setSpots({ status: error instanceof ApiError && (error.status === 401 || error.status === 403) ? "forbidden" : "error" });
      },
    );
    return () => {
      current = false;
    };
  }, [round, wanted, yardId]);
  return { spots, reload: () => setRound((value) => value + 1) };
}

export function OndeEstaOVeiculo({
  location,
  spotId,
  spots,
  disabled,
  missingLocation,
  missingSpot,
  onLocation,
  onSpot,
  onReloadSpots,
}: {
  readonly location: ReversalVehicleLocation | null;
  readonly spotId: string;
  readonly spots: FreeSpots;
  readonly disabled: boolean;
  readonly missingLocation: boolean;
  readonly missingSpot: boolean;
  readonly onLocation: (location: ReversalVehicleLocation) => void;
  readonly onSpot: (spotId: string) => void;
  readonly onReloadSpots: () => void;
}) {
  const items = spots.status === "ready" ? spots.items : [];
  return (
    <>
      <h3 id="estorno-local">Onde está o veículo? *</h3>
      <div className="quitacao__meios" style={oneColumn} role="radiogroup" aria-labelledby="estorno-local" aria-required="true" aria-invalid={missingLocation}>
        {OPTIONS.map(({ value, label, effect }, index) => (
          <label key={value} className="quitacao__meio">
            <input type="radio" name="local" value={value} checked={location === value} disabled={disabled} data-foco={index === 0 ? "" : undefined} onChange={() => onLocation(value)} />
            <span style={optionText}>
              <strong>{label}</strong>
              <span className="quitacao__ajuda" style={effectText}>{effect}</span>
            </span>
          </label>
        ))}
      </div>
      {missingLocation ? <p className="quitacao__erro" role="alert">Escolha onde o veículo está.</p> : null}
      {location === "IN_YARD" ? (
        <>
          {spots.status === "forbidden" ? (
            <Alert title="Vagas não disponíveis para você" tone="warning">O seu perfil não pode ver as vagas deste pátio. Peça a quem administra o pátio para fazer este estorno.</Alert>
          ) : spots.status === "no_yard" ? (
            <Alert title="Vaga não disponível" tone="warning">Este processo está sem pátio registrado, e a saída não pode ser desfeita por aqui.</Alert>
          ) : spots.status === "error" ? (
            <div role="alert">
              <Alert title="Não foi possível ler as vagas" tone="warning">
                <Button type="button" size="sm" variant="secondary" onClick={onReloadSpots}>Tentar de novo</Button>
              </Alert>
            </div>
          ) : (
            <Select label="Vaga em que o veículo está *" value={spotId} style={touchable} disabled={disabled || items.length === 0} required aria-invalid={missingSpot} onChange={(event) => onSpot(event.target.value)}>
              <option value="">{spots.status === "ready" ? "Selecione a vaga…" : "Carregando vagas…"}</option>
              {items.map((spot) => (
                <option key={spot.id} value={spot.id}>{`${spot.code} · ${spot.vehicleClassLabel}${spot.covered ? " · Coberta" : ""}`}</option>
              ))}
            </Select>
          )}
          {spots.status === "ready" && items.length === 0 ? (
            <p className="quitacao__ajuda" role="status">
              Nenhuma vaga livre neste pátio. Libere uma vaga e atualize.{" "}
              <Button type="button" size="sm" variant="secondary" onClick={onReloadSpots}>Atualizar vagas</Button>
            </p>
          ) : null}
          {missingSpot && items.length > 0 ? <p className="quitacao__erro" role="alert">Escolha a vaga em que o veículo está.</p> : null}
        </>
      ) : null}
    </>
  );
}
