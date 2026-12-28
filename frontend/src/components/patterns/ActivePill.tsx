import { StatusPill } from "./StatusPill";

// Pílula de situação "ligado/desligado" dos cadastros. Nasceu das três cópias iguais (Clientes, Etiquetas e Pontos de
// interesse); o rótulo vem de quem chama.
export function ActivePill({ active, label }: { readonly active: boolean; readonly label: string }) {
  return active ? (
    <StatusPill sm label={label} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
  ) : (
    <StatusPill sm label={label} bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
  );
}
