const REDACTED = "[REDACTED]";
const CARD_FIELD = /^(?:card|cartao|creditcard|debitcard|paymentcard|cardnumber|numerocartao|pan|cvv(?:2)?|cvc(?:2)?|cvn|cid|securitycode|codigoseguranca|codigodeseguranca|verificationvalue|cardverificationvalue)$/;
const CARD_LABEL = /\b(?:card(?:[ _-]*number)?|cart[aã]o|pan|cvv2?|cvc2?|security[ _-]*code|verification[ _-]*value|c[oó]digo[ _-]*(?:de[ _-]*)?seguran[cç]a)[\s"']*[:=]/i;
const PAN_SEQUENCE = /(?<!\d)\d(?:[\p{Zs}\t-]?\d){12,18}(?![\p{Zs}\t-]?\d)/gu;
const MASKED = /^\*{12}\d{4}$/;
const PAYMENT_CREDENTIAL_COLUMNS = {
  conta_corrente: new Set(["cc_json", "cc_cart_num", "cc_cart_token"]),
  plataforma: new Set(["pl_token", "pl_secretkey", "pl_tokensandbox", "pl_secretkeysandbox"]),
  plataforma_pessoa: new Set(["pp_token", "pp_secretkey", "pp_tokensandbox", "pp_secretkeysandbox"]),
};
const GATEWAY_IDENTIFIERS = new Set([
  "conta_corrente.cc_idtransaction", "conta_corrente.cc_bloq_digitableline",
  "conta_corrente.cc_bloq_barcode", "conta_corrente.cc_bloq_codegateway",
  "contas.ct_idtransaction", "contas.ct_bloq_digitableline",
  "contas.ct_bloq_barcode", "contas.ct_bloq_codegateway",
]);
/** @type {readonly ["card_last4"]} */
export const CC_JSON_DERIVED_FIELDS = ["card_last4"];
const CARD_NUMBER_FIELD = /^(?:cardnumber|numerocartao|pan)$/;
const CARD_OBJECT_FIELD = /^(?:card|cartao|creditcard|debitcard|paymentcard)$/;

function keyName(key) {
  return key.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isCardCandidate(digits) {
  if (!/^\d{13,19}$/.test(digits)) return false;
  const prefix = digits.length === 14
    ? /^3[68]/
    : /^(4|5[1-5]|2(?:2[2-9]|[3-6]\d|7[01]|720)|3[47]|6(?:011|5))/;
  if (!prefix.test(digits)) return false;
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if ((digits.length - 1 - i) % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

function checkDocument(digits, size, weights, divisor) {
  const base = digits.slice(0, size);
  const sum = weights.reduce((total, weight, index) => total + Number(base[index]) * weight, 0);
  const remainder = sum % divisor;
  return Number(digits[size]) === (remainder < 2 ? 0 : 11 - remainder);
}

function isCompanyDocument(text) {
  if (!/^(?:\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})$/.test(text)) return false;
  const digits = text.replace(/\D/g, "");
  return !/^(\d)\1+$/.test(digits)
    && checkDocument(digits, 12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], 11)
    && checkDocument(digits, 13, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], 11);
}

function isBrazilianPhone(text) {
  const compact = text.replace(/[\s()-]/g, "");
  const match = /^(?:\+?55)?([1-9]\d)(?:[2-5]\d{7}|9\d{8})$/.exec(compact);
  return Boolean(match && /^(11|1[2-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])$/.test(match[1]));
}

function mod10(text) {
  let sum = 0;
  for (let index = text.length - 1; index >= 0; index--) {
    const product = Number(text[index]) * ((text.length - index) % 2 ? 2 : 1);
    sum += product > 9 ? product - 9 : product;
  }
  return (10 - sum % 10) % 10;
}

function mod11(text) {
  let sum = 0;
  for (let index = text.length - 1; index >= 0; index--) {
    sum += Number(text[index]) * (2 + ((text.length - 1 - index) % 8));
  }
  return sum % 11;
}

function isBoleto(text) {
  const digits = text.replace(/[.\s-]/g, "");
  if (/^\d{47}$/.test(digits)) {
    const first = digits.slice(0, 9);
    const second = digits.slice(10, 20);
    const third = digits.slice(21, 31);
    return mod10(first) === Number(digits[9]) && mod10(second) === Number(digits[20])
      && mod10(third) === Number(digits[31]) && isBoleto(first.slice(0, 4) + digits.slice(32) + first.slice(4) + second + third);
  }
  if (!/^\d{44}$/.test(digits) || digits[0] === "8") return false;
  const remainder = 11 - mod11(digits.slice(0, 4) + digits.slice(5));
  return Number(digits[4]) === (remainder > 9 || remainder === 0 ? 1 : remainder);
}

export function legacyCarrierFormatClass(column) {
  if (/cpf|cnpj/i.test(column)) return "cnpj_cpf";
  if (/(?:^|_)(?:fone|telefone|celular|contato_fone)/i.test(column)) return "phone";
  if (/digitableline|linha_digitavel|barcode|cod(?:igo)?_?barras/i.test(column)) return "boleto_line";
  if (/chave_(?:nf[e]?|dfe|acesso)|(?:nf[e]?|dfe)_chave/i.test(column)) return "nfe_key";
  if (/protocolo/i.test(column)) return "protocol";
  return "none";
}

function isOwnFormatIdentifier(text, formatClass) {
  switch (formatClass) {
    case "cnpj_cpf": {
      if (isCompanyDocument(text)) return true;
      if (!/^(?:\d{11}|\d{3}\.\d{3}\.\d{3}-\d{2})$/.test(text)) return false;
      const digits = text.replace(/\D/g, "");
      return !/^(\d)\1+$/.test(digits)
        && checkDocument(digits, 9, [10, 9, 8, 7, 6, 5, 4, 3, 2], 11)
        && checkDocument(digits, 10, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2], 11);
    }
    case "phone": return isBrazilianPhone(text);
    case "boleto_line": return isBoleto(text);
    case "nfe_key": {
      if (!/^\d{44}$/.test(text)) return false;
      const remainder = mod11(text.slice(0, 43));
      return Number(text[43]) === (remainder < 2 ? 0 : 11 - remainder);
    }
    case "protocol": return /^\d{20,32}$/.test(text);
    default: return false;
  }
}

