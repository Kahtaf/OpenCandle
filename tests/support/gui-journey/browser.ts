import { type Browser, chromium } from "playwright-core";
import { resolveChromiumExecutable } from "../gui/browser-helpers.js";

export async function launchJourneyBrowser(): Promise<Browser> {
  return chromium.launch({ executablePath: resolveChromiumExecutable(), headless: true });
}
