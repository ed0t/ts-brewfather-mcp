// Cloudflare Workers adapter.
//
// /mcp accepts either:
//   1. the static bearer token (MCP_AUTH_TOKEN), for Claude Code / mcp-remote, or
//   2. an OAuth 2.1 access token (dynamic client registration + PKCE), for the claude.ai
//      custom-connector UI. The /authorize page is gated by MCP_AUTH_TOKEN as the password.
import OAuthProvider, { type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { configFromEnv, handleMcp, handleRequest, isAuthorized, safeEqual, type Secrets } from "./core/handler.js";

export interface Env extends Secrets {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (body: string, headers?: Headers, status = 200) => {
  const h = headers ?? new Headers();
  h.set("Content-Type", "text/html; charset=utf-8");
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>Brewfather MCP</title><body style="font-family:system-ui;max-width:28rem;margin:3rem auto;padding:0 1rem">${body}`,
    { status, headers: h },
  );
};

/** The /authorize page: shows who is asking, and requires the MCP_AUTH_TOKEN secret as password. */
const authorizeHandler: ExportedHandler<Env> = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const oauth = env.OAUTH_PROVIDER;
    if (url.pathname !== "/authorize") return new Response("Not found", { status: 404 });

    if (request.method === "GET") {
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return page(
        `<h1>Connect to Brewfather</h1>
<p><strong>${escapeHtml(details.clientName)}</strong> wants access to your Brewfather data
(redirecting to <strong>${escapeHtml(details.redirectHost)}</strong>).</p>
<form method="post">
  <input type="hidden" name="handle" value="${escapeHtml(consent.handle)}">
  <p><label>Password (your MCP_AUTH_TOKEN)<br>
  <input type="password" name="password" autofocus required style="width:100%;font-size:1rem"></label></p>
  <button name="decision" value="approve">Allow</button>
  <button name="decision" value="deny" formnovalidate>Deny</button>
</form>`,
        consent.headers,
      );
    }

    if (request.method === "POST") {
      const form = await request.formData();
      const handle = String(form.get("handle") ?? "");
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const password = String(form.get("password") ?? "");
      if (!env.MCP_AUTH_TOKEN || !(await safeEqual(password, env.MCP_AUTH_TOKEN))) {
        return page(`<h1>Wrong password</h1><p>Go back and try again.</p>`, undefined, 401);
      }
      const approved = await oauth.approveConsent(request, handle, { scope: [] });
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: "owner",
        metadata: {},
        scope: approved.request.scope,
        props: { userId: "owner" },
      });
      approved.headers.set("Location", redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    }
    return new Response("Method not allowed", { status: 405 });
  },
};

/** Protected /mcp endpoint; only reached with a valid OAuth access token. */
const mcpHandler: ExportedHandler<Env> = {
  fetch(request, env) {
    const config = configFromEnv(env);
    if (!config) return Response.json({ error: "Server is missing required secrets" }, { status: 500 });
    return handleMcp(request, config);
  },
};

// The OAuth resource identifier must be this Worker's own URL, which we only learn from requests.
const providers = new Map<string, OAuthProvider<Env>>();
function providerFor(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpHandler as never,
      defaultHandler: authorizeHandler,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      scopesSupported: [],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
    });
    providers.set(origin, p);
  }
  return p;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const config = configFromEnv(env);
    if (!config) return Response.json({ error: "Server is missing required secrets" }, { status: 500 });
    const url = new URL(request.url);
    // Static bearer token keeps working (Claude Code, mcp-remote).
    if (url.pathname === "/mcp" && (await isAuthorized(request, config.authToken))) {
      return handleRequest(request, config);
    }
    return providerFor(url.origin).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