function parseCarrier(text) {
  const trimmed = text.trimStart();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("[") && !trimmed.startsWith(REDACTED))) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function getPan(value) {
  if (typeof value !== "string" && !(typeof value === "number" && Number.isSafeInteger(value))) return null;
  const text = String(value);
  if (MASKED.test(text)) return text;
  if (!/^\d(?:[ -]?\d){12,18}$/.test(text)) return null;
  const digits = text.replace(/\D/g, "");
  return isCardCandidate(digits) ? digits : null;
}

/** Projects the gateway body onto the sole allowed derivative. Unknown fields are counted by row. */
function projectGatewayBody(value, otherPan) {
  if (value == null || value === "") return value;
  const body = typeof value === "string" ? parseCarrier(value) : value;
  const numbers = new Set(otherPan ? [otherPan] : []);
  let hold = false;
  let invalidNumber = false;
  const takeNumber = (entry) => {
    const pan = getPan(entry);
    if (pan) numbers.add(pan);
    else invalidNumber = hold = true;
  };
  const visit = (node, inCard = false, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 32) {
      hold = true;
      return;
    }
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry, inCard, depth + 1);
      return;
    }
    for (const [key, entry] of Object.entries(node)) {
      const name = keyName(key);
      if (CARD_NUMBER_FIELD.test(name) || (inCard && name === "number")) takeNumber(entry);
      else if (CARD_OBJECT_FIELD.test(name)) visit(entry, true, depth + 1);
      else if (!CARD_FIELD.test(name)) {
        hold = true;
        if (entry && typeof entry === "object") visit(entry, false, depth + 1);
        else {
          const possible = getPan(entry);
          if (possible) numbers.add(possible);
        }
      }
    }
  };
  if (body && !Array.isArray(body) && typeof body === "object"
    && Object.keys(body).every((key) => key === "card_last4" || key === "hold")
    && typeof body.hold === "boolean" && (body.card_last4 === undefined || MASKED.test(body.card_last4))) {
    if (otherPan && body.card_last4 && body.card_last4 !== "************" + otherPan.slice(-4)) return { hold: true };
    return { hold: body.hold, ...(body.card_last4 === undefined ? {} : { card_last4: body.card_last4 }) };
  }
  visit(body);
  const [pan] = numbers;
  const card = !invalidNumber && numbers.size === 1 ? { card_last4: "************" + pan.slice(-4) } : {};
  return { hold: hold || numbers.size > 1, ...Object.fromEntries(CC_JSON_DERIVED_FIELDS.filter((key) => key in card).map((key) => [key, card[key]])) };
}

