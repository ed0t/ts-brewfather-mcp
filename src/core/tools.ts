import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BrewfatherClient, BrewfatherError } from "./brewfather.js";
import { createRecipeText, recipeEnumsText } from "./recipes.js";

type Json = any;

/** Fields the API manages itself; never sent in a PATCH. */
export const READ_ONLY_FIELDS = new Set([
  "_id", "_rev", "_timestamp", "_timestamp_ms", "_created", "_version", "_uid",
  "_type", "_init", "_share", "_public", "_ev",
]);

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));
const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });

function fmtDate(ms: unknown): string {
  return typeof ms === "number" ? new Date(ms).toISOString() : "N/A";
}

function joinItems(items: string[], empty: string): string {
  return items.length ? items.join("\n---\n") : empty;
}

export function stripReadOnly(updates: Record<string, unknown>) {
  const payload: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    if (READ_ONLY_FIELDS.has(k)) dropped.push(k);
    else payload[k] = v;
  }
  return { payload, dropped: dropped.sort() };
}

const listArgs = {
  limit: z.number().int().min(1).max(50).optional().describe("Max items (default 50, API max 50)"),
  start_after: z.string().optional().describe("Pagination: the _id of the last item of the previous page"),
};

interface InventoryCat {
  path: string; // API path segment
  label: string;
  listTool: string;
  detailTool: string;
  updateTool: string;
  unit: string;
  summarize: (item: Json) => string[];
}

const INVENTORY: InventoryCat[] = [
  {
    path: "fermentables", label: "fermentables (malts, adjuncts, grains)", listTool: "list_fermentables",
    detailTool: "get_fermentable_detail", updateTool: "update_fermentable_inventory", unit: "kg",
    summarize: (i) => [`Type: ${i.type ?? "N/A"}`, `Supplier: ${i.supplier ?? "N/A"}`],
  },
  {
    path: "hops", label: "hops", listTool: "list_hops", detailTool: "get_hop_detail",
    updateTool: "update_hop_inventory", unit: "g",
    summarize: (i) => [`Alpha: ${i.alpha ?? "N/A"}`, `Type: ${i.type ?? "N/A"}`, `Year: ${i.year ?? "N/A"}`],
  },
  {
    path: "yeasts", label: "yeasts", listTool: "list_yeasts", detailTool: "get_yeast_detail",
    updateTool: "update_yeast_inventory", unit: "pkg",
    summarize: (i) => [`Type: ${i.type ?? "N/A"}`, `Attenuation: ${i.attenuation ?? "N/A"}%`, `Lab: ${i.laboratory ?? "N/A"}`],
  },
  {
    path: "miscs", label: "miscellaneous items", listTool: "list_misc_items", detailTool: "get_misc_detail",
    updateTool: "update_misc_inventory", unit: "units",
    summarize: (i) => [`Type: ${i.type ?? "N/A"}`, `Use: ${i.use ?? "N/A"}`],
  },
];

