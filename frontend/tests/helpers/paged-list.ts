// As telas leem a lista inteira, página a página (`readAllApiPages`). Um dublê que devolve sempre a mesma página com um
// total maior descreve um servidor que não existe; este recorta como o servidor: `limit` e `offset` do pedido, total do filtro.
export function pagedList<T>(request: string | URL | URLSearchParams, items: readonly T[]) {
  const query = request instanceof URLSearchParams ? request : new URL(String(request), "http://localhost").searchParams;
  const limit = Number(query.get("limit") ?? 20);
  const offset = Number(query.get("offset") ?? 0);
  return { items: items.slice(offset, offset + limit), pagination: { limit, offset, total: items.length } };
}
