// B-CADASTROS F25 — a OS de veículo nasce com placa. Quando o cadastro do serviço não diz se é de veículo, a tela
// pergunta (sem resposta marcada); quando diz, não pergunta. O servidor é quem valida a placa.

export type VehicleAnswer = "" | "yes" | "no";

export const VEHICLE_QUESTION = "É um serviço de veículo? *";
export const VEHICLE_OPTIONS = [
  { value: "yes", label: "Sim" },
  { value: "no", label: "Não" },
] as const;
export const VEHICLE_ANSWER_REQUIRED = "Responda se é um serviço de veículo.";
export const VEHICLE_PLATE_REQUIRED = "Informe a placa do veículo.";
export const VEHICLE_PLATE_INVALID = "Informe uma placa válida, como ABC1234 ou ABC1D23.";

/** `declared` é o que o cadastro do serviço (ou a OS de origem) já diz; sem isso vale a resposta. */
export function resolveIsVehicle(declared: boolean | null | undefined, answer: VehicleAnswer): boolean | undefined {
  if (typeof declared === "boolean") return declared;
  return answer === "" ? undefined : answer === "yes";
}

export function vehicleFormError(isVehicle: boolean | undefined, plate: string): string | null {
  if (isVehicle === undefined) return VEHICLE_ANSWER_REQUIRED;
  if (isVehicle && !plate.trim()) return VEHICLE_PLATE_REQUIRED;
  return null;
}

/** O que vai no pedido: a resposta só quando a tela perguntou; a placa só em serviço de veículo. */
export function vehiclePayload(input: { readonly declared: boolean | null | undefined; readonly answer: VehicleAnswer; readonly plate: string }): { is_vehicle?: boolean; plate?: string } {
  const isVehicle = resolveIsVehicle(input.declared, input.answer);
  const plate = input.plate.trim().toUpperCase();
  return {
    ...(typeof input.declared !== "boolean" && isVehicle !== undefined ? { is_vehicle: isVehicle } : {}),
    ...(isVehicle && plate ? { plate } : {}),
  };
}

/** Recusas do servidor sobre veículo, em português de negócio. */
export function vehicleRefusalMessage(reason: string | undefined): string | undefined {
  if (reason === "plate_required") return VEHICLE_PLATE_INVALID;
  if (reason === "work_order_vehicle_flag_required") return VEHICLE_ANSWER_REQUIRED;
  return undefined;
}
