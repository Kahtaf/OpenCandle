import rateLimitedFixture from "../fixtures/coingecko/rate-limited.json";

export function okResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

export function rateLimited(retryAfter?: string) {
  return {
    ok: false,
    status: 429,
    statusText: "Too Many Requests",
    headers: {
      get: (name: string) => (name.toLowerCase() === "retry-after" ? (retryAfter ?? null) : null),
    },
    text: async () => JSON.stringify(rateLimitedFixture),
  };
}
