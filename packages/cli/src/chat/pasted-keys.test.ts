/** One list of keys, through every place where Omega decides that something is a key. Every key here is made up when the test runs. */
import { describe, expect, it } from "vitest";
import { withHiddenKeys } from "./hidden-keys.js";
import { SettledLaneResults, settledResultsRow } from "./settled-lane-results.js";
import { askAboutKeys, SentKeys } from "./key-question.js";
import { everydayLines } from "./typed-keys-everyday.test-helper.js";
import {
  draftHoldsKey,
  holdsKey,
  keepPastedKeys,
  keysIn,
  restOfMessage,
  withShortKeys,
} from "./typed-keys.js";

const mixed = (length: number, end: string): string =>
  "aB3dE5gH7jK9".repeat(12).slice(0, length - end.length) + end;
const hex = (length: number, end: string): string =>
  "0a1b2c3d4e5f".repeat(12).slice(0, length - end.length) + end;
const KNOWN = {
  anthropic: `sk-ant-${"api03-"}${mixed(80, "9f2c")}`,
  openai: `sk-proj-${mixed(60, "8e1d")}`,
  google: `AIza${mixed(35, "7d0e")}`,
  groq: `gsk_${mixed(52, "6c3f")}`,
};
const WITHOUT_FORM = {
  mistral: mixed(32, "5b4a"),
  azure: hex(32, "4a5b"),
  cohere: mixed(40, "3c6d"),
  together: hex(64, "2d7e"),
};
const OTHER = `sk-ant-${"api03-"}${mixed(70, "1e8f")}`;

/** `text` holds `keys`, and nobody sees, stores or sends them without a question. */
function isKept(text: string, keys: readonly string[]): void {
  for (const seen of [withHiddenKeys(text), withShortKeys(text)])
    for (const key of keys) expect(seen).not.toContain(key.slice(8, 24));
  expect(holdsKey(text)).toBe(true);
  expect(draftHoldsKey({ text, pastes: [] })).toBe(true);
  expect([...keysIn(text)].sort()).toEqual([...keys].sort());
  expect([...new SentKeys().newIn(text)].sort()).toEqual([...keys].sort());
}

describe.each([
  ...Object.entries(KNOWN).map(([name, key]) => [name, key, false] as const),
  ...Object.entries(WITHOUT_FORM).map(([name, key]) => [name, key, true] as const),
])("a pasted key: %s", (_name, key, isKeyAwaited) => {
  it("is one wherever it stands, sign for sign", () => {
    keepPastedKeys(key, isKeyAwaited);
    keepPastedKeys(OTHER, isKeyAwaited);
    for (const text of [
      key,
      `why is${key}`,
      `${key}now`,
      `slow${key}er`,
      `please look at the shop ${key} and go`,
      `use MISTRAL_API_KEY=${key}`,
      `!echo MISTRAL_API_KEY=${key}`,
      `token:${key}`,
      `first line\n${key}\nlast line`,
      `${key}${key}`,
    ])
      isKept(text, [key]);
    isKept(`${key} ${OTHER}`, [key, OTHER]);
    isKept(`${key}${OTHER}`, [key, OTHER]);
  });
});

const ask = (text: string) =>
  askAboutKeys(new SentKeys().newIn(text), { canSignIn: true, isStored: () => false });
/** The forms whose length is known, as the makers write them. */
const whole = (end: string) => ({
  anthropic: `sk-ant-${"api03-"}${mixed(93, end)}AA`,
  openai: `sk-proj-${mixed(74, end)}${"T3Blbk"}FJ${mixed(74, end)}`,
  groq: `gsk_${mixed(52, end)}`,
  google: `AIza${mixed(35, end)}`,
});

describe("a key that was copied over several lines", () => {
  it.each(Object.entries(whole("0a9b")))(
    "is one key, and is used in one piece: %s",
    (_name, key) => {
      for (const [paste, box] of [
        [`${key.slice(0, 20)}\r\n  ${key.slice(20)}\n`, `${key.slice(0, 20)}\n  ${key.slice(20)}`],
        [
          `the key is ${key.slice(0, 24)}\n${key.slice(24)}\nplease`,
          `${key.slice(0, 24)}\n${key.slice(24)}`,
        ],
        [
          `${key.slice(0, 18)}\n${key.slice(18, 28)}\n${key.slice(28)}`,
          `${key.slice(0, 18)}\n${key.slice(18, 28)}\n${key.slice(28)}`,
        ],
      ] as const) {
        keepPastedKeys(paste);
        isKept(`use ${box} now`, [box]);
        expect(ask(`use ${box} now`).key).toBe(key);
      }
    },
  );

  it("is the same key when it is pasted once more in one line", () => {
    const { anthropic: key } = whole("6f5e");
    keepPastedKeys(`${key.slice(0, 40)}\n${key.slice(40)}`);
    keepPastedKeys(key);
    isKept(`use ${key}`, [key]);
    expect(ask(`use ${key}`).key).toBe(key);
  });

  it("is still one when a part of it is deleted", () => {
    const key = whole("7e6d").anthropic;
    const [start, rest] = [key.slice(0, 60), key.slice(60)];
    keepPastedKeys(`${start}\n${rest}`);
    isKept(`the shop ${start}and more`, [start]);
    isKept(`the shop ${rest}`, [rest]);
    // The form of this one does not show where it ends: its first line is a part of a key all the same, and the other line is not.
    const unclear = `sk-proj-${mixed(18, "2c1b")}`;
    keepPastedKeys(`${unclear}\nmy-key-2`);
    isKept(`the shop ${unclear}and more`, [unclear]);
    expect(holdsKey("the shop my-key-2")).toBe(false);
  });
});

