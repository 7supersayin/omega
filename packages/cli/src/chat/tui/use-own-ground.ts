/** The theme as the full-screen chat draws it, and the ground of the window that belongs to it (own-ground.ts). */
import { useEffect, useLayoutEffect, useState } from "react";
import { useStdout } from "ink";
import { askedBackground } from "./background-question.js";
import { hearWindow } from "./drawn-colour-depth.js";
import { lookIsOn, wearGround } from "./own-ground.js";
import { writeTtyControlSequence } from "./terminal-input.js";
import { pageHasFrames } from "./page.js";
import { goByGroundOf, resolveTuiTheme, rolesOf, withGround, type TuiTheme } from "./theme.js";

export function useOwnGround(theme: TuiTheme, name: string, isFullscreen: boolean): TuiTheme {
  const { stdout } = useStdout();
  // On a slow line the terminal says what it can when the chat stands already. A theme that somebody has changed since stays as it is.
  const [late, setLate] = useState<{ readonly from: TuiTheme; readonly to: TuiTheme }>();
  useEffect(
    () =>
      askedBackground()?.onAnswer(() => {
        const from = resolveTuiTheme(name);
        hearWindow(name);
        const to = resolveTuiTheme(name);
        const change = wearGround(withGround(to, name, isFullscreen).ground);
        if (change !== "" && stdout?.isTTY === true) writeTtyControlSequence(stdout, change);
        setLate({ from, to });
      }),
    [isFullscreen, name, stdout],
  );
  goByGroundOf(name);
  const drawn = withGround(late?.from === theme ? late.to : theme, name, isFullscreen);
  pageHasFrames(!rolesOf(drawn).hasSurfaces);
  useLayoutEffect(() => {
    const change = lookIsOn(name) + wearGround(drawn.ground);
    if (change !== "" && stdout?.isTTY === true) writeTtyControlSequence(stdout, change);
  }, [drawn.ground, name, stdout]);
  return drawn;
}
