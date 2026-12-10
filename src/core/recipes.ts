/** Recipe enums and the create_recipe JSON builder (port of the Python tools/recipe.py + server.create_recipe). */

export const ENUMS = {
  "Recipe Types": ["All Grain", "Extract", "Partial Mash"],
  "Hop Uses": ["Boil", "Dry Hop", "Aroma", "First Wort", "Hopstand", "Mash"],
  "Hop Forms": ["Pellet", "Whole", "Cryo", "CO2Extract", "Plug", "Leaf", "Extract", "Liquid"],
  "Hop Usage (purpose)": ["Bittering", "Aroma", "Both"],
  "Yeast Forms": ["Dry", "Liquid", "Slant", "Culture", "Slurry"],
  "Yeast Types": ["Ale", "Lager", "Hybrid", "Wheat", "Wine", "Champagne", "Other"],
  "Flocculation Types": ["Low", "Medium-Low", "Medium", "Medium-High", "High", "Very High"],
  "Misc Uses": ["Mash", "Boil", "Primary", "Secondary", "Bottling", "Sparge", "Flameout", "Steep"],
  "Misc Types": ["Water Agent", "Fining", "Other", "Spice", "Herb", "Flavor"],
  "Fermentable Types": ["Grain", "Sugar", "Liquid Extract", "Dry Extract", "Adjunct", "Other"],
  "Fermentable Grain Groups": [
    "Base", "Base (6-Row)", "Base (Maris Otter)", "Base (Munich)", "Base (Pilsner)", "Base (Wheat)",
    "Base (Vienna)", "Crystal/Caramel", "Roasted", "Acidulated",
  ],
  "Mash Step Types": ["Infusion", "Temperature", "Decoction"],
  "Fermentation Step Types": ["Primary", "Secondary", "Tertiary", "Conditioning", "Cold Crash", "Carbonation"],
} as const;

export function recipeEnumsText(): string {
  const body = Object.entries(ENUMS)
    .map(([title, vals]) => `${title}:\n${vals.map((v) => `- ${v}`).join("\n")}`)
    .join("\n\n");
  return (
    "RECIPE ENUM VALUES\n=====================================\n\n" +
    "These are the valid enum values you can use when creating recipes.\n\n" +
    body +
    "\n"
  );
}

type Rec = Record<string, any>;

export interface CreateRecipeInput {
  name: string;
  author?: string;
  recipe_type?: string;
  style_name?: string;
  batch_size?: number;
  boil_time?: number;
  fermentables?: Rec[];
  hops?: Rec[];
  yeasts?: Rec[];
  miscs?: Rec[];
  mash_steps?: Rec[];
  fermentation_temp?: number;
}

function newRecipeId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 22).toUpperCase();
}

const has = (o: Rec, keys: string[]) => keys.every((k) => o[k] !== undefined && o[k] !== null && o[k] !== "");

/** Builds importable Brewfather recipe JSON. Skipped (incomplete) ingredients are reported. */
export function buildRecipe(input: CreateRecipeInput): { recipe: Rec; skipped: string[] } {
  const name = input.name?.trim();
  if (!name) throw new Error("Recipe name is required");
  const type = input.recipe_type ?? "All Grain";
  if (!(ENUMS["Recipe Types"] as readonly string[]).includes(type)) {
    throw new Error(`Invalid recipe type '${type}'. Valid types: ${ENUMS["Recipe Types"].join(", ")}`);
  }
  const skipped: string[] = [];
  const recipe: Rec = {
    _id: newRecipeId(),
    name,
    author: input.author?.trim() || "MCP Generated",
    type,
    batchSize: input.batch_size ?? 21,
    boilTime: input.boil_time ?? 60,
    style: { name: input.style_name || "Custom Recipe" },
    fermentables: [],
    hops: [],
    yeasts: [],
    miscs: [],
  };

  for (const f of input.fermentables ?? []) {
    if (!has(f, ["name", "amount"])) { skipped.push(`fermentable ${JSON.stringify(f)}`); continue; }
    recipe.fermentables.push({
      name: f.name, type: f.type ?? "Grain", amount: Number(f.amount),
      ...(f.color ? { color: Number(f.color) } : {}),
    });
  }
  for (const h of input.hops ?? []) {
    if (!has(h, ["name", "amount", "alpha", "use", "time"])) { skipped.push(`hop ${JSON.stringify(h)}`); continue; }
    recipe.hops.push({
      name: h.name, type: h.type ?? "Pellet", amount: Number(h.amount), alpha: Number(h.alpha),
      use: h.use, time: Math.trunc(Number(h.time)),
    });
  }
  for (const y of input.yeasts ?? []) {
    if (!has(y, ["name", "amount", "form"])) { skipped.push(`yeast ${JSON.stringify(y)}`); continue; }
    recipe.yeasts.push({ name: y.name, type: y.type ?? "Ale", amount: Number(y.amount), form: y.form });
  }
  for (const m of input.miscs ?? []) {
    if (!has(m, ["name", "amount", "use"])) { skipped.push(`misc ${JSON.stringify(m)}`); continue; }
    recipe.miscs.push({
      name: m.name, amount: Number(m.amount), use: m.use,
      ...(m.time ? { time: Math.trunc(Number(m.time)) } : {}),
    });
  }
  if (input.mash_steps?.length) {
    recipe.mash = {
      name: "Custom Mash Schedule",
      steps: input.mash_steps.map((s) => {
        if (!has(s, ["stepTemp", "stepTime"])) throw new Error(`Mash step needs stepTemp and stepTime: ${JSON.stringify(s)}`);
        return { name: s.name ?? "", stepTemp: Number(s.stepTemp), stepTime: Number(s.stepTime), type: s.type ?? "Temperature" };
      }),
    };
  }
  if (input.fermentation_temp) {
    recipe.fermentation = {
      name: "Custom Fermentation Schedule",
      steps: [{ type: "Primary", stepTemp: input.fermentation_temp, stepTime: 14 }],
    };
  }
  return { recipe, skipped };
}

export function createRecipeText(input: CreateRecipeInput): string {
  const { recipe, skipped } = buildRecipe(input);
  return (
    `RECIPE JSON FOR BREWFATHER IMPORT\n====================================\n\n` +
    `Recipe Name: ${recipe.name}\nType: ${recipe.type}\nBatch Size: ${recipe.batchSize}L\nBoil Time: ${recipe.boilTime} minutes\n\n` +
    `Ingredients:\n- Fermentables: ${recipe.fermentables.length}\n- Hops: ${recipe.hops.length}\n` +
    `- Yeasts: ${recipe.yeasts.length}\n- Misc: ${recipe.miscs.length}\n\n` +
    (skipped.length ? `Skipped incomplete ingredients:\n${skipped.map((s) => `- ${s}`).join("\n")}\n\n` : "") +
    `IMPORT INSTRUCTIONS:\n1. Copy the JSON below\n2. In Brewfather, go to Recipes -> Import -> Brewfather JSON\n3. Paste the JSON and import\n\n` +
    `JSON:\n-----\n${JSON.stringify(recipe, null, 2)}\n\n` +
    `Note: Equipment profiles and calculated values (OG, FG, IBU, ABV) will be set by Brewfather after import.\n`
  );
}
