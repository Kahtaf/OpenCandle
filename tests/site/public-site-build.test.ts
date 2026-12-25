import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import postcss from "postcss";
import { beforeAll, describe, expect, it } from "vitest";

const root = process.cwd();

describe("public site build contract", () => {
  beforeAll(() => {
    if (!existsSync(join(root, "website/dist/index.html"))) {
      throw new Error(
        "website/dist is missing. Run `npm run test:site` (which builds the site before " +
          "running these tests) instead of invoking this file directly through the unit project.",
      );
    }
  });

  it("preserves static metadata and assets without publishing raw Markdown source", async () => {
    for (const file of [
      "website/dist/robots.txt",
      "website/dist/sitemap.xml",
      "website/dist/llms.txt",
      "website/dist/llms-full.txt",
      "website/dist/assets/logo.svg",
      "website/dist/assets/gui-demo.mp4",
      "website/dist/assets/tui-demo.mp4",
      "website/dist/assets/gui-demo-poster.png",
      "website/dist/assets/tui-demo-poster.png",
      "website/dist/assets/source-icons/fred.svg",
      "website/dist/favicon.ico",
    ]) {
      await expect(
        access(join(root, file)),
        `${file} should be generated`,
      ).resolves.toBeUndefined();
    }

    // Those sources are published under their demo names above; shipping the
    // source directory as well would double ~15 MB of video in every deploy.
    await expect(access(join(root, "website/dist/assets/video"))).rejects.toThrow();

    const docsHtml = await readFile(join(root, "website/dist/docs/index.html"), "utf8");
    const sitemap = await readFile(join(root, "website/dist/sitemap.xml"), "utf8");

    expect(docsHtml).not.toContain('type="text/markdown"');
    expect(sitemap).not.toContain(".md");
    await expect(access(join(root, "website/dist/docs/index.md"))).rejects.toThrow();
  });

  it("dates each docs page by its last source commit, never by the build", async () => {
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, TZ: "UTC" },
      }).trim();
    // A shallow checkout cannot tell when a file last changed, so no date is shown.
    const shallow = git("rev-parse", "--is-shallow-repository") === "true";
    const sitemap = await readFile(join(root, "website/dist/sitemap.xml"), "utf8");

    for (const [source, output] of [
      ["SECURITY.md", "docs/security.html"],
      ["CONTRIBUTING.md", "docs/contributing.html"],
      ["docs/tui.md", "docs/tui.html"],
    ]) {
      const changed = shallow
        ? undefined
        : git("log", "-1", "--format=%cd", "--date=format-local:%Y-%m-%d", "--", source);
      const html = await readFile(join(root, "website/dist", output), "utf8");
      const { document } = new JSDOM(html).window;
      const article = JSON.parse(
        document.querySelector('script[type="application/ld+json"]')?.textContent ?? "{}",
      );
      const lastmod = sitemap.match(
        new RegExp(`/${output}</loc>(?:<lastmod>([^<]*)</lastmod>)?</url>`),
      );

      expect(document.querySelector("article time")?.textContent, source).toBe(changed);
      expect(article.dateModified, source).toBe(changed);
      expect(article.datePublished, source).toBeUndefined();
      expect(lastmod, source).not.toBeNull();
      expect(lastmod?.[1], source).toBe(changed);
    }

    // Nothing records when these change, so they carry no date at all.
    const home = await readFile(join(root, "website/dist/index.html"), "utf8");
    expect(home).not.toContain("dateModified");
    expect(sitemap).toContain("<url><loc>https://opencandle.app/</loc></url>");
    for (const file of ["llms.txt", "llms-full.txt"]) {
      const text = await readFile(join(root, "website/dist", file), "utf8");
      expect(text, file).not.toMatch(/^Last updated:/m);
    }

    // The deploy needs full history to read those commit dates.
    const pages = readFileSync(join(root, ".github/workflows/pages.yml"), "utf8");
    expect(pages).toMatch(/actions\/checkout@v\d+\s+with:\s+(?:#.*\s+)?fetch-depth: 0/);
  });

  it("advertises exactly one canonical URL per page and links only to those URLs", async () => {
    // Search Console buckets every URL whose canonical points elsewhere as an
    // alternate page, so the canonical, the sitemap, and internal links have to
    // agree on one address per page. A self-link to a non-canonical address
    // (/index.html) creates that bucket on its own.
    const siteOrigin = "https://opencandle.app";
    const distDir = join(root, "website/dist");
    const sitemap = await readFile(join(distDir, "sitemap.xml"), "utf8");
    const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);

    expect(new Set(sitemapUrls).size).toBe(sitemapUrls.length);

    const htmlFiles = [
      "index.html",
      ...(await readdir(join(distDir, "docs")))
        .filter((file) => file.endsWith(".html"))
        .sort()
        .map((file) => `docs/${file}`),
    ];

    const pages = new Map<
      string,
      { html: string; servedUrl: string; canonical: string | null; hrefs: string[] }
    >();
    const parser = new new JSDOM().window.DOMParser();
    for (const file of htmlFiles) {
      const html = await readFile(join(distDir, file), "utf8");
      const servedUrl = file === "index.html" ? `${siteOrigin}/` : `${siteOrigin}/${file}`;
      const document = parser.parseFromString(html, "text/html");
      const canonical =
        document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null;
      const hrefs = [...document.querySelectorAll("a[href]")].map(
        (anchor) => anchor.getAttribute("href") ?? "",
      );
      pages.set(file, { html, servedUrl, canonical, hrefs });
    }

    const redirectStubs = [...pages].filter(([, page]) =>
      page.html.includes('http-equiv="refresh"'),
    );
    expect(redirectStubs.length).toBeGreaterThan(0);

    for (const [file, page] of pages) {
      if (redirectStubs.some(([stubFile]) => stubFile === file)) {
        expect(page.canonical, `${file} should point its canonical at the new page`).not.toBe(
          page.servedUrl,
        );
        continue;
      }

      expect(page.canonical, `${file} should canonicalize to its own served URL`).toBe(
        page.servedUrl,
      );
      expect(sitemapUrls, `${file} should be listed once in the sitemap`).toContain(page.servedUrl);
    }

    const linkedNonCanonical = new Set<string>();
    for (const [file, page] of pages) {
      const pageUrl = new URL(page.servedUrl);
      for (const href of page.hrefs) {
        if (href.startsWith("#") || /^[a-z]+:/i.test(href)) continue;
        const resolved = new URL(href, pageUrl);
        resolved.hash = "";
        const linked = resolved.href;
        if (
          sitemapUrls.includes(linked) ||
          redirectStubs.some(([, stub]) => stub.servedUrl === linked)
        ) {
          continue;
        }
        linkedNonCanonical.add(`${file} links ${href}`);
      }
    }

    expect([...linkedNonCanonical]).toEqual([]);
  });

  it("publishes a 1200x630 social preview image", async () => {
    const homeHtml = await readFile(join(root, "website/dist/index.html"), "utf8");
    const homeDocument = new JSDOM(homeHtml, { url: "https://opencandle.app/" }).window.document;
    const socialImage =
      homeDocument.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? "";
    const socialImageBytes = await readFile(
      join(root, "website/dist/assets/opencandle-social-card.png"),
    );

    expect(socialImage).toBe("https://opencandle.app/assets/opencandle-social-card.png");
    expect(socialImageBytes.readUInt32BE(16)).toBe(1200);
    expect(socialImageBytes.readUInt32BE(20)).toBe(630);
  });

  it("copies docs images into the site and references them from docs pages", async () => {
    for (const image of [
      "website/dist/docs/images/gui-chat-research.png",
      "website/dist/docs/images/gui-symbol-page.png",
      "website/dist/docs/images/gui-portfolio.png",
    ]) {
      await expect(access(join(root, image)), `${image} should be copied`).resolves.toBeUndefined();
    }

    const guiQuickstartHtml = await readFile(
      join(root, "website/dist/docs/gui-quickstart.html"),
      "utf8",
    );
    expect(guiQuickstartHtml).toContain("images/gui-chat-research.png");
  });

  it("renders GitHub-flavored Markdown features through the parser pipeline", async () => {
    const tuiHtml = await readFile(join(root, "website/dist/docs/tui.html"), "utf8");
    const buildToolHtml = await readFile(join(root, "website/dist/docs/build-a-tool.html"), "utf8");

    expect(tuiHtml).toContain("<table>");
    expect(tuiHtml).toContain("<thead>");
    expect(buildToolHtml).toContain("<pre><code");
    expect(buildToolHtml).toContain("contains-task-list");
  });

  it("gives short and duplicate documentation summaries distinct search snippets", async () => {
    const pages = [
      "index",
      "gui-quickstart",
      "hosted-pwa",
      "data-sources",
      "contributing",
      "security",
    ];
    const descriptions = await Promise.all(
      pages.map(async (page) => {
        const html = await readFile(join(root, `website/dist/docs/${page}.html`), "utf8");
        return new JSDOM(html).window.document
          .querySelector('meta[name="description"]')
          ?.getAttribute("content");
      }),
    );

    for (const description of descriptions) {
      expect(description?.length).toBeGreaterThanOrEqual(70);
      expect(description?.length).toBeLessThanOrEqual(160);
    }
    expect(new Set(descriptions).size).toBe(descriptions.length);
  });

  it("renders the homepage switchable product demos", async () => {
    const homeHtml = await readFile(join(root, "website/dist/index.html"), "utf8");

    expect(homeHtml).toContain('data-surface-demo=""');
    expect(homeHtml).toContain('data-surface-tab="tui"');
    expect(homeHtml).toContain('data-surface-tab="gui"');
    expect(homeHtml).toContain('data-surface-video="tui"');
    expect(homeHtml).toContain('data-surface-video="gui"');
    expect(homeHtml.match(/controls=""/g)).toHaveLength(2);
    expect(homeHtml).not.toMatch(/<img[^>]+src="https?:\/\//);
    expect(homeHtml).not.toContain("autoplay");
    expect(homeHtml).toContain("npx opencandle@latest gui");
  });

  it("starts the answer comparison on the first of three tabs", async () => {
    const homeHtml = await readFile(join(root, "website/dist/index.html"), "utf8");
    const homeDocument = new JSDOM(homeHtml, { url: "https://opencandle.app/" }).window.document;
    const comparison = homeDocument.querySelector(".answer-comparison");
    const tablist = comparison?.querySelector('[role="tablist"]');
    const tabs = [...(tablist?.querySelectorAll('[role="tab"]') ?? [])];
    const panels = [...(comparison?.querySelectorAll('[role="tabpanel"]') ?? [])];

    expect(tablist?.getAttribute("aria-label")).toBe("Compare answers");
    expect(tabs).toHaveLength(3);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(panels).toHaveLength(3);
    expect(panels[0]?.hasAttribute("hidden")).toBe(false);
    expect(panels[1]?.hasAttribute("hidden")).toBe(true);
    expect(panels[2]?.hasAttribute("hidden")).toBe(true);
    expect(comparison?.textContent).not.toMatch(/kahtaf/i);
  });

  it("hides the desktop top bar where the mobile app header takes over", async () => {
    const siteCss = await readFile(join(root, "website/src/site.css"), "utf8");
    const displayRules: { selector: string; display: string; narrow: boolean }[] = [];
    postcss.parse(siteCss).walkDecls("display", (declaration) => {
      const rule = declaration.parent as postcss.Rule;
      const container = rule.parent as postcss.AtRule;
      for (const selector of rule.selectors) {
        if (!selector.endsWith(".product-topbar")) continue;
        displayRules.push({
          selector,
          display: declaration.value,
          narrow: container.name === "container" && container.params.includes("max-width: 600px"),
        });
      }
    });

    // Same selector and layer, later in the file: the narrow rule wins the cascade.
    expect(displayRules).toEqual([
      { selector: ".product-mock .product-topbar", display: "flex", narrow: false },
      { selector: ".product-mock .product-topbar", display: "none", narrow: true },
    ]);
  });

  it("switches product demos with arrow keys without scrolling the page", async () => {
    const manifest = JSON.parse(
      await readFile(join(root, "website/dist/.vite/manifest.json"), "utf8"),
    );
    const entryClient = await readFile(
      join(root, "website/dist", manifest["src/entry-client.jsx"].file),
      "utf8",
    );
    const dom = new JSDOM(
      `<!doctype html>
      <html>
        <body>
          <div data-surface-command>
            <code data-surface-command-text>npx opencandle@latest gui</code>
            <button data-command-copy>Copy</button>
          </div>
          <div data-surface-demo data-surface-active="gui">
            <div role="tablist">
              <button data-surface-tab="gui" aria-selected="true" tabindex="0">Browser</button>
              <button data-surface-tab="tui" aria-selected="false" tabindex="-1">Terminal</button>
            </div>
            <div data-surface-flipper>
              <div data-surface-panel="gui" aria-hidden="false">
                <video data-surface-video="gui" src="gui.mp4"></video>
              </div>
              <div data-surface-panel="tui" aria-hidden="true" inert>
                <video data-surface-video="tui" data-src="tui.mp4"></video>
              </div>
            </div>
          </div>
        </body>
      </html>`,
      { runScripts: "outside-only", url: "https://opencandle.app/" },
    );

    Object.defineProperty(dom.window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener() {},
      }),
    });
    Object.defineProperties(dom.window.HTMLMediaElement.prototype, {
      load: { configurable: true, value() {} },
      pause: { configurable: true, value() {} },
      play: { configurable: true, value: () => Promise.resolve() },
    });
    let copiedCommand = "";
    Object.defineProperty(dom.window.navigator, "clipboard", {
      configurable: true,
      value: {
        writeText(value: string) {
          copiedCommand = value;
          return Promise.resolve();
        },
      },
    });

    dom.window.eval(entryClient);
    const browserTab = dom.window.document.querySelector<HTMLButtonElement>(
      '[data-surface-tab="gui"]',
    );
    const terminalTab = dom.window.document.querySelector<HTMLButtonElement>(
      '[data-surface-tab="tui"]',
    );
    const event = new dom.window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowRight",
    });

    browserTab?.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(terminalTab?.getAttribute("aria-selected")).toBe("true");
    expect(dom.window.document.activeElement).toBe(terminalTab);
    expect(
      dom.window.document.querySelector<HTMLElement>("[data-surface-demo]")?.dataset.surfaceActive,
    ).toBe("tui");
    expect(
      dom.window.document
        .querySelector<HTMLElement>('[data-surface-panel="gui"]')
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(
      dom.window.document
        .querySelector<HTMLElement>('[data-surface-panel="tui"]')
        ?.getAttribute("aria-hidden"),
    ).toBe("false");
    expect(
      dom.window.document
        .querySelector<HTMLElement>('[data-surface-panel="gui"]')
        ?.hasAttribute("inert"),
    ).toBe(true);
    expect(
      dom.window.document
        .querySelector<HTMLElement>('[data-surface-panel="tui"]')
        ?.hasAttribute("inert"),
    ).toBe(false);
    expect(dom.window.document.querySelector("[data-surface-command-text]")?.textContent).toBe(
      "npx opencandle@latest",
    );

    dom.window.document
      .querySelector<HTMLButtonElement>("[data-command-copy]")
      ?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    await Promise.resolve();

    expect(copiedCommand).toBe("npx opencandle@latest");
  });

  it("shows one comparison chat at a time with keyboard-accessible icon tabs", async () => {
    const manifest = JSON.parse(
      await readFile(join(root, "website/dist/.vite/manifest.json"), "utf8"),
    );
    const entryClient = await readFile(
      join(root, "website/dist", manifest["src/entry-client.jsx"].file),
      "utf8",
    );
    const dom = new JSDOM(
      `<!doctype html>
      <html>
        <body>
          <div data-answer-tabs>
            <div role="tablist">
              <button data-answer-tab="chatgpt" aria-selected="true" tabindex="0">ChatGPT</button>
              <button data-answer-tab="claude" aria-selected="false" tabindex="-1">Claude</button>
              <button data-answer-tab="opencandle" aria-selected="false" tabindex="-1">OpenCandle</button>
            </div>
            <div data-answer-panel="chatgpt">ChatGPT answer</div>
            <div data-answer-panel="claude" hidden>Claude answer</div>
            <div data-answer-panel="opencandle" hidden>OpenCandle answer</div>
          </div>
        </body>
      </html>`,
      { runScripts: "outside-only", url: "https://opencandle.app/" },
    );

    dom.window.eval(entryClient);
    const chatgptTab = dom.window.document.querySelector<HTMLButtonElement>(
      '[data-answer-tab="chatgpt"]',
    );
    const claudeTab = dom.window.document.querySelector<HTMLButtonElement>(
      '[data-answer-tab="claude"]',
    );
    const opencandleTab = dom.window.document.querySelector<HTMLButtonElement>(
      '[data-answer-tab="opencandle"]',
    );
    const event = new dom.window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowRight",
    });

    chatgptTab?.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(claudeTab?.getAttribute("aria-selected")).toBe("true");
    expect(dom.window.document.activeElement).toBe(claudeTab);
    expect(
      dom.window.document.querySelector<HTMLElement>('[data-answer-panel="chatgpt"]')?.hidden,
    ).toBe(true);
    expect(
      dom.window.document.querySelector<HTMLElement>('[data-answer-panel="claude"]')?.hidden,
    ).toBe(false);

    opencandleTab?.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));

    expect(opencandleTab?.getAttribute("aria-selected")).toBe("true");
    expect(
      dom.window.document.querySelector<HTMLElement>('[data-answer-panel="opencandle"]')?.hidden,
    ).toBe(false);
  });
});
