const expected = ["crlv", "guia_recolhimento"] as const;
export type ReceptionDocumentType = (typeof expected)[number];

export function receptionDocuments(
  paper: readonly ReceptionDocumentType[],
  liveAttachments: readonly string[],
) {
  const present = new Set([...paper, ...liveAttachments]);
  const items = expected.map((type) => ({ type, present: present.has(type) }));
  const missing = items.filter((item) => !item.present).map((item) => item.type);
  return { items, missing, missingCount: missing.length };
}
