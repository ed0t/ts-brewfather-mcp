import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { BrewfatherClient } from "./brewfather.js";
import { createServer } from "./tools.js";

/**
 * Portable core: plain TypeScript on Web-standard Request/Response/fetch/crypto.
 * No Cloudflare or Node APIs, so any adapter can call handleRequest().
 */
export interface Config {
  brewfatherUserId: string;
  brewfatherApiKey: string;
  /** Shared bearer token clients must present. */
  authToken: string;
}

export interface Secrets {
  BREWFATHER_API_USER_ID?: string;
  BREWFATHER_API_KEY?: string;
  MCP_AUTH_TOKEN?: string;
}

export function configFromEnv(env: Secrets): Config | null {
  if (!env.BREWFATHER_API_USER_ID || !env.BREWFATHER_API_KEY || !env.MCP_AUTH_TOKEN) return null;
  return {
    brewfatherUserId: env.BREWFATHER_API_USER_ID,
    brewfatherApiKey: env.BREWFATHER_API_KEY,
    authToken: env.MCP_AUTH_TOKEN,
  };
}

/** Constant-time string comparison (hashes first so length doesn't leak). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

export async function isAuthorized(request: Request, token: string): Promise<boolean> {
  const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "");
  return !!m && (await safeEqual(m[1], token));
}

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

/** Handle one request. Stateless: a fresh server + transport per request. */
export async function handleRequest(
  request: Request,
  config: Config | null,
  fetchImpl?: typeof fetch,
): Promise<Response> {
  if (!config) return json({ error: "Server is missing required secrets" }, 500);
  if (new URL(request.url).pathname !== "/mcp") return json({ error: "Not found" }, 404);

  if (!(await isAuthorized(request, config.authToken))) {
    return json({ error: "Unauthorized" }, 401, { "WWW-Authenticate": 'Bearer realm="brewfather-mcp"' });
  }
  return handleMcp(request, config, fetchImpl);
}

/** Serve the MCP request with no auth check; the caller must already have authenticated it. */
export async function handleMcp(
  request: Request,
  config: Config,
  fetchImpl?: typeof fetch,
): Promise<Response> {
  const client = new BrewfatherClient(
    { userId: config.brewfatherUserId, apiKey: config.brewfatherApiKey },
    fetchImpl,
  );
  const server = createServer(client);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}
