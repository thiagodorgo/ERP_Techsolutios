/**
 * F15: serviço só nasce com categoria, tipo, modo de cobrança e a resposta "é serviço de veículo?".
 * Completa o corpo do teste com valores neutros; o que o teste escreveu vence sempre.
 */
export function exigenciasDoServico<T extends Record<string, unknown>>(body: T): Record<string, unknown> & T {
  const temPreco = (body.base_price ?? body.basePrice) !== undefined;
  return { category: "other", service_type: "other", pricing_mode: temPreco ? "fixed" : "on_estimate", is_vehicle_service: false, ...body };
}
