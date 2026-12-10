import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addUnreleasedSection,
  createReleaseDeps,
  readChangelogFragments,
  releaseChangelog,
  updateChangelogForRelease,
} from "../../../scripts/release-lib.mjs";

function makeTempChangelog(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "vantage-release-lib-"));
  const path = join(dir, "CHANGELOG.md");
  writeFileSync(path, content);
  return path;
}

function makeReleaseDir(changelog: string, fragments: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "opencandle-release-fragments-"));
  writeFileSync(join(dir, "CHANGELOG.md"), changelog);
  mkdirSync(join(dir, "changelog.d"));
  for (const [name, content] of Object.entries(fragments)) {
    writeFileSync(join(dir, "changelog.d", name), content);
  }
  return dir;
}

const README = "# Changelog fragments\n\nOne file per PR.\n";

describe("release-lib", () => {
  it("replaces the unreleased heading with a versioned release heading", () => {
    const path = makeTempChangelog("# Changelog\n\n## [Unreleased]\n\n- Pending item\n");

    updateChangelogForRelease(path, "0.2.0", "2026-03-30");

    expect(readFileSync(path, "utf-8")).toBe(
      "# Changelog\n\n## [0.2.0] - 2026-03-30\n\n- Pending item\n",
    );
  });

  it("re-inserts the unreleased section at the top of the changelog", () => {
    const path = makeTempChangelog("# Changelog\n\n## [0.2.0] - 2026-03-30\n\n- Released item\n");

    addUnreleasedSection(path);

    expect(readFileSync(path, "utf-8")).toBe(
      "# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-03-30\n\n- Released item\n",
    );
  });
});

