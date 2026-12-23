import type { PartyServiceResolver } from "./party.controller.js";

export function withPersonalReadLog(resolve: PartyServiceResolver): PartyServiceResolver {
  return async () => {
    const service = await resolve();
    return new Proxy(service, {
      get(target, property, receiver) {
        if (property === "list") {
          return async (actor: Parameters<typeof service.list>[0], query: Parameters<typeof service.list>[1]) => {
            const rows = await service.list(actor, query);
            if (!service.canReadPersonal(actor)) return rows;
            return Promise.all(rows.map((party) => service.getPersonal(actor, party.id, "party_list")));
          };
        }
        if (property === "get") {
          return async (actor: Parameters<typeof service.get>[0], id: string) =>
            service.canReadPersonal(actor)
              ? service.getPersonal(actor, id, "party_detail")
              : service.get(actor, id);
        }
        const value = Reflect.get(target, property, receiver) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
}
