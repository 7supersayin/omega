/**
 * Inline terminal media helpers: detect local image references in user messages and tool results,
 * convert the active theme ground to RGB for alpha compositing, and bind chat-wide picture lookup
 * and terminal graphics probing once per chat session.
 */
import path from "node:path";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { detectLocalImageAttachmentRefs } from "../image-input.js";
import {
  askForPictures,
  askTmuxHere,
  type Cells,
  createPictures,
  type Pictures,
  terminalForPictures,
} from "./pictures-here.js";
import { type Colour } from "./small-picture.js";
import { writeTtyControlSequence } from "./terminal-input.js";
import type { TuiColorCapability, TuiTheme } from "./theme.js";
import type { TuiMessage } from "./types.js";
import { type ChatPicturesValue, pictureLooks } from "./components/Picture.js";

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp)$/iu;
const IMAGE_EXT_ANY_RE = /\.(?:png|jpe?g|gif|webp|bmp)/iu;
const BARE_IMAGE_TOKEN_RE =
  /(?:^|[\s(\[{"'`])(@?[\w./~-][\w./~+-]*\.(?:png|jpe?g|gif|webp|bmp))(?=[\s)\]}"'`,;:!?]|$)/giu;
const MAX_MEDIA_PER_MESSAGE = 2;

export interface MediaRef {
  readonly display: string;
  readonly title: string;
}

/** True when `filePath` ends with an inline-renderable raster image extension. */
export function isImageFilePath(filePath: string): boolean {
  const clean = filePath.trim().replace(/^["'`(<[]+|[)"'`>\],.:;!?]+$/gu, "");
  return clean !== "" && !/^[a-z][a-z0-9+.-]*:\/\//iu.test(clean) && IMAGE_EXT_RE.test(clean);
}

/** Up to 2 deduplicated local image references from a user message (dropped, pasted, `@`-mentioned, or named). */
export function extractUserImagePaths(text: string): readonly MediaRef[] {
  if (!/\.(?:png|jpe?g|gif|webp|bmp)/iu.test(text)) return [];
  const seen = new Set<string>();
  const out: MediaRef[] = [];
  const add = (candidate: string): void => {
    const raw = candidate.trim().replace(/^@/u, "");
    if (raw === "" || seen.has(raw) || /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw)) return;
    seen.add(raw);
    out.push({ display: raw, title: path.basename(raw) });
  };
  for (const ref of detectLocalImageAttachmentRefs(text)) {
    add(ref.value);
    if (out.length >= MAX_MEDIA_PER_MESSAGE) return out;
  }
  for (const match of text.matchAll(BARE_IMAGE_TOKEN_RE)) {
    if (match[1] !== undefined) add(match[1]);
    if (out.length >= MAX_MEDIA_PER_MESSAGE) break;
  }
  return out;
}

const IMAGE_PATH_FIELD_KEYS = [
  "path",
  "filePath",
  "file_path",
  "outputPath",
  "output_path",
  "screenshotPath",
  "imagePath",
] as const;

/** Up to 2 deduplicated local image paths produced or saved by a successful tool call. */
export function extractToolImagePaths(tool: NonNullable<TuiMessage["tool"]>): readonly MediaRef[] {
  if (tool.state !== "ok") return [];
  const candidates: string[] = [];
  if (tool.detail !== undefined && isImageFilePath(tool.detail))
    candidates.push(tool.detail.trim());
  const collectFields = (record: Record<string, unknown>): void => {
    for (const key of IMAGE_PATH_FIELD_KEYS) {
      if (!Object.hasOwn(record, key)) continue;
      const val = record[key];
      if (typeof val === "string" && isImageFilePath(val)) candidates.push(val.trim());
    }
  };
  for (const source of [tool.raw, tool.output]) {
    if (source === undefined || source.length === 0 || !IMAGE_EXT_ANY_RE.test(source)) continue;
    const trimmed = source.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          collectFields(obj);
          for (const nestedKey of ["result", "data"] as const) {
            if (!Object.hasOwn(obj, nestedKey)) continue;
            const nested = obj[nestedKey];
            if (typeof nested === "object" && nested !== null && !Array.isArray(nested)) {
              collectFields(nested as Record<string, unknown>);
            }
          }
        }
      } catch {
        // Non-JSON tool output: ignore silently.
      }
    }
  }
  const seen = new Set<string>();
  const out: MediaRef[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    out.push({ display: candidate, title: path.basename(candidate) });
    if (out.length >= MAX_MEDIA_PER_MESSAGE) break;
  }
  return out;
}

/** Parse `#rrggbb` into an RGB triple for transparent PNG compositing against the active page ground. */
export function themeGroundRgb(theme: TuiTheme): Colour {
  const hex = theme.ground ?? theme.panel ?? "#111217";
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(hex.trim());
  if (match === null) return [17, 18, 23];
  return [
    Number.parseInt(match[1]!, 16),
    Number.parseInt(match[2]!, 16),
    Number.parseInt(match[3]!, 16),
  ];
}

export interface UseChatPicturesOptions {
  /** Only probe real local interactive chats (false for remote sessions or plain/mono output). */
  readonly enabled: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly colorCapability: TuiColorCapability;
  readonly isPlain: boolean;
  readonly stdout: NodeJS.WriteStream;
  readonly theme: TuiTheme;
  readonly window: Cells;
  readonly busy: boolean;
}

/**
 * Probes terminal graphics support (Kitty Unicode placeholders or iTerm2 OSC 1337) once at mount,
 * holds the shared picture cache, and cleans up all uploaded terminal images on unmount.
 * Even on non-graphics terminals, exposes `looks` so fallback rows still show real dimensions & kB size.
 */
export function useChatPictures(options: UseChatPicturesOptions): ChatPicturesValue | undefined {
  const { enabled, env, colorCapability, isPlain, stdout, theme, window, busy } = options;
  const [pictures, setPictures] = useState<Pictures | undefined>(undefined);
  const [revision, bump] = useReducer((n: number) => n + 1, 0);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  useEffect(() => {
    if (!enabled || isPlain || colorCapability === "mono" || stdout.isTTY !== true) return;
    let active = true;
    let owned: Pictures | undefined;
    // iTerm2 is 24-bit truecolor even when COLORTERM is omitted.
    const depth =
      colorCapability === "truecolor" || env["TERM_PROGRAM"] === "iTerm.app"
        ? "truecolor"
        : colorCapability === "ansi256"
          ? "ansi256"
          : "ansi16";
    askForPictures(
      {
        env,
        depth,
        isTTY: true,
        isPlain,
        write: (question) => writeTtyControlSequence(stdout, question),
        askTmux: askTmuxHere,
      },
      (here) => {
        if (!active || typeof here === "string") return;
        owned = createPictures({
          here,
          ground: () => themeGroundRgb(themeRef.current),
          output: terminalForPictures(stdout),
        });
        setPictures(owned);
      },
    );
    return () => {
      active = false;
      owned?.end();
      setPictures(undefined);
    };
  }, [enabled, isPlain, colorCapability, stdout, env]);

  const looks = useMemo(() => pictureLooks(pictures, bump), [pictures]);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) looks.again();
    wasBusy.current = busy;
  }, [busy, looks]);

  return useMemo(
    () => (enabled ? { pictures, looks, window, revision } : undefined),
    [enabled, pictures, looks, window.columns, window.rows, revision],
  );
}
