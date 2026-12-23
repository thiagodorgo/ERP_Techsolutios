// B-CONFIGURACOES-USUARIO (F1) — regra do apelido. O apelido só aparece no cartão da sidebar e na própria tela
// de configurações; auditoria, recibo, termo, lista e documento usam sempre o nome verdadeiro (CA-04).

export const NICKNAME_MIN_LENGTH = 2;
export const NICKNAME_MAX_LENGTH = 24;

// Letra ou número no começo; depois letra, número, espaço, hífen e apóstrofo. Fora disto cai endereço de internet,
// arroba, ponto, barra e qualquer símbolo.
const NICKNAME_SHAPE = /^[\p{L}\p{N}][\p{L}\p{N} '’-]*$/u;

// Funções do sistema e marca: ninguém se apresenta como "admin" ou "suporte". A comparação é pelo texto sem acento,
// sem maiúscula e sem espaço, e vale para quem CONTÉM o termo ("Admin Silva", "suporte2").
const IMPERSONATION_TERMS: readonly string[] = [
  "admin",
  "administrador",
  "administrator",
  "suporte",
  "support",
  "gerente",
  "gestor",
  "operador",
  "financeiro",
  "auditor",
  "sistema",
  "root",
  "techsolutions",
  "patiosul",
];

// Palavra imprópria: casa só a palavra inteira (separada por espaço ou hífen), para não barrar nome comum que
// apenas contém as mesmas letras.
const IMPROPER_WORDS: readonly string[] = [
  "merda",
  "porra",
  "caralho",
  "puta",
  "puto",
  "foda",
  "fodase",
  "fdp",
  "buceta",
  "cacete",
  "viado",
  "bosta",
  "cuzao",
  "arrombado",
  "otario",
  "babaca",
  "idiota",
  "retardado",
];

/** Tira espaço nas pontas e junta espaços repetidos. */
export function normalizeNickname(raw: string): string {
  return raw.normalize("NFC").trim().replace(/\s+/gu, " ");
}

/** Chave de comparação: sem acento, sem maiúscula e sem espaço. */
export function nicknameKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\s+/gu, "");
}

function words(value: string): string[] {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[\s'’-]+/u)
    .filter((word) => word.length > 0);
}

/**
 * `activeNames` traz o nome e o apelido de cada OUTRA pessoa ativa da organização (quem pergunta já saiu da lista).
 * Responde só sim ou não: quem chama devolve "Escolha outro apelido", sem dizer de quem é o apelido repetido.
 */
export function isNicknameAllowed(nickname: string, activeNames: readonly string[]): boolean {
  const normalized = normalizeNickname(nickname);
  if (normalized.length < NICKNAME_MIN_LENGTH || normalized.length > NICKNAME_MAX_LENGTH) return false;
  if (!NICKNAME_SHAPE.test(normalized)) return false;

  const key = nicknameKey(normalized);
  if (IMPERSONATION_TERMS.some((term) => key.includes(term))) return false;
  if (words(normalized).some((word) => IMPROPER_WORDS.includes(word))) return false;

  const matchesAnotherPerson = activeNames.some((other) => nicknameKey(other) === key);
  if (matchesAnotherPerson) return false;
  return true;
}