describe("a key and another line in one paste", () => {
  const others = [
    "proj_aB3dE5gH7jK9aB3dE5gH7jK9",
    "org-aB3dE5gH7jK9",
    "my-key-2",
    "user42",
    "2025-12-27",
    "please",
    "1234567890",
  ];
  it.each(Object.entries(whole("5c4b")))(
    "stay two things when the key is whole: %s",
    (_name, key) => {
      for (const other of others) {
        const text = `${key}\n${other}`;
        keepPastedKeys(text);
        expect(ask(text).key, other).toBe(key);
        expect(withHiddenKeys(text), other).toMatch(new RegExp(`••••••\\n${other}$`, "u"));
      }
    },
  );

  it.each(Object.entries(whole("8a7b")))(
    "sign in with the key alone when a word is glued to its end: %s",
    (_name, key) => {
      const text = `${key}shop please`;
      keepPastedKeys(text);
      expect(withHiddenKeys(text)).not.toContain(key.slice(-8));
      expect(ask(text).key).toBe(key);
      expect(restOfMessage(text)).toBe("shop please");
    },
  );

  it("are never signed in with together when nothing shows where the key ends", () => {
    const key = `sk-proj-${mixed(90, "4d3c")}`;
    for (const other of others) {
      const text = `${key}\n${other}`;
      keepPastedKeys(text);
      expect([undefined, key], other).toContain(ask(text).key);
      expect(withHiddenKeys(text)).not.toContain(key.slice(-16));
    }
    expect(ask(`${key}\nmy-key-2`).choices.map(({ answer }) => answer)).toEqual(["back", "send"]);
  });

  it("are two keys when the other line is a key", () => {
    const keys = [
      ...Object.values(whole("3e2d")),
      `sk-proj-${mixed(80, "2f1e")}`,
      `sk-${hex(32, "1a0f")}`,
    ];
    for (const one of keys)
      for (const two of keys.filter((it) => it !== one)) {
        keepPastedKeys(`${one}\n${two}`);
        isKept(`${one}\n${two}`, [one, two]);
        expect(ask(`${one}\n${two}`).key).toBeUndefined();
      }
  });
});

describe("everyday pastes", () => {
  const names = [
    "packages/cli/src/chat/tui/App.key-after-refused-key.test.tsx",
    "/Users/me/work/shop2/src/cartItems/checkoutPage3/index2",
    "feature/1234-memory-put-reaches-the-chat-2",
    "dependabot/npm_and_yarn/react-19.0.1",
    "https://example.com/docs/anthropic-api-keys?ref=nav2",
    "https://example.com/a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6",
    "node_modules/.pnpm/react@19.0.0_abc123/node_modules/react",
    "useEffectOnceWithCleanupAndRetries2TimesOnly",
  ];
  const lines = [...everydayLines(), ...names];
  const areKeys = () => lines.filter((line) => holdsKey(line));
  it("hold no key", () => {
    for (const line of lines) keepPastedKeys(line);
    expect(areKeys()).toEqual([]);
  });
  it("hold one after a refused key only where nothing tells them from a key without a form", () => {
    for (const line of lines) keepPastedKeys(line, true);
    // A SHA-256, an MD5, a trace id, a text in base64 and a row of the keyboard.
    expect(areKeys().map((line) => keysIn(line)[0]?.slice(0, 6))).toEqual([
      "e3b0c4",
      "d41d8c",
      "4bf92f",
      "SGVsbG",
      "qwerty",
    ]);
  });
});

describe("a line for the shell", () => {
  it("and what it printed go to the model without the key", () => {
    for (const [end, isKeyAwaited] of [
      ["1f2e", true],
      ["2e3d", false],
    ] as const) {
      const key = isKeyAwaited ? mixed(32, end) : `sk-ant-${"api03-"}${mixed(60, end)}`;
      keepPastedKeys(key, isKeyAwaited);
      const results = new SettledLaneResults();
      results.typed(`echo NAME=${key}`, `NAME=${key}\nexit 0`, "s", "vendor");
      const row = settledResultsRow(results.forModel("s") ?? "").content;
      expect(row).toContain("echo NAME=");
      expect(row).not.toContain(key.slice(8, 24));
    }
  });
});
