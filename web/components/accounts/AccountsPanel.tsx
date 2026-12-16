"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * A steel panel on the Accounts page (#98), a Portfolio's Edit panel or New Portfolio's: its
 * title, a steel Close, and its body. Opened by the User it takes focus (its title), and Esc or
 * Close asks to close it (`onClose`); whoever opened it gives focus back.
 */
export default function AccountsPanel({
  title,
  autoFocus,
  onClose,
  children,
  ...data
}: {
  title: string;
  /** Take focus when it opens: it was opened by the User, not shown by the page. */
  autoFocus: boolean;
  /** Close, for Esc and the Close button; a panel without one stays open. */
  onClose?: () => void;
  children: ReactNode;
  [data: `data-${string}`]: string;
}) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (autoFocus) titleRef.current?.focus({ preventScroll: true });
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section
      className="so-panel accounts-panel"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !onClose || e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }}
      {...data}
    >
      <div className="so-panel-face">
        <div className="accounts-panel-head">
          <h2 ref={titleRef} id={titleId} tabIndex={-1} className="so-panel-title">
            {title}
          </h2>
          {onClose && (
            <button type="button" className="so-btn accounts-panel-close" onClick={onClose}>
              Close
            </button>
          )}
        </div>
        {children}
      </div>
    </section>
  );
}
