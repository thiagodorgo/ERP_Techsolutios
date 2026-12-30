import { Chip } from "../../../components/ui";
import { formatDateTime } from "../../patios/processes/processes.adapter";
import type { CollectionJustification } from "../checklist-collection";

// O servidor entrega só o identificador de quem justificou, nunca o nome: a tela não mostra código.
export const AUTHOR_UNAVAILABLE = "autor não informado";

/** Selo "Feita pela web": motivo, autor e data. */
export function WebCollectionSeal({ justification }: { readonly justification: CollectionJustification }) {
  return (
    <span style={{ display: "flex", flexDirection: "column", gap: 2, alignItems: "flex-start" }}>
      <Chip tone="warning">Feita pela web</Chip>
      <small style={{ fontSize: 11, color: "var(--tela-texto-3)", overflowWrap: "anywhere" }}>{`Motivo: ${justification.reason}`}</small>
      <small style={{ fontSize: 11, color: "var(--tela-texto-3)" }}>{`Registrada em ${formatDateTime(justification.justifiedAt)} · ${AUTHOR_UNAVAILABLE}`}</small>
    </span>
  );
}
