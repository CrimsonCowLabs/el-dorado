"use client";

import type { PluginPageProps } from "@crimsoncowlabs/el-dorado-plugin-api";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Component, useMemo, type ErrorInfo, type ReactNode } from "react";
import { WORKSPACE_PATH } from "../../lib/appPages";
import { useDisabledPlugins, type DisabledPlugins } from "../../lib/pluginAvailability";
import { pluginPageHref, pluginPageOf, type LoadedPluginPage } from "../../lib/pluginPages";
import { pluginsPageHref } from "../../lib/pluginsPage";
import { useIsAdmin } from "../../lib/useWebSession";
import PageFrame from "../PageFrame";
import { useLoadedPluginPages } from "../useShownPluginPages";

type BoundaryProps = { pluginId: string; label: string; resetKey: string; children: ReactNode };

/** Contains a Plugin page that throws while it renders to the page, so the TopBar keeps working.
 * Moving to another of the page's views tries it again. */
class PluginPageErrorBoundary extends Component<BoundaryProps, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[plugins] The "${this.props.pluginId}" Plugin's page failed:`, error, info.componentStack);
  }

  componentDidUpdate(prev: BoundaryProps) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="p-3 flex flex-col gap-2 items-start">
        <span className="down">
          {this.props.label} failed: {error.message}
        </span>
        <button className="dim hover:text-[var(--amber)]" onClick={() => this.setState({ error: null })}>
          Retry
        </button>
      </div>
    );
  }
}

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="p-3 flex flex-col gap-2">
      <h1 className="amber">{title}</h1>
      {children}
    </main>
  );
}

/**
 * What a Plugin page URL shows (ADR-0027, #146), given the Plugin pages that loaded and which
 * Plugins are switched off: the page itself, with the rest of the path and the query, or why not.
 */
export function PluginPageBody({
  pluginId,
  path,
  search,
  pages,
  disabled,
  admin,
  navigate,
}: {
  pluginId: string;
  path: readonly string[];
  /** The URL's query, without its "?". */
  search: string;
  /** Every loaded Plugin page, or undefined until the Plugins' web entries have run. */
  pages: readonly LoadedPluginPage[] | undefined;
  disabled: DisabledPlugins;
  admin: boolean;
  navigate: (href: string, replace: boolean) => void;
}) {
  const page = pages?.find((p) => p.pluginId === pluginId);

  // Stable for the page's life, so moving between its views never remounts what it draws.
  const PageLink = useMemo<PluginPageProps["Link"]>(
    () =>
      function PluginPageLink({ to, children, className, title }) {
        return (
          <Link href={pluginPageHref(pluginId, to)} className={className} title={title}>
            {children}
          </Link>
        );
      },
    [pluginId]
  );

  if (!pages) return <Notice title="Loading…" />;
  if (!page) {
    return (
      <Notice title="No such page">
        <p className="dim">
          No Plugin in this El Dorado has a page at /p/{pluginId}. <Link href={WORKSPACE_PATH} className="amber">Go to the Workspace</Link>
        </p>
      </Notice>
    );
  }
  if (!disabled) return <Notice title={page.label}><p className="dim">Loading…</p></Notice>;
  if (disabled.has(pluginId)) {
    return (
      <Notice title={page.label}>
        <p className="dim">
          This page&apos;s Plugin, {pluginId}, is switched off.{" "}
          {admin ? (
            <Link href={pluginsPageHref(pluginId)} className="amber">Switch it on on the Plugins page</Link>
          ) : (
            "An Admin can switch it on on the Plugins page."
          )}
        </p>
      </Notice>
    );
  }

  const props: PluginPageProps = {
    path,
    query: new URLSearchParams(search),
    href: (to) => pluginPageHref(pluginId, to),
    navigate: (to, options) => navigate(pluginPageHref(pluginId, to), options?.replace === true),
    Link: PageLink,
  };
  const Page = page.component;
  return (
    <PluginPageErrorBoundary pluginId={pluginId} label={page.label} resetKey={`${path.join("/")}?${search}`}>
      <Page {...props} />
    </PluginPageErrorBoundary>
  );
}

/** What a Plugin page URL, /p/<plugin id>/…, shows, in the frame every page but the Workspace has. */
export default function PluginPageScreen() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();
  const disabled = useDisabledPlugins((s) => s.disabled);
  const admin = useIsAdmin() === true;
  const pages = useLoadedPluginPages();
  const at = pluginPageOf(pathname) ?? { pluginId: "", path: [] };
  return (
    <PageFrame>
      <PluginPageBody
        pluginId={at.pluginId}
        path={at.path}
        search={search}
        pages={pages}
        disabled={disabled}
        admin={admin}
        navigate={(href, replace) => (replace ? router.replace(href) : router.push(href))}
      />
    </PageFrame>
  );
}
