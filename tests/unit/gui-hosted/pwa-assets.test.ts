import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { configuredRelayOrigin } from "../../../gui/hosted/vite.config.js";

const root = resolve(import.meta.dirname, "../../..");

describe("hosted PWA assets", () => {
  it("deploys as a private-preview SPA so direct application routes load the shell", () => {
    const wrangler = JSON.parse(readFileSync(resolve(root, "gui/hosted/wrangler.jsonc"), "utf8"));
    expect(wrangler).toMatchObject({
      name: "opencandle-web",
      workers_dev: false,
      preview_urls: false,
      assets: {
        directory: "./dist",
        not_found_handling: "single-page-application",
      },
    });
  });

  it("keeps production relay traffic same-origin and admits only loopback development origins", () => {
    expect(configuredRelayOrigin("https://web.opencandle.app/v1/provider-fetch")).toBe("");
    expect(configuredRelayOrigin("http://127.0.0.1:8787/v1/provider-fetch")).toBe(
      "http://127.0.0.1:8787",
    );
    expect(configuredRelayOrigin("javascript:alert(1)")).toBe("");
    expect(configuredRelayOrigin("ftp://localhost/v1/provider-fetch")).toBe("");
    expect(configuredRelayOrigin("https://relay.example/v1/provider-fetch")).toBe("");
    expect(configuredRelayOrigin("not a URL")).toBe("");
  });

  it("ships the cross-origin isolation and cache headers required by WebContainer", () => {
    const headers = readFileSync(resolve(root, "gui/hosted/public/_headers"), "utf8");
    const viteConfig = readFileSync(resolve(root, "gui/hosted/vite.config.js"), "utf8");
    expect(headers).toContain("Cross-Origin-Embedder-Policy: require-corp");
    expect(headers).toContain("Cross-Origin-Opener-Policy: same-origin");
    expect(headers).toContain("Content-Security-Policy:");
    expect(headers).toContain("default-src 'self'");
    expect(headers).toContain("'wasm-unsafe-eval'");
    expect(headers).not.toContain("script-src 'self' 'unsafe-eval'");
    expect(headers).not.toContain("challenges.cloudflare.com");
    expect(viteConfig).not.toContain("challenges.cloudflare.com");
    expect(headers).toMatch(
      /frame-src https:\/\/stackblitz\.com https:\/\/\*\.webcontainer-api\.io/,
    );
    expect(headers).toContain("connect-src 'self'");
    expect(headers).toContain("https://api.coingecko.com");
    expect(headers).toContain("https://www.alphavantage.co");
    expect(headers).toContain("https://gamma-api.polymarket.com");
    expect(headers).toMatch(/connect-src[^;]*https:\/\/ticker-line\.com/);
    expect(viteConfig).toMatch(/connect-src[^;]*https:\/\/ticker-line\.com/);
    expect(headers).toContain("https://*.webcontainer-api.io");
    expect(headers).toContain("object-src 'none'");
    expect(headers).toContain("frame-ancestors 'none'");
    expect(headers).toContain("Referrer-Policy: strict-origin-when-cross-origin");
    expect(headers).not.toContain("Referrer-Policy: no-referrer");
    expect(headers).toContain("/runtime/*");
    expect(headers).toContain("Cache-Control: public, max-age=31536000, immutable");
  });
});
