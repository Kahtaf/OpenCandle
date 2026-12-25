const supportedNodeRange = "22.22.2+ or 24.x-26.x";

export function isSupportedNodeVersion(version) {
  const [majorRaw, minorRaw, patchRaw] = version.split(".");
  const major = Number(majorRaw);
  const minor = Number(minorRaw);
  const patch = Number(patchRaw);

  if (major === 22) return minor > 22 || (minor === 22 && patch >= 2);
  return major >= 24 && major < 27;
}

export function getUnsupportedNodeVersionMessage(version = process.versions.node) {
  if (isSupportedNodeVersion(version)) return null;

  return (
    `OpenCandle supports Node ${supportedNodeRange}. Current Node is ${version}.\n` +
    "Use a supported Node version; the repo default is Node 22.22.0 via `nvm use`.\n" +
    "After switching Node versions, reinstall dependencies under the active Node with `npm install` or rebuild native modules with `npm rebuild better-sqlite3`."
  );
}
