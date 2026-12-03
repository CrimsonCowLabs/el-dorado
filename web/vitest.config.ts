import { defineConfig } from "vitest/config";

// Scoped to the pure-logic unit tests under lib/ plus (as of #133) a handful of
// components/**/*.test.tsx files that server-render a widget via react-dom/server's
// renderToStaticMarkup to assert on static output (see CongressTradesWidget.test.tsx) --
// still no DOM/jsdom/testing-library needed, since that approach only needs Node, not a
// browser environment. Most widgets still aren't practical to unit test here: they drive
// lightweight-charts' imperative DOM API, which renderToStaticMarkup can't exercise.
export default defineConfig({
  // jsx: "automatic" so the .tsx test above compiles to react/jsx-runtime calls (matching
  // Next's own React 19 JSX transform) instead of esbuild's classic-mode default, which
  // would otherwise require an explicit `import React from "react"` in every such file.
  esbuild: { jsx: "automatic" },
  test: {
    include: ["lib/**/*.test.ts", "components/**/*.test.tsx", "scripts/**/*.test.ts"],
    environment: "node",
  },
});
