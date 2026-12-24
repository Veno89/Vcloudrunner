export interface DiffLine {
  /** "gap" stands for lines that did not change and are not shown. */
  type: 'same' | 'added' | 'removed' | 'gap';
  text: string;
}

const CONTEXT = 3;
/** Beyond this, comparing line by line takes too much memory. The whole middle is shown instead. */
const MAX_CELLS = 4_000_000;

/** Characters that change how code looks without being visible. A person has to see them. */
const showHidden = (text: string) => text.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, (character) => `[U+${character.charCodeAt(0).toString(16).toUpperCase()}]`);
const splitLines = (text: string) => (text === '' ? [] : showHidden(text).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));
const hasWindowsEndings = (text: string) => text.includes('\r\n');

/** What changed between two texts, line by line, with a few lines around each change. */
export function diffLines(before: string, after: string): DiffLine[] {
  const left = splitLines(before);
  const right = splitLines(after);
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1;
  let end = 0;
  while (end < left.length - start && end < right.length - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end += 1;

  const oldMiddle = left.slice(start, left.length - end);
  const newMiddle = right.slice(start, right.length - end);
  const lines: DiffLine[] = left.slice(0, start).map((text) => ({ type: 'same', text }));

  const rows = oldMiddle.length;
  const columns = newMiddle.length;
  if ((rows + 1) * (columns + 1) > MAX_CELLS) {
    lines.push(...oldMiddle.map((text): DiffLine => ({ type: 'removed', text })), ...newMiddle.map((text): DiffLine => ({ type: 'added', text })));
  } else {
    // Length of the longest common part of what follows each position.
    const common = new Uint32Array((rows + 1) * (columns + 1));
    const at = (row: number, column: number) => row * (columns + 1) + column;
    for (let row = rows - 1; row >= 0; row -= 1) {
      for (let column = columns - 1; column >= 0; column -= 1) {
        common[at(row, column)] = oldMiddle[row] === newMiddle[column]
          ? common[at(row + 1, column + 1)]! + 1
          : Math.max(common[at(row + 1, column)]!, common[at(row, column + 1)]!);
      }
    }
    let row = 0;
    let column = 0;
    while (row < rows || column < columns) {
      if (row < rows && column < columns && oldMiddle[row] === newMiddle[column]) {
        lines.push({ type: 'same', text: oldMiddle[row]! });
        row += 1;
        column += 1;
      } else if (row < rows && (column === columns || common[at(row + 1, column)]! >= common[at(row, column + 1)]!)) {
        lines.push({ type: 'removed', text: oldMiddle[row]! });
        row += 1;
      } else {
        lines.push({ type: 'added', text: newMiddle[column]! });
        column += 1;
      }
    }
  }
  lines.push(...left.slice(left.length - end).map((text): DiffLine => ({ type: 'same', text })));

  // Nothing that changes may be hidden, so differences that lines do not show are named.
  const onlyEndings = before !== after && lines.every((line) => line.type === 'same');
  if (onlyEndings || (left.length > 0 && hasWindowsEndings(before) !== hasWindowsEndings(after))) {
    lines.push({ type: 'added', text: onlyEndings ? '(only line endings change)' : '(the line endings of the whole file change as well)' });
  }

  const near = new Set<number>();
  lines.forEach((line, index) => {
    if (line.type !== 'same') for (let offset = -CONTEXT; offset <= CONTEXT; offset += 1) near.add(index + offset);
  });
  return lines.flatMap((line, index): DiffLine[] => near.has(index) ? [line] : index === 0 || near.has(index - 1) ? [{ type: 'gap', text: '' }] : []);
}
