type Handler = (input: { event: any; context: any }) => Promise<void> | void;
type Route = (c: any) => Promise<any> | any;

/** Registry that stands in for `ponder` from the virtual `@/generated` module. */
export const registry = {
  handlers: new Map<string, Handler>(),
  routes: new Map<string, Route>(),
};

export const ponder = {
  on(name: string, handler: Handler) {
    registry.handlers.set(name, handler);
  },
  get(path: string, handler: Route) {
    registry.routes.set(path, handler);
  },
  // index.ts also mounts GraphQL and one POST route; tests never call them.
  use() {},
  post() {},
};

export const emit = async (name: string, event: any, context: any) => {
  const handler = registry.handlers.get(name);
  if (!handler) throw new Error(`no handler registered for ${name}`);
  await handler({ event, context });
};
