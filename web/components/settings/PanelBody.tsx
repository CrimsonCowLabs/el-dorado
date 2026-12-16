import type { ReactNode } from "react";

/** The body of a Settings item's panel (#85), under its title and above its foot, if any. */
export default function PanelBody({
  children,
  ...data
}: {
  children: ReactNode;
  [data: `data-${string}`]: string;
}) {
  return (
    <div className="so-panel-body settings-panel-body" {...data}>
      {children}
    </div>
  );
}