describe("changelog fragments", () => {
  it("reads entries newest issue number first, skipping the README and dotfiles", () => {
    const dir = makeReleaseDir("# Changelog\n\n## [Unreleased]\n", {
      "README.md": README,
      ".gitkeep": "",
      "99-older-fix.md": "Older fix sentence.\n",
      "407-gui-server-crash.md": "First entry of 407.\n\nSecond entry of 407.\n",
      "1010-newest.md": "Newest entry.\n",
      "407-another-slug.md": "Same number, earlier slug.\n",
    });

    const fragments = readChangelogFragments(join(dir, "changelog.d"));

    expect(fragments.map((fragment: { name: string }) => fragment.name)).toEqual([
      "1010-newest.md",
      "407-another-slug.md",
      "407-gui-server-crash.md",
      "99-older-fix.md",
    ]);
    expect(fragments.flatMap((fragment: { entries: string[] }) => fragment.entries)).toEqual([
      "Newest entry.",
      "Same number, earlier slug.",
      "First entry of 407.",
      "Second entry of 407.",
      "Older fix sentence.",
    ]);
  });

  it("reads every non-blank line as its own entry and drops a stray bullet marker", () => {
    const dir = makeReleaseDir("# Changelog\n\n## [Unreleased]\n", {
      "12-lines.md":
        "First entry.\nSecond entry right below.\n \t\n- A third entry with a bullet.\r\n",
    });

    const [fragment] = readChangelogFragments(join(dir, "changelog.d"));

    expect(fragment.entries).toEqual([
      "First entry.",
      "Second entry right below.",
      "A third entry with a bullet.",
    ]);
  });

  it("rejects a file that is not a .md fragment instead of leaving it behind", () => {
    for (const name of ["301-upper.MD", "302-note.txt"]) {
      const dir = makeReleaseDir("# Changelog\n\n## [Unreleased]\n", { [name]: "An entry.\n" });

      expect(() => readChangelogFragments(join(dir, "changelog.d"))).toThrow(name);
    }
  });

  it("rejects an empty fragment instead of silently dropping it", () => {
    const dir = makeReleaseDir("# Changelog\n\n## [Unreleased]\n", { "5-empty.md": "\n\n" });

    expect(() => readChangelogFragments(join(dir, "changelog.d"))).toThrow(/5-empty\.md/);
  });

  it("treats a missing changelog.d directory as no fragments", () => {
    const dir = mkdtempSync(join(tmpdir(), "opencandle-release-nofragments-"));

    expect(readChangelogFragments(join(dir, "changelog.d"))).toEqual([]);
  });

  it("folds fragments above the existing unreleased bullets and removes the fragment files", () => {
    const dir = makeReleaseDir(
      "# Changelog\n\n## [Unreleased]\n\n- Existing unreleased bullet.\n\n## [0.1.0] - 2026-01-01\n\n- Old.\n",
      {
        "README.md": README,
        "20-second.md": "Fragment twenty.\n",
        "30-third.md": "Fragment thirty A.\n\nFragment thirty B.\n",
      },
    );

    const removed = releaseChangelog({ cwd: dir, version: "0.2.0", date: "2026-12-10" });

    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf-8")).toBe(
      "# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-12-10\n\n" +
        "- Fragment thirty A.\n\n- Fragment thirty B.\n\n- Fragment twenty.\n\n" +
        "- Existing unreleased bullet.\n\n## [0.1.0] - 2026-01-01\n\n- Old.\n",
    );
    expect(removed).toEqual(["changelog.d/30-third.md", "changelog.d/20-second.md"]);
    expect(existsSync(join(dir, "changelog.d", "30-third.md"))).toBe(false);
    expect(existsSync(join(dir, "changelog.d", "20-second.md"))).toBe(false);
    expect(existsSync(join(dir, "changelog.d", "README.md"))).toBe(true);
  });

  it("folds fragments into an empty unreleased section", () => {
    const dir = makeReleaseDir("# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n", {
      "7-only.md": "Only entry.\n",
    });

    releaseChangelog({ cwd: dir, version: "0.2.0", date: "2026-12-10" });

    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf-8")).toBe(
      "# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-12-10\n\n- Only entry.\n\n## [0.1.0] - 2026-01-01\n",
    );
  });

  it("keeps dollar signs in entries literal", () => {
    const dir = makeReleaseDir("# Changelog\n\n## [Unreleased]\n", {
      "8-money.md": "Prices like $100 and $& and $' stay literal.\n",
    });

    releaseChangelog({ cwd: dir, version: "0.2.0", date: "2026-12-10" });

    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf-8")).toContain(
      "- Prices like $100 and $& and $' stay literal.\n",
    );
  });

  it("releases cleanly with an empty changelog.d", () => {
    const changelog = "# Changelog\n\n## [Unreleased]\n\n- Existing.\n";
    const dir = makeReleaseDir(changelog, { "README.md": README });

    const removed = releaseChangelog({ cwd: dir, version: "0.2.0", date: "2026-12-10" });

    expect(removed).toEqual([]);
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf-8")).toBe(
      "# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-12-10\n\n- Existing.\n",
    );
  });

  it("leaves CHANGELOG.md and fragments untouched when a fragment is invalid", () => {
    const changelog = "# Changelog\n\n## [Unreleased]\n\n- Existing.\n";
    const dir = makeReleaseDir(changelog, { "1-good.md": "Good.\n", "2-empty.md": "" });

    expect(() => releaseChangelog({ cwd: dir, version: "0.2.0", date: "2026-12-10" })).toThrow(
      /2-empty\.md/,
    );
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf-8")).toBe(changelog);
    expect(existsSync(join(dir, "changelog.d", "1-good.md"))).toBe(true);
  });

  it("stages the fragment deletions in the release commit", () => {
    const dir = makeReleaseDir("# Changelog\n\n## [Unreleased]\n\n- Existing.\n", {
      "README.md": README,
      "41-one.md": "One.\n",
      "42-two.md": "Two.\n",
    });
    writeFileSync(join(dir, "package.json"), '{"name":"x","version":"0.1.0"}\n');
    writeFileSync(join(dir, "package-lock.json"), '{"name":"x","version":"0.1.0"}\n');
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
      return result.stdout.trim();
    };
    git("init", "--quiet");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    git("add", ".");
    git("commit", "--quiet", "-m", "base");

    const deps = createReleaseDeps({ cwd: dir });
    deps.markChangelogReleased("0.2.0", "2026-12-10");
    expect(deps.commitCandidate("0.2.0")).toBe(0);

    expect(git("status", "--porcelain")).toBe("");
    expect(git("show", "--name-status", "--format=", "HEAD").split("\n").sort()).toEqual([
      "D\tchangelog.d/41-one.md",
      "D\tchangelog.d/42-two.md",
      "M\tCHANGELOG.md",
    ]);
    expect(git("ls-files", "changelog.d")).toBe("changelog.d/README.md");
  });
});
