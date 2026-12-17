/**
 * A `LIKE` pattern for text typed by a person, with `%`, `_` and `\\` taken
 * literally: searching for `50%` finds that, not everything.
 */
export function containing(text: string): string {
  return `%${literally(text)}%`;
}

export function startingWith(text: string): string {
  return `${literally(text)}%`;
}

function literally(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}
