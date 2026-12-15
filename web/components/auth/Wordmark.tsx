import FlapText from "./FlapText";

/**
 * EL DORADO in flap cells in a steel frame, flipping in on load (#75). Every signed-out page
 * carries it (#78): the sign-in page in its welcome beside the board, every other page above its
 * panel (AuthScreen).
 */
export default function Wordmark() {
  return (
    <p className="so-wordmark">
      <FlapText text="El Dorado" flipIn />
    </p>
  );
}
