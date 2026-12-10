// Polling waits for the hosted browser smoke (hosted-pwa.e2e.mjs), kept in
// their own module so the fail-fast behaviour is unit-tested
// (tests/unit/gui-hosted/hosted-model-waits.test.ts).

export async function waitFor(check, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

// A provider error the app has already shown the user: the key-setup error
// band, or the "Model connection failed" panel a failed turn leaves.
export async function modelFailure(page) {
  const surfaces = [
    ["Model setup failed", page.locator('[data-slot="model-setup-error"]')],
    ["Model connection failed", page.locator('[data-slot="model-run-failed"]')],
  ];
  for (const [label, locator] of surfaces) {
    if ((await locator.count()) === 0) continue;
    const text = await locator.last().innerText({ timeout: 1_000 }).catch(() => "");
    return `${label}: ${text.replace(/^Model connection failed\s*/, "").split("\n")[0].trim()}`;
  }
  return null;
}

// waitFor for a live model step: a provider error shown in the UI ends the
// wait at once with that error rather than running out the timeout.
export async function waitForModel(page, check, timeoutMs, label) {
  await waitFor(
    async () => {
      const failure = await modelFailure(page);
      if (failure) throw new Error(`${failure} (while waiting for ${label})`);
      return check();
    },
    timeoutMs,
    label,
  );
}

export async function waitForModelText(page, text, timeoutMs) {
  await waitForModel(
    page,
    async () => (await page.getByText(text, { exact: false }).count()) > 0,
    timeoutMs,
    `visible text: ${text}`,
  );
}
