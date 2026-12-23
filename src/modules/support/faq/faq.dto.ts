import type { FaqItem, ListFaqResult } from "./faq.types.js";

// Allowlist explícita do payload (B-LEG-M12-10): o FAQ é texto simples e NUNCA expõe
// token/path/bucket/storage key/base64/tenant_id externo. Cada chave aqui é a única que sai.
export function toFaqDto(item: FaqItem) {
  return {
    id: item.id,
    topic: item.topic,
    subject: item.subject,
    answer: item.answer,
    isGlobal: item.tenantId === null,
    isActive: item.isActive,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toFaqListDto(result: ListFaqResult) {
  return {
    items: result.items.map(toFaqDto),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}
