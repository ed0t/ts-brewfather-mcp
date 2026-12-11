import { describe, expect, it } from "vitest";
import worker from "../src/worker.js";

class FakeKV {
  m = new Map<string, { v: string; exp?: number }>();
  async get(k: string, o?: any) {
    const e = this.m.get(k);
    if (!e) return null;
    const type = typeof o === "string" ? o : o?.type;
    return type === "json" ? JSON.parse(e.v) : e.v;
  }
  async put(k: string, v: string, o?: { expirationTtl?: number }) { this.m.set(k, { v }); }
  async delete(k: string) { this.m.delete(k); }
  async list(o?: { prefix?: string }) {
    return { keys: [...this.m.keys()].filter((k) => k.startsWith(o?.prefix ?? "")).map((name) => ({ name })), list_complete: true };
  }
}

const env: any = { BREWFATHER_API_USER_ID: "u", BREWFATHER_API_KEY: "k", MCP_AUTH_TOKEN: "secret", OAUTH_KV: new FakeKV() };
const ctx: any = { waitUntil() {}, passThroughOnException() {} };
const B = "https://w.example.workers.dev";
const call = (req: Request) => worker.fetch(req, env, ctx);
const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const mcp = (auth?: string) =>
  new Request(`${B}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify(rpc),
  });

describe("worker auth", () => {
  it("static bearer still works", async () => {
    expect((await call(mcp("Bearer secret"))).status).toBe(200);
  });
  it("rejects missing/wrong tokens with a discovery challenge", async () => {
    const res = await call(mcp());
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("resource_metadata");
    expect((await call(mcp("Bearer nope"))).status).toBe(401);
  });
  it("full OAuth flow: register, authorize with password, token, call /mcp", async () => {
    const meta = await (await call(new Request(`${B}/.well-known/oauth-authorization-server`))).json<any>();
    expect(meta.registration_endpoint).toBe(`${B}/oauth/register`);
    const redirect = "https://claude.ai/api/mcp/auth_callback";
    const reg = await (await call(new Request(meta.registration_endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    }))).json<any>();
    const verifier = "v".repeat(60);
    const challenge = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: redirect, state: "s1", code_challenge: challenge, code_challenge_method: "S256", resource: `${B}/mcp` });
    const page = await call(new Request(`${B}/authorize?${q}`));
    expect(page.status).toBe(200);
    const html = await page.text();
    const handle = /name="handle" value="([^"]+)"/.exec(html)![1];
    const cookie = (page.headers.get("Set-Cookie") ?? "").split(";")[0];
    const post = (password: string) => call(new Request(`${B}/authorize?${q}`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
      body: new URLSearchParams({ handle, password, decision: "approve" }),
    }));
    expect((await post("wrong")).status).toBe(401);
    const ok = await post("secret");
    expect(ok.status).toBe(302);
    const loc = new URL(ok.headers.get("Location")!);
    expect(loc.searchParams.get("state")).toBe("s1");
    const tok = await (await call(new Request(meta.token_endpoint, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: loc.searchParams.get("code")!, redirect_uri: redirect, client_id: reg.client_id, code_verifier: verifier, resource: `${B}/mcp` }),
    }))).json<any>();
    expect(tok.access_token).toBeTruthy();
    const res = await call(mcp(`Bearer ${tok.access_token}`));
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toContain("list_recipes");
  });
});
