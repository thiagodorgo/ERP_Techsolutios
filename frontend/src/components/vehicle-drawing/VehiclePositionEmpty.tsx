import { createContext, useContext, type ReactNode } from "react";

import { vehicleDrawingUrl, type VehicleDrawingSide } from "./vehicle-drawing";

// O tipo do veículo da ficha, posto uma vez por quem abre a ficha. `null` = ainda lendo o tipo: o lugar do desenho fica
// reservado, para o carro não aparecer e virar moto em seguida.
const VehicleDrawingContext = createContext<string | null>("sedan");
export const VehicleDrawingProvider = VehicleDrawingContext.Provider;

/** Só o desenho, sobre fundo claro. `alt` vazio quando o texto ao lado já diz a posição e que não há foto. */
export function VehicleDrawing({ side, alt = "" }: { readonly side: VehicleDrawingSide; readonly alt?: string }) {
  const vehicleType = useContext(VehicleDrawingContext);
  return (
    <span className="vehicle-empty__drawing">
      {vehicleType ? <img src={vehicleDrawingUrl(vehicleType, side)} alt={alt} loading="lazy" draggable={false} /> : null}
    </span>
  );
}

/**
 * Lugar de uma posição de foto do veículo que não tem foto para mostrar: o desenho do app daquela posição, a legenda e o
 * motivo ("Sem foto"). Sem desenho no app (`side` nulo), só a legenda e o motivo: nem moldura, nem ícone. Nunca é botão.
 */
export function VehiclePositionEmpty({
  side,
  label,
  status = "Sem foto",
  showLabel = true,
  size = "md",
  children,
}: {
  readonly side: VehicleDrawingSide | null;
  readonly label: string;
  readonly status?: string;
  readonly showLabel?: boolean;
  readonly size?: "sm" | "md" | "fill";
  readonly children?: ReactNode;
}) {
  return (
    <span className={`vehicle-empty vehicle-empty--${size}${side ? "" : " vehicle-empty--plain"}`}>
      {side ? <VehicleDrawing side={side} alt={`Desenho ilustrativo, não é foto: ${label}`} /> : null}
      {showLabel ? <span className="vehicle-empty__label">{label}</span> : null}
      <span className="vehicle-empty__status">{status}</span>
      {children}
    </span>
  );
}
