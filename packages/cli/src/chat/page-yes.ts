/**
 * One yes for the steps on a site in Omega's browser: clicks, keys, choices and texts, while the browser is on that very site and until
 * Omega is closed. What sends a form, pays or deletes is asked about by the browser itself, each time (browser-approval-posture.ts), and
 * under this yes also what says so in other words, says nothing, or cannot be read (sends-or-deletes.ts).
 * A helper has no such yes: it works on a page of its own.
 */
import {
  builtInToolCallName,
  screenToolResultSecrets,
  type JsonValue,
  type ToolApprovalRequest,
} from "@omega/core";
import { ownField, regExpTest } from "../own-fields.js";
import type { CardFacts } from "./card-facts.js";
import type { ConnectorYes } from "./connector-yes.js";
import { UNTIL_CLOSED } from "./kept-families.js";
import type { SeenPage } from "./page-on-card.js";
import { ruleOfStep } from "./sends-or-deletes.js";
import { hasHiddenApprovalText } from "./terminal-text-sanitizer.js";
import type { Unasked } from "./web-yes.js";

/** Steps that stay on the page. Opening an address, a file that goes up and a record that is read out are other questions. */
const ON_THE_PAGE: ReadonlySet<string> = new Set([
  "browser_click",
  "browser_type",
  "browser_fill_form",
  "browser_press_key",
  "browser_select",
  "browser_drag",
]);
/** Keys that say nothing by themselves. With Ctrl or Cmd a key can paste what the person has copied elsewhere. */
const PLAIN_KEY =
  /^(?:Shift\+)?(?:Enter|Tab|Escape|Space|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)| )$/u;
const ONE_SIGN = /^(?:Shift\+)?[^\s+]$/u;
/** The server runs on this very computer. */
const THIS_COMPUTER = /^(?:localhost|[\w-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/iu;
/** What a call points at lies in a frame, which can be of another site: its name begins so, or only a place on the screen is known. */
const IN_A_FRAME = /^(?:s\d+_)?f\d/iu;

type Args = Readonly<Record<string, unknown>>;
const own = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? ownField(value as Args, name) : undefined;

/** Whether every end of the step is known to lie on the page itself. */
function isOnThePage(args: unknown): boolean {
  const fields = own(args, "fields");
  const ends = [
    args,
    own(args, "source"),
    own(args, "target"),
    own(args, "submit"),
    ...(Array.isArray(fields) ? (fields as unknown[]) : []),
  ];
  return ends.every(
    (end) =>
      own(end, "x") === undefined &&
      own(end, "y") === undefined &&
      !regExpTest(IN_A_FRAME, String(own(end, "ref") ?? "")),
  );
}

/** What the step writes on the page. */
function textsOf(tool: string, args: unknown): readonly string[] {
  if (tool === "browser_type") return [String(own(args, "text") ?? "")];
  const fields = own(args, "fields");
  if (tool !== "browser_fill_form" || !Array.isArray(fields)) return [];
  return fields
    .map((one) => own(one, "value"))
    .filter((value): value is string => typeof value === "string");
}

/** The site, by the start of its address: another port or `http` in place of `https` is another one. */
function siteOfPage(page: SeenPage | undefined): URL | undefined {
  const at = page === undefined ? undefined : new URL(page.url);
  return at?.protocol === "http:" || at?.protocol === "https:" ? at : undefined;
}

/** Whether the browser has left the site that the card named, while it was open. */
export function hasLeft(named: SeenPage | undefined, now: SeenPage | undefined): boolean {
  if (named === undefined) return false;
  const [from, to] = [named, now].map(siteOfPage);
  if (from !== undefined || to !== undefined) return from?.origin !== to?.origin;
  return withoutPlace(named.url) !== withoutPlace(now?.url ?? "");
}
/** The place on a page, behind `#`, is no other page. */
const withoutPlace = (url: string): string => url.replace(/#.*$/su, "");

/** For a step that was answered with yes when the browser had gone on. */
export const WENT_ELSEWHERE: Unasked = {
  person: "Not done: while the question was open the browser went to another page.",
  model:
    "Not done: while the question was open the browser went to another page than the one on the card. Look at the page again (browser_snapshot) before the next step.",
};

/** Behind "Omega asks because ". */
const READ_ELSEWHERE = "it has read something elsewhere, and you did not type this yourself";

/** What a yes on the card of this step can cover. Undefined where only a yes for this one step is offered, and where a wider one does not count. */
export function pageYes(
  request: ToolApprovalRequest,
  page: SeenPage | undefined,
  facts: Pick<CardFacts, "mayHoldRead" | "hasManySteps"> | undefined,
  isGiven: (key: string) => boolean = () => false,
): ConnectorYes | undefined {
  const tool = builtInToolCallName(request) ?? "";
  const site = siteOfPage(page);
  const args: unknown = request.arguments;
  if (site === undefined || facts === undefined || !ON_THE_PAGE.has(tool) || !isOnThePage(args))
    return undefined;
  // What a thing does where it is let go says no name.
  if (tool === "browser_drag" && !regExpTest(THIS_COMPUTER, site.hostname)) return undefined;
  if (
    hasHiddenApprovalText(args) ||
    screenToolResultSecrets((args ?? {}) as JsonValue).redactions > 0
  )
    return undefined;
  const isHere = regExpTest(THIS_COMPUTER, site.hostname);
  const key = `every step on: ${site.origin}`;
  /** Not under that yes. Who gave it before hears why this is asked about. */
  const asks = (because: string): ConnectorYes | undefined =>
    isGiven(key) ? { card: { because } } : undefined;
  if (tool === "browser_press_key") {
    const pressed = String(own(args, "key") ?? "");
    const isSign = regExpTest(ONE_SIGN, pressed);
    if (!isSign && !regExpTest(PLAIN_KEY, pressed))
      return asks("such a key can paste what you have copied elsewhere");
    // Signs one by one make a text too.
    if (isSign && !isHere && facts.mayHoldRead(pressed, site.origin)) return asks(READ_ELSEWHERE);
  }
  if (!isHere && textsOf(tool, args).some((text) => facts.mayHoldRead(text, site.origin)))
    return asks(READ_ELSEWHERE);
  const isOver = !isHere && facts.hasManySteps(site.origin);
  const what = `clicks, keys and texts on ${site.host}`;
  return {
    key,
    covers: what,
    // A page can lead Omega on from step to step: after many the person has a look again.
    isOver,
    onlyChat: true,
    stepRule: ruleOfStep(isHere),
    card: {
      ...(isOver ? { because: "it has done many steps there since you last had a look" } : {}),
      again: `don't ask again for ${what} ${UNTIL_CLOSED}`,
      brief: what,
      note: `What sends a form, and a button that says it sends, pays, publishes or deletes, still asks each time, and so does every other site.${isHere ? "" : " So do a button without a name and Enter in a text field. When Omega has read something elsewhere, such as a file of yours, a text that you did not type yourself asks too."}`,
    },
  };
}
