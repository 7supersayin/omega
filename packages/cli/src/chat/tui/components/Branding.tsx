import { homedir } from "node:os";
import path from "node:path";
import { memo, type ReactNode, useEffect } from "react";
import { Box, Text } from "ink";
import { cellWidth } from "../../cell-width.js";
import { CARD_ROWS, CHATS_AT_START } from "../last-chats-card.js";
import { inRows, insideMargins, marginOf } from "../page.js";
import { rowsOfStart, type StartLook, type StartShow } from "../start-picture.js";
import type { StarSize } from "../start-star.js";
import { readInEveryWindow, rolesOf } from "../theme.js";
import type { WithTheme } from "../types.js";
import { ALL_NEWS } from "../whats-new.js";
import type { StarPhase } from "./StartStar.js";

export interface BrandingProps extends WithTheme {
  readonly branch?: string;
  /** The open folder. A chat on another computer has none here. */
  readonly cwd?: string;
  /** The name of a `/skin` in the place of Omega's own. */
  readonly name?: string;
  /** Beside the name, where the star with the version has left. */
  readonly version?: string;
  /** The model that answers. */
  readonly model?: string | undefined;
  /** The model answers in words only: it runs no tool and edits no file here. */
  readonly chatOnly?: boolean;
  /** What Omega does without asking. */
  readonly safety?: string;
  /** That line is known a moment later: its row is kept, so that the message box stays where it is. */
  readonly safetyComes?: boolean;
  /** What is new since the last start, one line each (whats-new.ts). */
  readonly news?: readonly string[];
  /** That usage data is sent and how to turn it off: once, on the first screen of a home that has not been told. */
  readonly notice?: string;
  /** What the first screen and the chat know of the start of the program. Of it only the version is shown: the chat needs the rows. */
  readonly picture?: StartPicture;
  /** Below the words: the last chats of the folder. `true` while they are not known. */
  readonly card?: ReactNode | true;
  /** Of callers that still say it: they always stand below the words. */
  readonly isCardBelow?: boolean;
  readonly columns: number;
}

export interface StartPicture {
  readonly look: StartLook;
  readonly show: StartShow;
  readonly phase: StarPhase;
  /** Called when the motion is over: by itself, for a key, or because the terminal is too slow. */
  readonly onRest?: () => void;
  readonly version: string;
  /** The height of the window. */
  readonly rows: number;
  /** In the full-screen chat: the words begin beside the first row of the star, and a window that has room shows the whole start. */
  readonly isOwnScreen?: boolean;
}

export const CHAT_ONLY_LINE = "This model can only talk: it runs nothing and changes no file.";

/** In the empty message box while Omega works for the first time in a chat. After that the box is empty then. */
export const WRITE_WHILE_IT_WORKS = "Write here";

/** In the empty message box while Omega waits. */
export const ASKS_WHAT_TO_DO = "What should we do?";

/** Behind it on a person's very first start. */
export const HOW_TO_LEAVE = " · /exit quits";

/** What a person may type who has never sent a message. */
export const FIRST_TRY = "Try: explain this project";
/** All of it in the box, where the window has room for the whole start: no row stands between that and the box. */
export const FIRST_ON_PAGE = `${ASKS_WHAT_TO_DO}   ${FIRST_TRY}${HOW_TO_LEAVE}`;

/** `shop, main`: the folder by its name, as people say it, and the branch. */
export function placeName(
  cwd: string | undefined,
  branch?: string,
  home: string = homedir(),
  { basename, resolve }: Pick<typeof path, "basename" | "resolve"> = path,
): string | undefined {
  if (cwd === undefined || cwd === "") return undefined;
  const folder = resolve(cwd) === resolve(home) ? "your home folder" : basename(cwd) || cwd;
  const place = branch === undefined || branch === "" ? folder : `${folder}, ${branch}`;
  return fromOutside(place);
}

/** A name without the signs that change a terminal. */
const fromOutside = (text: string): string => text.replace(/[\p{Cc}\p{Cf}]/gu, "");

/**
 * The first rows of a chat, two or three in every window: `Omega 1.16.0 in shop, main · Opus 5.6`, below it what Omega may do, and once
 * after an update what is new. Everything else of the window belongs to the chat.
 */
