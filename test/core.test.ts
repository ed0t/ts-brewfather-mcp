import { describe, expect, it, vi } from "vitest";
import { configFromEnv, handleRequest } from "../src/core/handler.js";

const cfg = configFromEnv({ BREWFATHER_API_USER_ID: "uid", BREWFATHER_API_KEY: "key", MCP_AUTH_TOKEN: "s3cret" })!;
const createHandler = (f: typeof fetch) => (req: Request, c: typeof cfg | null = cfg) => handleRequest(req, c, f);
const basic = "Basic " + btoa("uid:key");

function mockFetch(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    const r = responses.shift() ?? { body: [] };
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

function rpc(method: string, params: unknown, id = 1, token: string | null = "s3cret") {
  return new Request("https://w.example/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}

async function call(handler: ReturnType<typeof createHandler>, name: string, args: unknown) {
  const res = await handler(rpc("tools/call", { name, arguments: args }));
  expect(res.status).toBe(200);
  return (await res.json()) as any;
}

describe("auth", () => {
  const h = createHandler(mockFetch([]).fn);
  it("rejects missing token", async () => {
    expect((await h(rpc("tools/list", {}, 1, null))).status).toBe(401);
  });
  it("rejects wrong token", async () => {
    expect((await h(rpc("tools/list", {}, 1, "nope"))).status).toBe(401);
  });
  it("404s other paths and 500s without secrets", async () => {
    expect((await h(new Request("https://w.example/"))).status).toBe(404);
    expect((await h(rpc("tools/list", {}), configFromEnv({ BREWFATHER_API_USER_ID: "u", BREWFATHER_API_KEY: "k" }))).status).toBe(500);
  });
});

describe("tools", () => {
  it("lists tools including the core three", async () => {
    const h = createHandler(mockFetch([]).fn);
    const res = await h(rpc("tools/list", {}));
    const names = ((await res.json()) as any).result.tools.map((t: any) => t.name);
    for (const n of ["list_recipes", "get_recipe_detail", "update_recipe", "list_batches", "inventory_summary", "update_hop_inventory", "create_recipe", "get_recipe_enums"]) {
      expect(names).toContain(n);
    }
  });

  it("list_recipes calls the API with basic auth and formats output", async () => {
    const m = mockFetch([{ body: [{ _id: "r1", name: "IPA", author: "Edo", style: { name: "American IPA" }, type: "All Grain" }] }]);
    const out = await call(createHandler(m.fn), "list_recipes", { limit: 5 });
    expect(m.calls[0].url).toBe("https://api.brewfather.app/v2/recipes?limit=5");
    expect((m.calls[0].init.headers as any).Authorization).toBe(basic);
    expect(out.result.content[0].text).toContain("Name: IPA");
    expect(out.result.content[0].text).toContain("Style: American IPA");
  });

  it("get_recipe_detail returns JSON", async () => {
    const m = mockFetch([{ body: { _id: "r1", name: "IPA" } }]);
    const out = await call(createHandler(m.fn), "get_recipe_detail", { recipe_id: "r1" });
    expect(m.calls[0].url).toBe("https://api.brewfather.app/v2/recipes/r1");
    expect(JSON.parse(out.result.content[0].text).name).toBe("IPA");
  });

  it("update_recipe PATCHes, strips read-only fields", async () => {
    const m = mockFetch([{ body: undefined }]);
    const out = await call(createHandler(m.fn), "update_recipe", {
      recipe_id: "r1",
      updates: { name: "New", hops: [{ name: "Citra" }], _rev: "x" },
    });
    expect(m.calls[0].init.method).toBe("PATCH");
    expect(m.calls[0].url).toBe("https://api.brewfather.app/v2/recipes/r1");
    expect(JSON.parse(m.calls[0].init.body as string)).toEqual({ name: "New", hops: [{ name: "Citra" }] });
    expect(out.result.content[0].text).toContain("updated successfully");
    expect(out.result.content[0].text).toContain("_rev");
  });

  it("update_recipe with only read-only fields makes no request", async () => {
    const m = mockFetch([]);
    const out = await call(createHandler(m.fn), "update_recipe", { recipe_id: "r1", updates: { _id: "z" } });
    expect(m.calls).toHaveLength(0);
    expect(out.result.content[0].text).toContain("No updatable fields");
  });

  it("surfaces API errors as tool errors", async () => {
    const m = mockFetch([{ status: 403, body: { error: "missing scope recipes.write" } }]);
    const out = await call(createHandler(m.fn), "update_recipe", { recipe_id: "r1", updates: { name: "x" } });
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0].text).toContain("403");
  });

  it("update_hop_inventory patches inventory", async () => {
    const m = mockFetch([{ body: undefined }]);
    await call(createHandler(m.fn), "update_hop_inventory", { item_id: "h1", inventory_amount: 120 });
    expect(m.calls[0].url).toBe("https://api.brewfather.app/v2/inventory/hops/h1");
    expect(JSON.parse(m.calls[0].init.body as string)).toEqual({ inventory: 120 });
  });

  it("inventory_summary queries each category with inventory_exists", async () => {
    const m = mockFetch([
      { body: [{ _id: "f", name: "Pale", type: "Grain", inventory: 5 }] },
      { body: [] }, { body: [] }, { body: [] },
    ]);
    const out = await call(createHandler(m.fn), "inventory_summary", {});
    expect(m.calls.map((c) => c.url)).toEqual(
      ["fermentables", "hops", "yeasts", "miscs"].map((c) => `https://api.brewfather.app/v2/inventory/${c}?limit=50&inventory_exists=true`),
    );
    expect(out.result.content[0].text).toContain("Pale");
    expect(out.result.content[0].text).toContain("5 kg");
  });

  it("list_batches formats dates", async () => {
    const m = mockFetch([{ body: [{ _id: "b1", name: "Batch", batchNo: 3, status: "Fermenting", brewDate: 0, recipe: { name: "IPA" } }] }]);
    const out = await call(createHandler(m.fn), "list_batches", {});
    expect(out.result.content[0].text).toContain("1970-01-01");
    expect(out.result.content[0].text).toContain("Recipe Name: IPA");
  });

  it("get_recipe_enums lists values", async () => {
    const out = await call(createHandler(mockFetch([]).fn), "get_recipe_enums", {});
    expect(out.result.content[0].text).toContain("- Dry Hop");
  });

  it("create_recipe builds import JSON without calling the API", async () => {
    const m = mockFetch([]);
    const out = await call(createHandler(m.fn), "create_recipe", {
      name: " Test IPA ", fermentables: [{ name: "Pale", amount: 5 }, { name: "bad" }],
      hops: [{ name: "Citra", amount: 30, alpha: 12, use: "Boil", time: 60 }],
      yeasts: [{ name: "US-05", amount: 1, form: "Dry" }], mash_steps: [{ stepTemp: 67, stepTime: 60 }], fermentation_temp: 19,
    });
    expect(m.calls).toHaveLength(0);
    const text: string = out.result.content[0].text;
    const recipe = JSON.parse(text.slice(text.indexOf("-----\n") + 6, text.indexOf("\n\nNote:")));
    expect(recipe.name).toBe("Test IPA");
    expect(recipe.fermentables).toHaveLength(1);
    expect(recipe.mash.steps[0]).toMatchObject({ stepTemp: 67, type: "Temperature" });
    expect(recipe.fermentation.steps[0].stepTemp).toBe(19);
    expect(text).toContain("Skipped incomplete");
  });

  it("create_recipe rejects bad type", async () => {
    const out = await call(createHandler(mockFetch([]).fn), "create_recipe", { name: "x", recipe_type: "Nope" });
    expect(out.result.isError).toBe(true);
  });
});
