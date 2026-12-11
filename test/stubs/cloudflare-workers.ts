// Node stand-in for the `cloudflare:workers` module, only for tests.
export class WorkerEntrypoint<E = unknown> {
  constructor(public ctx: unknown, public env: E) {}
}
export class DurableObject {}
export const env = {};
