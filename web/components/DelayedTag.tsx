import { delayedLabel } from "../lib/optionChainSource";

/** An option chain's DELAYED or REAL-TIME tag (#189), as the Options widget and the Options Levels (#192) show it. */
export default function DelayedTag({ delayed }: { delayed: boolean | undefined }) {
  const label = delayedLabel(delayed);
  return (
    <span className={label.delayed ? "amber" : "up"} title={label.title}>
      {label.text}
    </span>
  );
}
