// A dropdown menu's keyboard (the TopBar's user menu, #52), kept free of React.

/** Where focus goes in a menu of `count` items, from `current` (-1 for none), on a key; null
 * for a key the menu doesn't use. The arrows wrap at either end. */
export function nextMenuIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : (current + 1) % count;
    case "ArrowUp":
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
