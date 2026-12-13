/**
 * Removes every trailing "/" in one backwards scan. `value.replace(/\/+$/, "")` backtracks quadratically
 * when a long run of slashes is followed by another character.
 */
export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}
