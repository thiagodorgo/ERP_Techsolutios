import type { Party } from "./party.types.js";
export function toPartyDto(p:Party,personal:boolean){return {id:p.id,kind:p.kind,displayName:personal?p.displayName:maskName(p.displayName),tradeName:personal?p.tradeName??null:maskName(p.tradeName),documentType:p.documentType,document:personal?p.documentKey??null:maskDocument(p.documentKey),documentCountry:p.documentCountry??null,identityConfidence:p.identityConfidence,isActive:p.isActive,notes:personal?p.notes??null:null,documents:p.documents.map(d=>({id:d.id,type:d.type,value:personal?d.value:maskDocument(d.value),issuer:personal?d.issuer??null:null,source:d.source,validFrom:d.validFrom?.toISOString()??null,validTo:d.validTo?.toISOString()??null})),contacts:p.contacts.map(c=>({id:c.id,kind:c.kind,source:c.source,street:personal?c.street??null:maskText(c.street),number:personal?c.number??null:null,complement:personal?c.complement??null:null,neighborhood:personal?c.neighborhood??null:null,city:personal?c.city??null:maskText(c.city),state:c.state??null,postalCode:personal?c.postalCode??null:maskDocument(c.postalCode),ibgeCode:personal?c.ibgeCode??null:null,phone:personal?c.phone??null:maskDocument(c.phone),email:personal?c.email??null:maskEmail(c.email),validFrom:c.validFrom.toISOString(),validTo:c.validTo?.toISOString()??null,isCurrent:c.isCurrent})),kinds:p.kinds,createdAt:p.createdAt.toISOString(),updatedAt:p.updatedAt.toISOString()};}
export function maskName(v:string|undefined){if(!v)return null;return v.split(/\s+/).filter(Boolean).map(x=>`${x[0]?.toUpperCase()??""}.`).join(" ");}
export function maskDocument(value: string | null | undefined): string | null {
  if (!value) return null;
  const characters = Array.from(value);
  if (characters.length <= 3) return "*".repeat(characters.length);
  return `${"*".repeat(characters.length - 3)}${characters.slice(-3).join("")}`;
}
export function maskText(v:string|undefined){return v?`${v[0]?.toUpperCase()??""}.`:null;}
export function maskEmail(v:string|undefined){if(!v)return null;const [,domain]=v.split("@");return domain?`***@${domain}`:"***";}
