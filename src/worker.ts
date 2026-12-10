// Cloudflare Workers adapter.
import { configFromEnv, handleRequest, type Secrets } from "./core/handler.js";

export type Env = Secrets;

export default {
  fetch: (request: Request, env: Env) => handleRequest(request, configFromEnv(env)),
} satisfies ExportedHandler<Env>;