export function isLegacyPaymentCredential(table, column) {
  return Object.hasOwn(PAYMENT_CREDENTIAL_COLUMNS, table) && PAYMENT_CREDENTIAL_COLUMNS[table].has(column);
}

/** Preserva a identidade e a ordem das propriedades dos dados que não exigem redação. */
export function sanitizeLegacyCardRow(row, table = "", occurrences = []) {
  function visit(value, column, depth, key) {
    const redact = () => {
      occurrences.push({ table, column });
      return REDACTED;
    };
    if (depth > 32) return redact();
    if (Buffer.isBuffer(value)) {
      try {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(value);
        const safe = visit(decoded, column, depth + 1, key);
        return safe === decoded ? value : safe;
      } catch {
        return redact();
      }
    }
    if (CARD_FIELD.test(keyName(key))) return value === REDACTED ? value : redact();
    if (typeof value === "string") {
      if (value === REDACTED || MASKED.test(value)) return value;
      const parsed = parseCarrier(value);
      if (parsed === null) return redact();
      if (parsed !== undefined) {
        const result = visit(parsed, column, depth + 1, "");
        return result === parsed ? value : JSON.stringify(result);
      }
      if (CARD_LABEL.test(value)) return redact();
      if (depth === 0 && GATEWAY_IDENTIFIERS.has(table + "." + column) && /^\d+$/.test(value)) return value;
      const formatClass = depth === 0 ? legacyCarrierFormatClass(column) : "none";
      const benignIdentifier = isOwnFormatIdentifier(value, formatClass);
      const ambiguousCard = benignIdentifier && formatClass === "cnpj_cpf" && isCardCandidate(value.replace(/\D/g, ""));
      if (ambiguousCard) return redact();
      if (benignIdentifier) return value;
      return value.replace(PAN_SEQUENCE, (candidate) => {
        const digits = candidate.replace(/\D/g, "");
        if (!isCardCandidate(digits)) return candidate;
        occurrences.push({ table, column });
        return "************" + digits.slice(-4);
      });
    }
    if (typeof value === "number" || typeof value === "bigint") {
      const text = String(value);
      if (isCardCandidate(text)) return redact();
    }
    if (Array.isArray(value)) {
      const items = value.map((entry) => visit(entry, column, depth + 1, ""));
      return items.every((entry, i) => entry === value[i]) ? value : items;
    }
    if (value && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
      const entries = [];
      let changed = false;
      for (const [childKey, child] of Object.entries(value)) {
        if (isCardCandidate(childKey.replace(/[ -]/g, "")) || CARD_LABEL.test(childKey)) {
          redact();
          changed = true;
          continue;
        }
        const safe = visit(child, column, depth + 1, childKey);
        entries.push([childKey, safe]);
        changed ||= safe !== child;
      }
      return changed ? Object.fromEntries(entries) : value;
    }
    return value;
  }

  const outerPan = table === "conta_corrente" ? getPan(row.cc_cart_num) : null;
  const gateway = table === "conta_corrente" ? projectGatewayBody(row.cc_json, outerPan) : undefined;
  let changed = false;
  const entries = [];
  for (const [column, value] of Object.entries(row)) {
    if (isCardCandidate(column.replace(/[ -]/g, "")) || CARD_LABEL.test(column)) {
      occurrences.push({ table, column: "<unknown>" });
      changed = true;
      continue;
    }
    let safe;
    if (table === "conta_corrente" && column === "cc_json") {
      safe = gateway;
      if (safe?.hold) occurrences.push({ table, column });
    } else if (table === "conta_corrente" && column === "cc_cart_num") {
      const unambiguous = outerPan && !(gateway?.hold && !gateway.card_last4);
      safe = unambiguous ? "************" + outerPan.slice(-4) : value == null || value === "" ? value : REDACTED;
    } else if (isLegacyPaymentCredential(table, column)) {
      safe = value == null || value === "" ? value : REDACTED;
    } else {
      safe = visit(value, column, 0, column);
    }
    changed ||= safe !== value;
    entries.push([column, safe]);
  }
  return changed ? Object.fromEntries(entries) : row;
}
