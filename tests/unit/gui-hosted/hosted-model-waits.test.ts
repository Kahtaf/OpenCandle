import { describe, expect, it } from "vitest";
import {
  waitForKeySaved,
  waitForModel,
  waitForModelText,
} from "../../../gui/hosted/tests/model-waits.mjs";

// User contract: when the app has already shown a model-provider error, the
// hosted live smoke fails at once with that error, instead of running out a
// 120-180 s wait and blaming the next expected text (#195, #224).

interface FakeSurface {
  count: number;
  text: string;
}

function fakePage(
  surfaces: Record<string, FakeSurface> = {},
  visibleText: string[] = [],
  keyFields: Record<string, number> = {},
) {
  return {
    getByRole(_role: string, { name }: { name: string }) {
      return { count: async () => keyFields[name] ?? 0 };
    },
    locator(selector: string) {
      const surface = Object.entries(surfaces).find(([slot]) => selector.includes(slot))?.[1];
      return {
        count: async () => surface?.count ?? 0,
        last: () => ({ innerText: async () => surface?.text ?? "" }),
      };
    },
    getByText(text: string) {
      return { count: async () => visibleText.filter((value) => value.includes(text)).length };
    },
  };
}

describe("hosted smoke model waits", () => {
  it("fails at once with the provider error a failed turn shows", async () => {
    const page = fakePage({
      "model-run-failed": {
        count: 1,
        text: "Model connection failed\nIncorrect API key provided: sk-…\nRetry",
      },
    });
    const started = Date.now();

    await expect(waitForModelText(page, "Stock quote", 5_000)).rejects.toThrow(
      "Model connection failed: Incorrect API key provided: sk-… (while waiting for visible text: Stock quote)",
    );
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("fails at once with a key-setup error", async () => {
    const page = fakePage({ "model-setup-error": { count: 1, text: "Key rejected by OpenAI" } });

    await expect(waitForModel(page, async () => false, 5_000, "enabled composer")).rejects.toThrow(
      "Model setup failed: Key rejected by OpenAI (while waiting for enabled composer)",
    );
  });

  it("resolves when the expected text appears and there is no provider error", async () => {
    await expect(
      waitForModelText(fakePage({}, ["Stock quote AAPL"]), "Stock quote", 1_000),
    ).resolves.toBeUndefined();
  });

  it("times out naming what it waited for when nothing shows", async () => {
    await expect(
      waitForModel(fakePage(), async () => false, 250, "at least 4 rows"),
    ).rejects.toThrow("Timed out waiting for at least 4 rows");
  });

  describe("waiting for a saved model key", () => {
    const KEY = "OpenAI API key";

    it("finishes when Settings reports the model ready, though the key form stays open", async () => {
      const page = fakePage({ 'data-requirement="ready"': { count: 1, text: "" } }, [], {
        [KEY]: 1,
      });
      await expect(waitForKeySaved(page, KEY, 1_000)).resolves.toBeUndefined();
    });

    it("finishes when the first-run dialog closes the key form", async () => {
      await expect(
        waitForKeySaved(fakePage({}, [], { [KEY]: 0 }), KEY, 1_000),
      ).resolves.toBeUndefined();
    });

    it("keeps waiting while the key form is open and the model is not ready", async () => {
      const page = fakePage({ 'data-requirement="api_key"': { count: 1, text: "" } }, [], {
        [KEY]: 1,
      });
      await expect(waitForKeySaved(page, KEY, 250)).rejects.toThrow(
        "Timed out waiting for OpenAI API key to be saved",
      );
    });

    it("stops early on a failure the caller detects", async () => {
      const page = fakePage({}, [], { [KEY]: 1 });
      await expect(
        waitForKeySaved(page, KEY, 5_000, { stopWhen: () => true }),
      ).resolves.toBeUndefined();
    });

    it("fails at once when the save is rejected", async () => {
      const page = fakePage({ "model-setup-error": { count: 1, text: "Key rejected" } }, [], {
        [KEY]: 1,
      });
      await expect(waitForKeySaved(page, KEY, 5_000)).rejects.toThrow(
        "Model setup failed: Key rejected (while waiting for OpenAI API key to be saved)",
      );
    });
  });
});
