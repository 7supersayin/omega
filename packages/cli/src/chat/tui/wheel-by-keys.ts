/**
 * A wheel that arrives as arrow keys. Inside tmux with its mouse off, which is how tmux comes, the terminal around it sends Up or Down for
 * every row that the wheel turns, and in the message box these keys bring old messages back. Only their pace tells them from fingers: two
 * come together, and the next ones follow at once.
 */

/** No finger presses the same key twice in this time, and a key that is held down comes again later than this. */
const TOGETHER_MS = 25;
/** The wheel is still turning: a slow one sends its rows one by one. */
const TURNS_ON_MS = 150;

const ROWS: Readonly<Record<string, number>> = {
  "\u001B[A": 1,
  "\u001BOA": 1,
  "\u001B[B": -1,
  "\u001BOB": -1,
};

export interface ChatForWheel {
  /** The chat scrolls itself, no mouse is reported here, and the arrow keys would go into the message box. */
  readonly isHere: () => boolean;
  /** Positive toward older messages. */
  readonly scroll: (rows: number) => void;
}

export class WheelByKeys {
  /** An arrow that waits a moment: is another one right behind it? */
  private first:
    | { readonly key: string; readonly timer: ReturnType<typeof setTimeout> }
    | undefined;
  private turnedAt = -Infinity;

  constructor(
    private readonly chat: ChatForWheel,
    /** Gives a key on that came alone. */
    private readonly giveOn: (key: string) => void,
  ) {}

  /** True when the key is taken: it was the wheel, or it waits. */
  takes(key: string): boolean {
    const rows = Object.hasOwn(ROWS, key) ? ROWS[key]! : 0;
    const { first } = this;
    if (rows === 0 || !this.chat.isHere()) {
      this.letGo();
      return false;
    }
    if (first?.key === key) {
      this.forget();
      return this.turn(2 * rows);
    }
    this.letGo();
    if (performance.now() - this.turnedAt < TURNS_ON_MS) return this.turn(rows);
    this.first = { key, timer: setTimeout(() => this.letGo(), TOGETHER_MS) };
    return true;
  }

  /** What waits is not wanted any more. */
  forget(): void {
    clearTimeout(this.first?.timer);
    this.first = undefined;
  }

  private letGo(): void {
    const { first } = this;
    this.forget();
    if (first !== undefined) this.giveOn(first.key);
  }

  private turn(rows: number): true {
    this.turnedAt = performance.now();
    this.chat.scroll(rows);
    return true;
  }
}
