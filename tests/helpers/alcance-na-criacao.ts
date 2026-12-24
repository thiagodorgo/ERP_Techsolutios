// -----------------------------------------------------------------------------------------------
// B-USUARIOS-POR-PATIO F2 — o trecho de corpo que manda o alcance na CRIAÇÃO (`POST /users` e
// `POST /access-grants`). Na criação só valem empresa inteira, filial e pátio; o que vier diferente
// ou de outra organização responde 422. A F2 passou a EXIGIR o campo (acesso sem alcance = 422
// `access_scope_required` e a pessoa não nasce), então toda suíte antiga que cria pessoa pela rota
// manda a empresa inteira por aqui, sem tocar em outra asserção.
// -----------------------------------------------------------------------------------------------

export type EscopoNaCriacao = {
  readonly tipo: "ORGANIZATION" | "BRANCH" | "YARD";
  readonly id?: string;
};

export const EMPRESA_INTEIRA: EscopoNaCriacao = { tipo: "ORGANIZATION" };

/** Corpo `{ scopes: [...] }` no contrato da criação, pronto para espalhar no objeto do `POST`. */
export function corpoComAlcance(
  ...escopos: readonly EscopoNaCriacao[]
): { readonly scopes: readonly { readonly scope_type: string; readonly resource_id?: string }[] } {
  return {
    scopes: escopos.map(({ tipo, id }) => ({ scope_type: tipo, ...(id ? { resource_id: id } : {}) })),
  };
}

/** A forma mais comum: nascer com a empresa inteira. */
export const ALCANCE_EMPRESA_INTEIRA = corpoComAlcance(EMPRESA_INTEIRA);