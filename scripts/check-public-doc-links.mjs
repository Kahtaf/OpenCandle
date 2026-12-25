#!/usr/bin/env node

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkUrlWithRetry } from "./check-public-doc-links-lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const docsDir = join(root, "website/dist");
const timeoutMs = Number(process.env.OPENCANDLE_LINK_CHECK_TIMEOUT_MS ?? 10_000);
const attempts = Number(process.env.OPENCANDLE_LINK_CHECK_ATTEMPTS ?? 3);
const retryDelayMs = Number(process.env.OPENCANDLE_LINK_CHECK_RETRY_DELAY_MS ?? 5_000);
const skippedHosts = new Set([
  // Drops connections from GitHub-hosted runners, so the check failed unrelated
  // PRs. The docs only link its homepage.
  "duckduckgo.com",
  "opencandle.app",
  "web.opencandle.app",
  "127.0.0.1",
  "localhost",
  "::1",
]);

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      files.push(...walk(path));
    } else {
      files.push(path);
    }
  }
  return files;
}

function extractUrls(path) {
  const extension = extname(path);
  if (![".html", ".md", ".txt", ".xml"].includes(extension)) return [];
  const content = readFileSync(path, "utf8");
  return [...content.matchAll(/https?:\/\/[^\s"'<>\\)\](]+/g)].map((match) =>
    match[0].replace(/(&quot;|[`.,;:])+$/g, ""),
  );
}

async function fetchWithTimeout(url, method) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method,
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "OpenCandle-doc-link-check/1.0" },
    });
  } finally {
    clearTimeout(timeout);
  }
}

function shouldSkipUrl(url) {
  const parsed = new URL(url);
  if (skippedHosts.has(parsed.hostname)) return true;
  if (parsed.hostname === "example.com" || parsed.hostname.endsWith(".example.com")) return true;
  return (
    parsed.pathname === "/" &&
    (parsed.hostname === "fonts.googleapis.com" || parsed.hostname === "fonts.gstatic.com")
  );
}

async function main() {
  const candidates = new Map();
  for (const file of walk(docsDir)) {
    for (const url of extractUrls(file)) {
      if (shouldSkipUrl(url)) continue;
      if (!candidates.has(url)) candidates.set(url, []);
      candidates.get(url).push(file);
    }
  }

  const failures = [];
  const unverified = [];
  for (const [url, files] of candidates) {
    const { outcome, detail } = await checkUrlWithRetry({
      url,
      fetchImpl: fetchWithTimeout,
      attempts,
      delayMs: retryDelayMs,
      onRetry: ({ attempt, detail }) => {
        console.warn(`Retrying ${url}: attempt ${attempt}/${attempts} ${detail}`);
      },
    });
    if (outcome === "ok") continue;
    const report = `${url} ${outcome}: ${detail}\n  ${files.join("\n  ")}`;
    (outcome === "unverified" ? unverified : failures).push(report);
  }

  // Another site being down says nothing about our docs, so it only warns.
  if (unverified.length > 0) {
    console.warn(`Could not verify ${unverified.length} public docs link(s):`);
    console.warn(unverified.join("\n\n"));
  }

  if (failures.length > 0) {
    console.error(`Public docs link check failed for ${failures.length} URL(s):`);
    console.error(failures.join("\n\n"));
    process.exit(1);
  }

  const verified = candidates.size - unverified.length;
  if (candidates.size > 0 && verified === 0) {
    // Nothing answered, so the network is the likely cause and nothing was checked.
    console.error("No public docs link could be verified.");
    process.exit(1);
  }

  console.log(`Checked ${verified} public docs external link(s).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
