const guiConfig = require("../gui/web/tailwind.config.cjs");

module.exports = {
  ...guiConfig,
  // Tailwind reads this list because site.css loads the file through @config; it
  // is the only source entry for packages/ui, which lies outside website/.
  content: ["./src/**/*.{js,jsx}", "./scripts/**/*.{js,jsx}", "../packages/ui/src/**/*.{js,jsx}"],
};
