/** Erro só por código: a chave repetida pode ser dado privado e não vai na mensagem. */
export class StrictJsonError extends Error {
  constructor(readonly reason: "json_invalid" | "json_duplicate_key") { super(reason); }
}

const TOKENS = /"(?:[^"\\]|\\.)*"(\s*:)?|[{}[\]]/g;

/** O leitor comum fica com a última chave repetida e apaga a primeira. Numa prova de dinheiro isso esconderia um valor. */
export function parseStrictJson(text: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new StrictJsonError("json_invalid");
  }
  // O texto já é JSON válido: basta acompanhar as chaves de cada objeto aberto.
  const open: Set<string>[] = [];
  for (const [token, colon] of text.matchAll(TOKENS)) {
    if (token === "{" || token === "[") open.push(new Set());
    else if (token === "}" || token === "]") open.pop();
    else if (colon !== undefined) {
      const key = JSON.parse(token.slice(0, -colon.length)) as string;
      const keys = open.at(-1)!;
      if (keys.has(key)) throw new StrictJsonError("json_duplicate_key");
      keys.add(key);
    }
  }
  return value;
}