export function createServer(client: BrewfatherClient): McpServer {
  const server = new McpServer({ name: "brewfather-mcp", version: "0.1.0" });

  /** Wrap a handler so API errors come back as tool errors rather than protocol errors. */
  const safe =
    <A,>(fn: (args: A) => Promise<ReturnType<typeof text>>) =>
    async (args: A) => {
      try {
        return await fn(args);
      } catch (e) {
        if (e instanceof BrewfatherError) return fail(e.message);
        return fail(`Error: ${e instanceof Error ? e.message : String(e)}`);
      }
    };

  // ---- Recipes ----
  server.registerTool(
    "list_recipes",
    { description: "Lists recipes (id, name, author, style, type).", inputSchema: listArgs },
    safe(async ({ limit, start_after }: { limit?: number; start_after?: string }) => {
      const data = (await client.get("recipes", { limit: limit ?? 50, start_after })) as Json[];
      return text(
        joinItems(
          data.map((r) => `ID: ${r._id}\nName: ${r.name}\nAuthor: ${r.author ?? "N/A"}\nStyle: ${r.style?.name ?? "N/A"}\nType: ${r.type ?? "N/A"}`),
          "No recipes found.",
        ),
      );
    }),
  );

  server.registerTool(
    "get_recipe_detail",
    {
      description:
        "Full recipe JSON as returned by Brewfather (ingredients, mash, fermentation, specs). Use before update_recipe.",
      inputSchema: { recipe_id: z.string() },
    },
    safe(async ({ recipe_id }: { recipe_id: string }) => json(await client.get(`recipes/${encodeURIComponent(recipe_id)}`))),
  );

  server.registerTool(
    "update_recipe",
    {
      description:
        "Updates an existing recipe (PATCH /v2/recipes/{id}; API key needs the recipes.write scope). " +
        "`updates` is an object of top-level recipe fields using Brewfather's camelCase names, e.g. " +
        '{"name": "...", "notes": "...", "batchSize": 20}. Merge is shallow: each field sent replaces that field ' +
        "entirely, and arrays (fermentables, hops, yeasts, miscs, mash steps, ...) are replaced whole, so send the " +
        "complete list. Units are metric (kg, g, L, C). Workflow: call get_recipe_detail first, then send only the changed fields.",
      inputSchema: { recipe_id: z.string(), updates: z.record(z.string(), z.unknown()) },
    },
    safe(async ({ recipe_id, updates }: { recipe_id: string; updates: Record<string, unknown> }) => {
      if (!updates || Object.keys(updates).length === 0) return text("No update parameters provided.");
      const { payload, dropped } = stripReadOnly(updates);
      if (Object.keys(payload).length === 0) {
        return text(`No updatable fields provided (ignored read-only fields: ${dropped.join(", ")}).`);
      }
      await client.patch(`recipes/${encodeURIComponent(recipe_id)}`, payload);
      let msg = `Recipe ${recipe_id} updated successfully (fields: ${Object.keys(payload).sort().join(", ")}).`;
      if (dropped.length) msg += ` Ignored read-only fields: ${dropped.join(", ")}.`;
      return text(msg);
    }),
  );

  // ---- Batches ----
  server.registerTool(
    "list_batches",
    {
      description: "Lists brew batches (id, name, number, status, brewer, brew date, recipe).",
      inputSchema: listArgs,
    },
    safe(async ({ limit, start_after }: { limit?: number; start_after?: string }) => {
      const data = (await client.get("batches", { limit: limit ?? 50, start_after })) as Json[];
      return text(
        joinItems(
          data.map(
            (b) =>
              `ID: ${b._id}\nName: ${b.name}\nBatch Number: ${b.batchNo ?? "N/A"}\nStatus: ${b.status ?? "N/A"}\n` +
              `Brewer: ${b.brewer ?? "N/A"}\nBrew Date: ${fmtDate(b.brewDate)}\nRecipe Name: ${b.recipe?.name ?? "N/A"}`,
          ),
          "No batches found.",
        ),
      );
    }),
  );

  server.registerTool(
    "get_batch_detail",
    { description: "Full batch JSON (recipe snapshot, measured values, notes).", inputSchema: { batch_id: z.string() } },
    safe(async ({ batch_id }: { batch_id: string }) => json(await client.get(`batches/${encodeURIComponent(batch_id)}`))),
  );

  server.registerTool(
    "update_batch",
    {
      description:
        "Updates a batch (PATCH /v2/batches/{id}): status and measured values, e.g. " +
        '{"status": "Fermenting", "measuredOg": 1.052, "measuredMashPh": 5.4}. Shallow merge; arrays replaced whole.',
      inputSchema: { batch_id: z.string(), updates: z.record(z.string(), z.unknown()) },
    },
    safe(async ({ batch_id, updates }: { batch_id: string; updates: Record<string, unknown> }) => {
      const { payload, dropped } = stripReadOnly(updates ?? {});
      if (Object.keys(payload).length === 0) return text("No updatable fields provided.");
      await client.patch(`batches/${encodeURIComponent(batch_id)}`, payload);
      let msg = `Batch ${batch_id} updated successfully (fields: ${Object.keys(payload).sort().join(", ")}).`;
      if (dropped.length) msg += ` Ignored read-only fields: ${dropped.join(", ")}.`;
      return text(msg);
    }),
  );

  server.registerTool(
    "get_batch_brewtracker",
    { description: "Brew tracker status and process timeline for a batch.", inputSchema: { batch_id: z.string() } },
    safe(async ({ batch_id }: { batch_id: string }) => json(await client.get(`batches/${encodeURIComponent(batch_id)}/brewtracker`))),
  );

  server.registerTool(
    "get_batch_last_reading",
    { description: "Most recent device reading (e.g. iSpindel/Tilt) for a batch.", inputSchema: { batch_id: z.string() } },
    safe(async ({ batch_id }: { batch_id: string }) => json(await client.get(`batches/${encodeURIComponent(batch_id)}/readings/last`))),
  );

  server.registerTool(
    "get_batch_readings_summary",
    {
      description: "The most recent device readings for a batch (limited to avoid large responses).",
      inputSchema: { batch_id: z.string(), limit: z.number().int().min(1).max(100).optional() },
    },
    safe(async ({ batch_id, limit }: { batch_id: string; limit?: number }) => {
      const data = await client.get(`batches/${encodeURIComponent(batch_id)}/readings`);
      const list = Array.isArray(data) ? data : ((data as Json)?.readings ?? []);
      return json({ total: list.length, readings: list.slice(-(limit ?? 10)) });
    }),
  );

  // ---- Inventory ----
  for (const cat of INVENTORY) {
    server.registerTool(
      cat.listTool,
      {
        description: `Lists ${cat.label} in inventory.`,
        inputSchema: { ...listArgs, inventory_exists: z.boolean().optional().describe("Only items with inventory > 0") },
      },
      safe(async ({ limit, start_after, inventory_exists }: { limit?: number; start_after?: string; inventory_exists?: boolean }) => {
        const data = (await client.get(`inventory/${cat.path}`, { limit: limit ?? 50, start_after, inventory_exists })) as Json[];
        return text(
          joinItems(
            data.map((i) => [`ID: ${i._id}`, `Name: ${i.name}`, ...cat.summarize(i), ...(typeof i.inventory === "number" ? [`Inventory: ${i.inventory} ${cat.unit}`] : [])].join("\n")),
            `No ${cat.path} found.`,
          ),
        );
      }),
    );
    server.registerTool(
      cat.detailTool,
      { description: `Full detail of one ${cat.path.replace(/s$/, "")} inventory item.`, inputSchema: { identifier: z.string() } },
      safe(async ({ identifier }: { identifier: string }) => json(await client.get(`inventory/${cat.path}/${encodeURIComponent(identifier)}`))),
    );
    server.registerTool(
      cat.updateTool,
      {
        description: `Sets the inventory amount (${cat.unit}) for a ${cat.path.replace(/s$/, "")}. Overwrites the current amount.`,
        inputSchema: { item_id: z.string(), inventory_amount: z.number() },
      },
      safe(async ({ item_id, inventory_amount }: { item_id: string; inventory_amount: number }) => {
        await client.patch(`inventory/${cat.path}/${encodeURIComponent(item_id)}`, { inventory: inventory_amount });
        return text(`Set ${cat.path} item ${item_id} inventory to ${inventory_amount} ${cat.unit}.`);
      }),
    );
  }

  server.registerTool(
    "inventory_summary",
    {
      description:
        "Overview of everything in stock: fermentables, hops, yeasts, misc items (only items with inventory > 0, up to 50 per category).",
      inputSchema: {},
    },
    safe(async () => {
      const sections: string[] = [];
      for (const cat of INVENTORY) {
        const data = (await client.get(`inventory/${cat.path}`, { limit: 50, inventory_exists: true })) as Json[];
        const lines = data.map(
          (i) => `- ${i.name} (${[...cat.summarize(i)].join(", ")})` +
            (typeof i.inventory === "number" ? `: ${i.inventory} ${cat.unit}` : ""),
        );
        sections.push(`${cat.path.toUpperCase()} (${data.length}):\n${lines.join("\n") || "(none)"}`);
      }
      return text(sections.join("\n\n"));
    }),
  );

  // ---- Recipe helpers (offline) ----
  server.registerTool(
    "get_recipe_enums",
    { description: "Returns valid enum values for recipe creation (recipe/hop/yeast/misc/fermentable/mash/fermentation types).", inputSchema: {} },
    async () => text(recipeEnumsText()),
  );

  const looseList = z.array(z.record(z.string(), z.unknown())).optional();
  server.registerTool(
    "create_recipe",
    {
      description:
        "Builds a complete recipe (ingredients + process steps) as valid Brewfather JSON for import. Does not call the API. " +
        "fermentables: {name, amount (kg), color?}; hops: {name, amount (g), alpha (%), use, time (min)}; " +
        "yeasts: {name, amount, form}; miscs: {name, amount, use, time?}; mash_steps: {stepTemp (C), stepTime (min), name?}. " +
        "See get_recipe_enums for valid values.",
      inputSchema: {
        name: z.string(),
        author: z.string().optional(),
        recipe_type: z.string().optional(),
        style_name: z.string().optional(),
        batch_size: z.number().optional(),
        boil_time: z.number().optional(),
        fermentables: looseList, hops: looseList, yeasts: looseList, miscs: looseList, mash_steps: looseList,
        fermentation_temp: z.number().optional(),
      },
    },
    safe(async (args: any) => text(createRecipeText(args))),
  );

  server.registerPrompt(
    "suggest_beer_styles",
    { description: "Ask to list all the possible BJCP styles based on the inventory." },
    () => ({
      messages: [
        {
          role: "assistant" as const,
          content: {
            type: "text" as const,
            text:
              "You are an experienced homebrewer with deep knowledge of the brewing process at homebrewer level, ingredients and styles. " +
              "You are not focused on giving a full recipe, just an overview of what styles are possible based on ingredients we already have in the inventory and by acquiring extra ingredients. " +
              "Try to optimize the usage of the ingredients on inventory but don't go out of the style; suggest acquiring new ingredients to stay inside the style guidelines.",
          },
        },
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text:
              "What are the styles I can brew with my Brewfather inventory? Don't be limited to the items in the inventory, but try to use as much as possible from the inventory. Use styles from the latest BJCP.",
          },
        },
      ],
    }),
  );

  return server;
}
