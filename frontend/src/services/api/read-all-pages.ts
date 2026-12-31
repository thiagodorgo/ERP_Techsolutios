/** As rotas de lista aceitam até 100 por pedido; acima disso o servidor recusa. */
export const LIST_PAGE = 100;

type ListPage = {
  readonly items: readonly { readonly id: string }[];
  readonly pagination: { readonly total: number };
  readonly source: string;
};

/**
 * Lê a lista até o fim, de 100 em 100. Se uma página falhar, devolve a falha dela com a lista vazia: lista pela metade
 * nunca passa por completa.
 */
export async function readAllPages<T extends ListPage>(read: (page: { readonly limit: number; readonly offset: number }) => Promise<T>): Promise<T> {
  const found = new Map<string, T["items"][number]>();
  for (let offset = 0; ; offset += LIST_PAGE) {
    const page = await read({ limit: LIST_PAGE, offset });
    if (page.source === "fallback") return { ...page, items: [] };
    for (const item of page.items) found.set(item.id, item);
    if (page.items.length === 0 || offset + LIST_PAGE >= page.pagination.total) return { ...page, items: [...found.values()] };
  }
}
