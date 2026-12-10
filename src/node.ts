// Standalone Node HTTP adapter (Node >= 20).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { configFromEnv, handleRequest, type Config } from "./core/handler.js";

async function toWebRequest(req: IncomingMessage, base: string): Promise<Request> {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v !== undefined) headers.set(k, v);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const chunks: Buffer[] = [];
  if (hasBody) for await (const c of req) chunks.push(c as Buffer);
  return new Request(new URL(req.url ?? "/", base), {
    method: req.method,
    headers,
    body: hasBody ? Buffer.concat(chunks) : undefined,
  });
}

async function sendWebResponse(res: ServerResponse, web: Response) {
  res.statusCode = web.status;
  web.headers.forEach((v, k) => res.setHeader(k, v));
  if (!web.body) return res.end();
  Readable.fromWeb(web.body as any).pipe(res);
}

export function createNodeServer(config: Config | null, fetchImpl?: typeof fetch): Server {
  return createServer(async (req, res) => {
    try {
      const webReq = await toWebRequest(req, `http://${req.headers.host ?? "localhost"}`);
      await sendWebResponse(res, await handleRequest(webReq, config, fetchImpl));
    } catch (e) {
      console.error(e);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: "Internal error" }));
    }
  });
}

// Run when executed directly (not when imported by tests).
if (import.meta.url === `file://${process.argv[1]}`) {
  const config = configFromEnv(process.env);
  if (!config) {
    console.error("Set BREWFATHER_API_USER_ID, BREWFATHER_API_KEY and MCP_AUTH_TOKEN");
    process.exit(1);
  }
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "127.0.0.1";
  createNodeServer(config).listen(port, host, () => console.log(`brewfather-mcp listening on http://${host}:${port}/mcp`));
}
