import { Suspense } from "react";
import PluginPageScreen from "../../../../components/plugins/PluginPageScreen";

/**
 * Every Plugin page URL (Plugin API 2.12.0, ADR-0027, #146): /p/<plugin id> and every path below
 * it, behind the sign-in gate like every page (middleware.ts). PluginPageScreen reads the Plugin,
 * the path and the query from the URL, so the page stays mounted from one of its views to the next.
 */
export default function PluginPage() {
  return (
    <Suspense>
      <PluginPageScreen />
    </Suspense>
  );
}
