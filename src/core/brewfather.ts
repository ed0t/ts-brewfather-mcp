export const BASE_URL = "https://api.brewfather.app/v2";

export interface Credentials {
  userId: string;
  apiKey: string;
}

export class BrewfatherError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Query = Record<string, string | number | boolean | undefined>;

/** Thin Brewfather API client (HTTP basic auth, JSON). */
export class BrewfatherClient {
  private authHeader: string;

  constructor(
    creds: Credentials,
    private fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {
    this.authHeader = "Basic " + btoa(`${creds.userId}:${creds.apiKey}`);
  }

  buildUrl(path: string, query?: Query): string {
    const url = new URL(`${BASE_URL}/${path}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== false) url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  private async request(method: string, url: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        Authorization: this.authHeader,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new BrewfatherError(res.status, `Brewfather API ${method} returned ${res.status}: ${text.slice(0, 500)}`);
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  get(path: string, query?: Query) {
    return this.request("GET", this.buildUrl(path, query));
  }

  /** PATCH is a shallow merge: top-level fields replace, arrays are replaced whole. */
  patch(path: string, data: Record<string, unknown>) {
    return this.request("PATCH", this.buildUrl(path), data);
  }
}
