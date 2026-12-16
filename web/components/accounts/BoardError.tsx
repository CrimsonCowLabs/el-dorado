/** An error in place, in the board's red (#96), never a toast. */
export default function BoardError({ error }: { error: unknown }) {
  return (
    <span className="so-error" role="alert">
      {error instanceof Error ? error.message : String(error)}
    </span>
  );
}
