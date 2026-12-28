/** What a person can do while a sign-in waits in the browser: the first rows of the list under Down. */
import type { BottomChoice } from "./components/BottomList.js";

export interface SignInWaitSteps {
  readonly openPage: () => void;
  readonly copyLink: () => void;
  readonly showLink: () => void;
  /** Begins again with a code, for a browser on another computer. */
  readonly useCode: () => void;
}

export const signInWaitRows = (steps: SignInWaitSteps): readonly BottomChoice[] => [
  { id: "sign-in-page", text: "Open the page again", onChoose: steps.openPage },
  { id: "sign-in-copy", text: "Copy the link", onChoose: steps.copyLink },
  { id: "sign-in-link", text: "Show the whole link", onChoose: steps.showLink },
  {
    id: "sign-in-code",
    text: "Sign in with a code, on any other device",
    onChoose: steps.useCode,
  },
];
