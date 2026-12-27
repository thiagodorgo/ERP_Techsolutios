import type { M01ProjectionStep } from "./m01-projection.js";

/**
 * B-LEG-M14-10 · F10-ORDEM · classificador puro dos vínculos da 2ª passada (C-42).
 *
 * Cada vínculo de ficha recebe UM destino explícito, na ordem de entrada:
 * - **ligada**: o projetor pediu processo e o de-para da passada resolve o ID;
 * - **contada com motivo**: ficha sem veículo no antigo (apresentar/autorizados),
 *   veículo inexistente no plano do M01, excluído, ou veículo em espera — a espera
 *   vem do passo `hold` do projetor (pátio sem perfil, origem sem par etc.) ou da
 *   pendência aberta do lote quando o passo pedia processo e o de-para não tem ID;
 * - **sem processo por engano**: o passo pedia processo, o de-para não tem ID e NÃO
 *   há pendência do lote para aquele veículo — único caso que interrompe a carga
 *   (`legacy_m08_process_missing`). Pendência de outro veículo não fecha a falta.
 *
 * CA-47: o erro e os destinos contados levam só código e motivo classificado;
 * nenhuma chave antiga, nome ou documento aparece aqui (o retrato fica com o
 * chamador, que grava os papéis em etapa própria).
 *
 * Função pura: não lê banco nem cria registro. O executor e a gravação dos papéis
 * continuam nas etapas definidas pelo plano; as entradas chegam já particionadas
 * pelo chamador (mesma empresa, mesma passada).
 */

/** Vínculo de ficha produzido pelo chamador (tabela, papel e retrato ficam lá). */
export type M08ProcessPartyLink = {
  /** Chave do veículo na coluna própria da tabela da ficha; `null` quando o antigo não liga a ficha a um veículo. */
  readonly vehicleKey: string | null;
};

export type M08ProcessPartyLinkDestiny =
  | { readonly kind: "linked"; readonly processId: string }
  | { readonly kind: "counted"; readonly reason: string };

/**
 * @param links vínculos por ficha, já particionados pelo chamador; um destino por vínculo, na ordem de entrada.
 * @param steps resultado REAL de `planM01Projection` sobre as mesmas linhas e de-paras (domínio `M01ProjectionStep`).
 * @param openIssues pendências abertas do lote: chave do veículo → motivo classificado da espera.
 * @param processIds de-para da passada: `sourceKey` do veículo (M01) → ID do processo criado.
 */
export function planProcessPartyLinks(
  links: readonly M08ProcessPartyLink[],
  steps: readonly M01ProjectionStep[],
  openIssues: ReadonlyMap<string, string>,
  processIds: ReadonlyMap<string, string>,
): readonly M08ProcessPartyLinkDestiny[] {
  const stepByVehicleKey = new Map<string, M01ProjectionStep>();
  for (const step of steps) stepByVehicleKey.set(step.sourceKey, step);
  return links.map((link): M08ProcessPartyLinkDestiny => {
    if (link.vehicleKey === null) return { kind: "counted", reason: "sem_veiculo" };
    const step = stepByVehicleKey.get(link.vehicleKey);
    if (step === undefined) return { kind: "counted", reason: "veiculo_inexistente" };
    const processId = step.kind === "process" ? processIds.get(step.sourceKey) : undefined;
    if (processId !== undefined) return { kind: "linked", processId };
    if (step.kind === "process" && !openIssues.has(link.vehicleKey)) throw new Error("legacy_m08_process_missing");
    if (step.kind === "excluded") return { kind: "counted", reason: "excluido" };
    if (step.kind === "hold") return { kind: "counted", reason: step.reason };
    // Passo de processo sem ID no de-para, explicado por pendência do lote: espera com o motivo dela.
    return { kind: "counted", reason: openIssues.get(link.vehicleKey)! };
  });
}
