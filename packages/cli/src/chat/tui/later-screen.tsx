import { type ComponentType, lazy, Suspense, useState } from "react";

/**
 * A screen whose code is loaded once the chat stands, so that the start does not wait for it. When it opens it is there in its first frame.
 * `lazy` alone leaves one frame without a card and without the message box, also when the code has come: the whole chat drops to the bottom
 * row and jumps back.
 */
export interface LaterScreen<Props> {
  readonly Screen: ComponentType<Props>;
  /** Loads the code. When that fails, the screen loads it again as it opens. */
  readonly load: () => Promise<void>;
}

export function laterScreen<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): LaterScreen<Props> {
  let loaded: ComponentType<Props> | undefined;
  const get = async (): Promise<ComponentType<Props>> => {
    loaded ??= await load();
    return loaded;
  };
  const Lazy = lazy(async () => ({ default: await get() })) as unknown as ComponentType<Props>;
  return {
    Screen: function Later(props: Props) {
      // Decided once for each opening: the other kind in the same place would be a new screen, without what was typed in it.
      const [Now] = useState(() => loaded);
      return Now !== undefined ? (
        <Now {...props} />
      ) : (
        <Suspense fallback={null}>
          <Lazy {...props} />
        </Suspense>
      );
    },
    load: () =>
      get().then(
        () => undefined,
        () => undefined,
      ),
  };
}
