import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createNodeServer } from "../src/node.js";
import { configFromEnv } from "../src/core/handler.js";

let server: Server;
let base: string;
beforeAll(async () => {
  const cfg = configFromEnv({ BREWFATHER_API_USER_ID: "u", BREWFATHER_API_KEY: "k", MCP_AUTH_TOKEN: "tok" });
  const fakeFetch = (async () => new Response(JSON.stringify([{ _id: "r1", name: "IPA" }]))) as typeof fetch;
  server = createNodeServer(cfg, fakeFetch);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});
afterAll(() => server.close());

const post = (body: unknown, token?: string) =>
  fetch(base, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

describe("node adapter", () => {
  it("401s without a token", async () => {
    expect((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });
  it("serves tool calls end to end", async () => {
    const res = await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_recipes", arguments: {} } }, "tok");
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toContain("Name: IPA");
  });
});
