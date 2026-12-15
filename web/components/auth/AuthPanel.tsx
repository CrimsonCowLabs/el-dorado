import type { FormEvent, ReactNode } from "react";
import AuthScreen from "./AuthScreen";

/**
 * The signed-out pages' panel (#74): a steel frame round a matte face, its title the page's
 * heading, on AuthScreen with `aside` beside it. With `onSubmit` the panel is the form itself
 * (CredentialsForm's). `footer` goes under a rule at the bottom: the ways to another form.
 */
export default function AuthPanel({
  title,
  aside,
  footer,
  onSubmit,
  children,
}: {
  title: string;
  aside?: ReactNode;
  footer?: ReactNode;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
}) {
  const face = (
    <div className="so-panel-face">
      <h1 className="so-panel-title">{title}</h1>
      <div className="so-panel-body">{children}</div>
      {footer && <div className="so-panel-foot">{footer}</div>}
    </div>
  );
  return (
    <AuthScreen aside={aside}>
      {onSubmit ? (
        <form className="so-panel" onSubmit={onSubmit}>
          {face}
        </form>
      ) : (
        <section className="so-panel">{face}</section>
      )}
    </AuthScreen>
  );
}
