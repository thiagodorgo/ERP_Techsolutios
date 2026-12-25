import { PartyError } from "./party.types.js";

type Raw = Record<string, unknown>;
function fail(field: string, message: string): never { throw new PartyError(400, "PARTY_VALIDATION_ERROR", field, message); }
export function required(value: unknown, field: string): string { if (typeof value !== "string" || !value.trim()) return fail(field, `${field} is required.`); return value.trim(); }
export function optional(value: unknown, field: string): string | undefined { if (value === undefined || value === null || value === "") return undefined; if (typeof value !== "string") return fail(field, `${field} must be a string.`); return value.trim(); }
export function uuid(value: string, field: string): string { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) fail(field, `${field} must be a UUID.`); return value; }
export function partyKind(value: unknown): "PERSON" | "COMPANY" { if (value !== "PERSON" && value !== "COMPANY") return fail("kind", "kind must be PERSON or COMPANY."); return value; }
export function document(typeValue: unknown, keyValue: unknown): { type: "CPF" | "CNPJ" | "FOREIGN" | "NONE"; key?: string } {
  const type = typeValue ?? "NONE";
  if (!["CPF", "CNPJ", "FOREIGN", "NONE"].includes(String(type))) fail("document_type", "document_type is invalid.");
  if (type === "NONE") { if (keyValue !== undefined && keyValue !== null && keyValue !== "") fail("document", "document must be empty for NONE."); return { type: "NONE" }; }
  const key = required(keyValue, "document");
  if (!/^[0-9]+$/.test(key)) fail("document", "document must contain digits only.");
  if (type === "CPF" && !isValidCpf(key)) fail("document", "CPF is invalid.");
  if (type === "CNPJ" && !isValidCnpj(key)) fail("document", "CNPJ is invalid.");
  return { type: type as "CPF" | "CNPJ" | "FOREIGN", key };
}
export function contacts(value: unknown): Raw[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return fail("contacts", "contacts must be an array.");
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(`contacts.${index}`, "contact must be an object.");
    const raw = entry as Raw; const kind = required(raw.kind, `contacts.${index}.kind`); const source = required(raw.source, `contacts.${index}.source`);
    if (!["ADDRESS", "PHONE", "EMAIL"].includes(kind)) fail(`contacts.${index}.kind`, "contact kind is invalid.");
    if (kind === "ADDRESS") { required(raw.street, `contacts.${index}.street`); required(raw.city, `contacts.${index}.city`); const state = required(raw.state, `contacts.${index}.state`); if (!/^[A-Z]{2}$/.test(state)) fail(`contacts.${index}.state`, "state must have two uppercase letters."); const postal = optional(raw.postal_code ?? raw.postalCode, `contacts.${index}.postal_code`); if (postal && !/^[0-9]{8}$/.test(postal)) fail(`contacts.${index}.postal_code`, "postal_code must contain 8 digits."); }
    if (kind === "PHONE") required(raw.phone, `contacts.${index}.phone`);
    if (kind === "EMAIL" && !/^\S+@\S+\.\S+$/.test(required(raw.email, `contacts.${index}.email`))) fail(`contacts.${index}.email`, "email is invalid.");
    return { ...raw, kind, source };
  });
}
// B-CADASTROS-COMPLETOS (F12) — pessoa nova só nasce com documento (ou o motivo escrito da falta) e um contato.
export function assertNewPersonComplete(documentType: string, contactsValue: readonly Raw[], absenceReason: string | undefined): void {
  if (documentType === "NONE" && !absenceReason) throw new PartyError(422, "PARTY_VALIDATION_ERROR", "document_absence_reason", "Informe o documento ou escreva por que ele falta.");
  if (!contactsValue.some((entry) => entry.kind === "PHONE" || entry.kind === "EMAIL")) throw new PartyError(422, "PARTY_VALIDATION_ERROR", "party_contact_required", "Informe um telefone ou um e-mail.");
}
export function assertNotifiableAddress(contactsValue: readonly Raw[]): void {
  const complete = contactsValue.some((entry) => entry.kind === "ADDRESS" && /^[0-9]{8}$/.test(String(entry.postal_code ?? entry.postalCode ?? "")) && /^[0-9]{7}$/.test(String(entry.ibge_code ?? entry.ibgeCode ?? "")));
  if (!complete) throw new PartyError(422, "PARTY_VALIDATION_ERROR", "party_address_required", "O proprietário precisa de endereço completo com CEP.");
}
export function arrays(value: unknown, field: string): Raw[] { if (value === undefined) return []; if (!Array.isArray(value)) return fail(field, `${field} must be an array.`); return value.map((v, i) => { if (!v || typeof v !== "object" || Array.isArray(v)) return fail(`${field}.${i}`, `${field} item must be an object.`); return v as Raw; }); }
export function strings(value: unknown, field: string): string[] { if (value === undefined) return []; if (!Array.isArray(value)) return fail(field, `${field} must be an array.`); return [...new Set(value.map((v, i) => required(v, `${field}.${i}`)))]; }
export function bool(value: unknown, field: string): boolean | undefined { if (value === undefined) return undefined; if (typeof value !== "boolean") return fail(field, `${field} must be boolean.`); return value; }
export function isValidCpf(value: string): boolean { if (!/^\d{11}$/.test(value) || /^(\d)\1+$/.test(value)) return false; return checkDigits(value, 9, 10) && checkDigits(value, 10, 11); }
function checkDigits(value: string, length: number, weight: number): boolean { let sum=0; for(let i=0;i<length;i++) sum += Number(value[i])*(weight-i); const rest=(sum*10)%11; return Number(value[length]) === (rest===10?0:rest); }
export function isValidCnpj(value: string): boolean { if (!/^\d{14}$/.test(value) || /^(\d)\1+$/.test(value)) return false; return cnpjDigit(value, 12) === Number(value[12]) && cnpjDigit(value, 13) === Number(value[13]); }
function cnpjDigit(value: string, length: number): number { const weights=length===12?[5,4,3,2,9,8,7,6,5,4,3,2]:[6,5,4,3,2,9,8,7,6,5,4,3,2]; const sum=weights.reduce((total,w,i)=>total+Number(value[i])*w,0); const rest=sum%11; return rest<2?0:11-rest; }
