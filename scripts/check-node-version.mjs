import { getUnsupportedNodeVersionMessage } from "./check-node-version-lib.mjs";

const nodeVersionMessage = getUnsupportedNodeVersionMessage();
if (nodeVersionMessage) {
  console.error(nodeVersionMessage);
  process.exit(1);
}

try {
  // Imported only after the version check: supported Node versions strip its types.
  const { ensureOpenCandleNativeDependencies } = await import(
    "../src/infra/native-dependencies.ts"
  );
  await ensureOpenCandleNativeDependencies();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