export const Branding = memo(function Branding({
  theme,
  branch,
  cwd,
  name = "Omega",
  version,
  model,
  chatOnly = false,
  safety,
  safetyComes = false,
  news = [],
  notice,
  picture,
  card,
  columns,
}: BrandingProps) {
  const isBareHome = cwd !== undefined && cwd !== "" && (branch === undefined || branch === "") && path.resolve(cwd) === path.resolve(homedir());
  const folderShown = isBareHome ? undefined : placeName(cwd, branch);
  const modelShown = model === undefined ? undefined : model === "none yet" ? "no model yet" : fromOutside(model);
  const place = [folderShown, modelShown].filter((part) => part !== undefined && part !== "").join(" · ") || undefined;
  const margin = marginOf(columns);
  const below = card === undefined || card === true ? null : <Box marginTop={1}>{card}</Box>;
  const shownVersion = version ?? picture?.version;
  // The chat waits for the end of a motion before it prints this once and for all: here nothing moves.
  const rests = picture?.phase === "moves" ? picture.onRest : undefined;
  useEffect(() => rests?.(), [rests]);
  const beside = [...(chatOnly ? [CHAT_ONLY_LINE] : []), ...(safety === undefined ? [] : [safety])];
  const alone = (
    <Box flexDirection="column" marginLeft={margin} width={insideMargins(columns)}>
      <Text color={readInEveryWindow(theme.muted)} wrap="truncate-end">
        <Text color={rolesOf(theme).accent} bold>{name}</Text>
        {shownVersion === undefined ? null : ` ${shownVersion}`}
        {folderShown === undefined ? (modelShown === undefined ? null : ` · ${modelShown}`) : ` in ${place}`}
      </Text>
      {beside.map((line) => (
        <Text key={line} color={readInEveryWindow(theme.muted)} wrap="wrap">
          {inRows(line, insideMargins(columns))}
        </Text>
      ))}
      {safety === undefined && safetyComes ? <Text> </Text> : null}
      {news.length > 0 ? <News theme={theme} lines={news} room={insideMargins(columns)} /> : null}
      {notice === undefined ? null : <Text color={readInEveryWindow(theme.muted)} wrap="wrap">{inRows(notice.replace(/\n/gu, " "), insideMargins(columns))}</Text>}
    </Box>
  );
  return below === null ? alone : <Box flexDirection="column">{alone}{below}</Box>;
});

/** Nothing stands beside the first lines: the last chats come below them. App and first screen ask with what the window would show. */
export const cardFitsBeside = (_size: StarSize | undefined, _columns: number, _news: readonly string[]): boolean => false;

/** In fewer columns a chat has no room beside its day. */
const CHATS_FROM = 40;
/** The empty row above the last chats, their title, the row that leads to all of them, the keys. */
const ROWS_AROUND_CHATS = 4;
/** The row over the message box and the empty one above it: neither is there when the last chats are. */
const ROWS_OF_THE_HINT = 2;
/** For fewer than these the row over the message box says it as well. */
const FEWEST_CHATS = 2;

/**
 * Where the last chats stand in the full-screen start, and how many: as many as have room below the words that stand there in any case, so
 * that neither the message box nor the rows below it move. The first screen and the chat ask here with the same window.
 */
export function chatsAtStart({ columns, rows, news, notice }: {
  readonly size?: StarSize | undefined; readonly columns: number; readonly rows: number; readonly news: readonly string[]; readonly notice?: string | undefined;
}): { readonly place: "below" | "row"; readonly chats: number; readonly isAiry: boolean } {
  // The name, the sentence of the level, which is known a moment later, and what is new.
  const used = 1 + Math.ceil(SAFETY_LENGTH / insideMargins(columns)) + (news.length > 0 ? 1 : 0);
  const rowsOfNotice = notice === undefined ? 0 : NOTICE_ROWS_BELOW;
  const chats = Math.min(CHATS_AT_START, rowsOfStart(undefined, columns, rows) + ROWS_OF_THE_HINT - used - rowsOfNotice - ROWS_AROUND_CHATS);
  return columns < CHATS_FROM + 10 || chats < FEWEST_CHATS ? { place: "row", chats: 0, isAiry: false } : { place: "below", chats, isAiry: false };
}

/** The usual line about safety is so long. It is not known yet when the place of the last chats is chosen. */
const SAFETY_LENGTH = 86;
/** Rows that the notice takes at the most below the first lines. */
export const NOTICE_ROWS_BELOW = 3;
/** It always stands below them. */
export const noticeStandsBeside = (_size: StarSize, _columns: number, _news: readonly string[], _notice: string, _isPage = false): boolean => false;

/** At the first start after an update, in one row: the first thing that a person notices in this version, and where all of it stands. */
function News({ theme, lines, room }: WithTheme & { readonly lines: readonly string[]; readonly room: number }) {
  const first = lines[0]!;
  const whole = `New  ${first} · ${ALL_NEWS}`;
  return (
    <Text color={readInEveryWindow(theme.muted)} wrap="truncate-end">
      <Text color={theme.text} bold>New</Text>
      {(cellWidth(whole) <= room ? whole : `New  ${first}`).slice(3)}
    </Text>
  );
}

export interface StartGapProps extends WithTheme {
  readonly isFirst: boolean;
  /** The chat this folder was left with (last-chat.ts). It is known a moment later: its row is kept, so that the message box stays. */
  readonly lastChat?: string | undefined;
  readonly mayHaveLastChat?: boolean;
  /** Of the window: the row begins where all words do. */
  readonly columns?: number | undefined;
}

/** Between the header and the message box, until the first message: what to type at the very first start, later the last chat. */
export function StartGap({ theme, isFirst, lastChat, mayHaveLastChat = false, columns }: StartGapProps) {
  const row = isFirst ? FIRST_TRY : (lastChat ?? (mayHaveLastChat ? " " : undefined));
  return (
    <Box marginTop={1} marginLeft={marginOf(columns ?? 80)} flexDirection="column">
      {row === undefined ? null : <Text color={readInEveryWindow(theme.muted)} wrap="truncate-end">{row}</Text>}
    </Box>
  );
}

/** The rows of the last chats over the message box, until they are known, so that the box stays where it is. */
export const CardGap = () => <Box height={CARD_ROWS + 1} flexShrink={0} />;
