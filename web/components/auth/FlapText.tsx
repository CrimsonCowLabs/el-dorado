/**
 * Text set on split-flap cells, one character a cell, the signed-out pages' board voice (#73).
 * Assistive tech reads `text` once, as written; the cells are drawn for the eye only. The cells
 * are where the flip (#75) animates each character.
 */
export default function FlapText({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className ? `so-flap ${className}` : "so-flap"}>
      <span className="sr-only">{text}</span>
      {Array.from(text.toUpperCase()).map((char, i) => (
        <span key={i} className="so-flap-cell" aria-hidden="true">
          {char === " " ? "" : char}
        </span>
      ))}
    </span>
  );
}
