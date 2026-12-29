/**
 * Where a person is on the pages of the jobs, and the way that stands at the top of each. Small and apart from the pages themselves
 * (`job-page.ts`), which are loaded when the first agent begins: the chat begins without them.
 */
import type { JobPage } from "./agent-groups.js";
import { cells, fit, type Piece, type Row } from "./team-cells.js";
import type { TeamView } from "./team-draw.js";
import type { TeamParty } from "./team-feed.js";
import type { AgentState } from "./agent-tries.js";
import type { TeamSort } from "./team-list.js";
import type { TeamBoardModel } from "./team-rows.js";

/**
 * Which page it is. `some`: those of a job that belong together, like one part of a large swarm or all that failed for one reason. `order`:
 * how the list of the page before it is sorted, and whom it shows. `talk`: what can be done with all that a team said.
 */
export type PageAt =
  | { readonly is: "everything" }
  | { readonly is: "job"; readonly of: JobPage }
  | { readonly is: "some"; readonly of: JobPage; readonly which: string }
  | { readonly is: "agent"; readonly of: JobPage; readonly id: TeamParty }
  | { readonly is: "step"; readonly of: JobPage; readonly id: string }
  | { readonly is: "order"; readonly of: JobPage }
  | { readonly is: "talk"; readonly of: JobPage };

/** Where the person is, and behind it the way back: each page keeps the row that was marked on it. */
export interface JobView {
  readonly at: PageAt;
  /** The key of the marked row; without it the one that matters most is marked. */
  readonly marked?: string;
  readonly search: string;
  /** The row that was marked when the search began. */
  readonly before?: string | undefined;
  /** How the person sorted the list; without it whoever needs you stands first, then in the order in which they began. */
  readonly sort?: TeamSort | undefined;
  /** The only state that the list shows; without it all. */
  readonly only?: AgentState | undefined;
  readonly back?: JobView;
}

export const pageFor = (at: PageAt): JobView => ({ at, search: "" });
/** The page that belongs to a row or a click: of a job, or of one of its agents. */
export const pageAt = (page: JobPage | "everything"): PageAt =>
  page === "everything"
    ? { is: "everything" }
    : "agent" in page && page.agent !== undefined
      ? { is: "agent", of: page, id: page.agent }
      : { is: "job", of: page };

/** The names from the chat to this page as one row, and on which columns each of them stands: a click on one leads there. */
export interface Way {
  readonly row: Row;
  readonly spans: readonly (readonly [from: number, to: number] | undefined)[];
}

const LEADS_TO = " › ";
/** `Chat › checkout › tax`, and at the right edge `right`. Where that has no room the names in the middle go first, never the last one. */
/** All of `pieces`, then ever fewer of its parts: the last one goes first. */
const shorterForms = (pieces: Row): readonly Row[] => [
  pieces,
  ...pieces.flatMap(({ text }, index) => (text === PART ? [pieces.slice(0, index)] : [])).reverse(),
];
const PART = " · ";
const rowCells = (pieces: Row): number => pieces.reduce((sum, { text }) => sum + cells(text), 0);

export function wayRow(names: readonly string[], right: string | Row, room: number): Way {
  const last = names.length - 1;
  const wide = (hidden: number): number =>
    names.reduce(
      (sum, name, index) =>
        index > 0 && index <= hidden && index < last
          ? sum
          : sum + cells(name) + (index === 0 ? 0 : cells(LEADS_TO)),
      hidden > 0 && last > 1 ? cells(LEADS_TO) + 1 : 0,
    );
  const fullRight: Row =
    typeof right !== "string"
      ? right
      : right === ""
        ? []
        : right
            .split(PART)
            .flatMap(
              (text, index): Row => [
                ...(index === 0 ? [] : [{ text: PART, tone: "soft" as const }]),
                { text, tone: "soft" },
              ],
            );
  const endPieces: Row =
    [...shorterForms(fullRight), [] as Row].find(
      (pieces) => cells(names[last]!) + (pieces.length === 0 ? 0 : rowCells(pieces) + 2) <= room,
    ) ?? [];
  const endWidth = rowCells(endPieces);
  const space = room - (endWidth === 0 ? 0 : endWidth + 2);
  let hidden = 0;
  while (hidden < last - 1 && wide(hidden) > space) hidden += 1;
  const row: Piece[] = [];
  const spans: (readonly [number, number] | undefined)[] = [];
  let at = 0;
  const add = (piece: Piece): void => {
    row.push(piece);
    at += cells(piece.text);
  };
  const isAlone = wide(hidden) > space;
  names.forEach((name, index) => {
    const isLast = index === last;
    if (!isLast && (isAlone || (index > 0 && index <= hidden))) {
      spans.push(undefined);
      if (!isAlone && index === 1) add({ text: `${LEADS_TO}…`, tone: "soft" });
      return;
    }
    if (at > 0) add({ text: LEADS_TO, tone: "soft" });
    const text = isLast ? fit(name, space - at) : name;
    spans.push([at, at + cells(text)]);
    add(isLast ? { text, bold: true } : { text, tone: "soft" });
  });
  if (endWidth > 0) row.push({ text: " ".repeat(Math.max(1, room - at - endWidth)) }, ...endPieces);
  return { row, spans };
}

/** The view a board opens with: on the one that needs you, the one that failed, or the first helper. */
export function openedView(view: TeamView, screen: { readonly board: TeamBoardModel }): TeamView {
  const { board } = screen;
  const all = [...board.current()];
  const known =
    view.chosen !== "" &&
    (view.chosen === "omega" ||
      board.helper(view.chosen) !== undefined ||
      view.open.has(view.chosen) ||
      view.chosen.startsWith("act ") ||
      board.group(view.chosen) !== undefined);
  const chosen = known
    ? view.chosen
    : board.endedAt !== undefined || all.length === 0
      ? "omega"
      : ((
          all.find((helper) => helper.needs !== undefined) ??
          (view.shows === "both" ? undefined : all.find((helper) => helper.end === undefined)) ??
          all[0]
        )?.id ?? "omega");
  const [only] = all.length === 1 ? all : [];
  return {
    ...view,
    chosen,
    ...(only !== undefined && view.reader === undefined && board.endedAt === undefined
      ? { chosen: only.id, reader: { kind: "helper" as const, id: only.id } }
      : {}),
  };
}
