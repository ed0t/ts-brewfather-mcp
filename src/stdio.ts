// stdio adapter: for local use with Claude Desktop / Claude Code (no HTTP, no auth token needed).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BrewfatherClient } from "./core/brewfather.js";
import { createServer } from "./core/tools.js";

const userId = process.env.BREWFATHER_API_USER_ID;
const apiKey = process.env.BREWFATHER_API_KEY;
if (!userId || !apiKey) {
  console.error("Set BREWFATHER_API_USER_ID and BREWFATHER_API_KEY");
  process.exit(1);
}
const server = createServer(new BrewfatherClient({ userId, apiKey }));
await server.connect(new StdioServerTransport());
