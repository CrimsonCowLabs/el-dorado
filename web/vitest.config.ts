import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Scoped to the pure-logic unit tests under lib/ plus (as of eodgooch/OpenTerminal#133) a handful of
// components/**/*.test.tsx files that server-render a widget via react-dom/server's
// renderToStaticMarkup to assert on static output (see CongressTradesWidget.test.tsx), which
// only needs Node. A test that has to click or type opts into happy-dom on its own with a
// `// @vitest-environment happy-dom` docblock and drives the widget through
// @testing-library/react (see OrderTicketWidget.warnings.test.tsx, #31); every other test
// keeps the "node" environment below. Widgets that drive lightweight-charts' imperative DOM
// API still aren't practical to unit test here.
// app/**/*.test.ts (as of eodgooch/OpenTerminal#233) calls route handlers directly with a stubbed fetch.
export default defineConfig({
  // jsx: "automatic" so the .tsx test above compiles to react/jsx-runtime calls (matching
  // Next's own React 19 JSX transform) instead of esbuild's classic-mode default, which
  // would otherwise require an explicit `import React from "react"` in every such file.
  esbuild: { jsx: "automatic" },
  // tsconfig's "@/*" path, which route handlers import through.
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    include: ["lib/**/*.test.ts", "store/**/*.test.ts", "components/**/*.test.tsx", "app/**/*.test.ts", "scripts/**/*.test.ts"],
    environment: "node",
  },
});
