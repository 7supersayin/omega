/** A pasted text stays a text however it is changed in the message box, and what was typed or dropped beside it goes along. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  askedInPasteLine,
  attachmentIsThere,
  detectAttachmentRefs,
  leftInPasteLine,
  pasteOf,
} from "./image-input.js";
import { type Paste, pastesOfChat } from "./pasted-names.js";

let desk: string;
beforeEach(() => {
  desk = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-pasted-")));
  for (const name of ["pay.png", "plan.png", "my shot.png", "pay.png.gpg"])
    writeFileSync(path.join(desk, name), "\x89PNG\r\n\x1a\n", "latin1");
});
afterEach(() => rmSync(desk, { recursive: true, force: true }));
const at = (name: string): string => path.join(desk, name);

function read(message: string, ...pasted: readonly (string | Paste)[]) {
  const found = detectAttachmentRefs(message, attachmentIsThere, {
    pasted,
    isThere: attachmentIsThere,
  });
  return {
    ...found,
    goes: found.refs.map(({ value }) => path.basename(value)),
    left: (found.leftInPaste ?? []).map((name) => path.basename(name)),
  };
}
const NOTHING_GOES = { goes: [], left: ["pay.png"] };

describe("a pasted text that was changed in the message box", () => {
  const mail = (): string =>
    `Backup of last night:\n${at("pay.png")}\n${at("plan.png")}\nDone in 4 s. Regards`;

  it.each<[string, (text: string) => string]>([
    ["its last sign was taken away", (text) => text.slice(0, -1)],
    ["its last word was taken away", (text) => text.replace(" Regards", "")],
    ["its first word is another one", (text) => text.replace("Backup", "Copy")],
    [
      "its first and its last line are others",
      (text) => text.replace(/^.*$/mu, "Hello").replace(/.*$/u, "Bye"),
    ],
    ["a word was put in", (text) => text.replace("last night", "the last night")],
    ["a line was put in between", (text) => text.replace("\n", "\nand more:\n")],
    [
      "something was typed before and behind it",
      (text) => `what is this? ${text.slice(1)} and why`,
    ],
    ["only its names are left", (text) => text.split("\n").slice(1, 3).join("\n")],
  ])("gives none of its files: %s", (_what, change) => {
    const text = change(mail());
    const { goes, left, cleanedText } = read(text, mail());
    expect({ goes, left }).toEqual({ goes: [], left: ["pay.png", "plan.png"] });
    expect(cleanedText).toBe(text);
  });

  it.each<[string, (text: string) => string]>([
    ["the last sign away", (text) => text.slice(0, -1)],
    ["a word put in", (text) => text.replace("job", "night job")],
    ["another first letter", (text) => `T${text.slice(1)}`],
    ["another word before the name", (text) => text.replace("cp", "mv")],
    ["a letter of the name itself", (text) => text.replace("pay2", "pay")],
    ["the end of the name away", (text) => text.replace(".png.gpg /srv", ".png")],
  ])("of one line gives nothing either: %s", (what, change) => {
    const name = what.startsWith("a letter")
      ? "pay2.png"
      : what.startsWith("the end")
        ? "pay.png.gpg"
        : "pay.png";
    const line = `the job ran cp ${at(name)} /srv`;
    const { goes, left } = read(change(line), line);
    expect({ goes, left }).toEqual(NOTHING_GOES);
  });

  it("gives nothing the second time either, when it comes back with Up and is changed again", () => {
    const line = `see ${at("pay.png")} now`;
    const pastes = pastesOfChat((text) => pasteOf(text, attachmentIsThere));
    const once = line.replace("see", "look at");
    pastes.into(once, [line]);
    expect(read(once, ...pastes.of(once))).toMatchObject(NOTHING_GOES);
    const twice = once.slice(0, -1);
    expect(read(twice, ...pastes.of(twice))).toMatchObject(NOTHING_GOES);
  });

  it("gives nothing when the message comes back and almost nothing stands beside the name", () => {
    const send = pastesOfChat((text) => pasteOf(text, attachmentIsThere));
    const [paste, first] = [
      `cp\n${at("pay.png")}`,
      `page at see that nothing\n${at("pay.png")} and more was night`,
    ];
    send.into(first, [paste]);
    expect(read(first, ...send.of(first)).goes).toEqual([]);
    let now = first;
    for (const word of ["night", "more", "page", "see"]) {
      now = now.replace(word, "");
      expect(read(now, ...send.of(now)), word).toMatchObject(NOTHING_GOES);
    }
    // Another message that the person writes has nothing of it.
    const other = `what stands on ${at("pay.png")}`;
    expect(read(other, ...send.of(other)).goes).toEqual(["pay.png"]);
  });

  it("holds the pictures of the web back as well", () => {
    const line = "the shop shows https://h.test/home.png on its first page";
    expect(read(line.slice(0, -1), line).refs).toEqual([]);
  });
});

describe("beside a pasted text", () => {
  const log = (): string => `the log: cp ${at("pay.png")} /srv`;

  it("a name that was typed goes along, once, and nobody reads that it stayed behind", () => {
    for (const paste of [log(), log().slice(0, -1)]) {
      const { goes, left, cleanedText } = read(`see ${at("pay.png")} and ${paste}`, log());
      expect({ goes, left }).toEqual({ goes: ["pay.png"], left: [] });
      expect(cleanedText).toBe(`see and ${paste}`);
    }
  });

  it("a name that was dropped goes along, before the text and behind it", () => {
    for (const paste of [log(), log().slice(0, -1)]) {
      expect(read(`${at("pay.png")} what about ${paste}`, at("pay.png"), log()).goes).toEqual([
        "pay.png",
      ]);
      expect(read(`${paste}\n${at("pay.png")}`, log(), at("pay.png")).goes).toEqual(["pay.png"]);
    }
    // The text had the name too, and there it was taken out.
    expect(read(`${at("pay.png")} what about the log: cp`, at("pay.png"), log()).goes).toEqual([
      "pay.png",
    ]);
  });

  it("a drop that was taken out again does not give the file that the text names", () => {
    expect(read(log(), log(), at("pay.png"))).toMatchObject(NOTHING_GOES);
  });

  it("a name with one and the same word before it in both goes along when it was typed", () => {
    for (const paste of [`cp ${at("pay.png")} /srv`, `cp ${at("pay.png")} /sr`]) {
      const { goes, left } = read(
        `why does cp ${at("pay.png")} fail? ${paste}`,
        `cp ${at("pay.png")} /srv`,
      );
      expect({ goes, left }).toEqual({ goes: ["pay.png"], left: [] });
    }
  });

  it("the same text pasted twice and changed once gives nothing", () => {
    const text = `our nightly job said that ${at("pay.png")} is broken now`;
    expect(read(`${text}\n${text.replace("our", "The")}`, text, text)).toMatchObject(NOTHING_GOES);
  });

  it("the rest of a name that was typed behind it makes that name a typed one", () => {
    const folder = `it lies in ${desk}${path.sep}`;
    expect(read(`${folder}pay.png`, folder).goes).toEqual(["pay.png"]);
    expect(read(`${at("pa")}y.png is it`, at("pa")).goes).toEqual(["pay.png"]);
  });

  it("a file that the text names with @ goes along, and one line says which", () => {
    const text = `compare @${at("plan.png")} with ${at("pay.png")} please`;
    const { goes, left, refs, askedInPaste } = read(text, text);
    expect({ goes, left }).toEqual({ goes: ["plan.png"], left: ["pay.png"] });
    const sent = refs.map(({ value }) => value);
    expect(askedInPasteLine(askedInPaste, sent)).toBe(
      "plan.png goes along, because the text you pasted names it with @.",
    );
    expect(askedInPasteLine(askedInPaste, [])).toBeUndefined(); // it could not be sent, and another line says why
    expect(read(`see @${at("plan.png")}`).askedInPaste).toBeUndefined();
    const all = ["/a.png", "/b.png", "/c.png", "/d.png"];
    expect(askedInPasteLine(all, all)).toBe(
      "4 files go along, because the text you pasted names them with @.",
    );
  });
});

describe("a drop that was taken apart in the message box", () => {
  it.each(["\n", " "])(
    "keeps the files that are left, dropped with '%s' between them",
    (between) => {
      const drop = [at("pay.png"), at("my shot.png"), at("plan.png")];
      expect(
        read(`${drop[0]}${between}${drop[2]} which is better?`, drop.join(between)).goes,
      ).toEqual(["pay.png", "plan.png"]);
      expect(read(`first ${drop[1]}, then ${drop[0]}.`, drop.join(between))).toMatchObject({
        goes: ["my shot.png", "pay.png"],
        cleanedText: "first, then.",
      });
    },
  );
});

describe("the pastes of a chat", () => {
  const pastes = () => {
    const judged: string[] = [];
    return {
      judged,
      ...pastesOfChat((text) => {
        judged.push(text);
        return pasteOf(text, attachmentIsThere);
      }),
    };
  };

  it("are judged once, when they come: a file that is gone later was still dropped", () => {
    const { into, of, judged } = pastes();
    const drop = `${at("pay.png")}\n${at("my shot.png")}`;
    into(drop, [`${drop}\n`, drop]);
    expect(read(drop, ...of(drop)).goes).toEqual(["pay.png", "my shot.png"]);
    rmSync(at("my shot.png"));
    expect(read(drop, ...of(drop)).goes).toEqual(["pay.png"]);
    into("again", [drop]);
    expect(judged).toEqual([drop]);
  });

  it("do not hold back what is typed in a later message", () => {
    const { into, of } = pastes();
    const log = `the build wrote\n${at("pay.png")}\nand then it stopped with code 3`;
    into(log, [log]);
    into("look", [
      `look at ${at("other.png")}`,
      "look at /srv/app.log",
      `look at ${at("pay.png")}.bak`,
    ]);
    for (const later of [`what is the matter with ${at("pay.png")}`, `look at ${at("plan.png")}`])
      expect(read(later, ...of(later))).toMatchObject({ goes: [path.basename(later)], left: [] });
    expect(read(log.slice(0, -1), ...of(log.slice(0, -1)))).toMatchObject(NOTHING_GOES);
  });

  it("go with the oldest first when there are many, never those of the message itself", () => {
    const { into, of } = pastes();
    const texts = Array.from({ length: 250 }, (_, nth) => `line ${nth} of /var/log`);
    for (const text of texts) into(text, [text]);
    const last = of("x").map(({ text }) => text);
    expect(last).toHaveLength(200);
    expect(last.at(-1)).toBe(texts.at(-1));
    const huge = ["a", "b", "c"].map((sign) => `/${sign.repeat(5_000_000)}`);
    into("huge", huge);
    expect(of("huge").map(({ text }) => text)).toEqual(huge);
  });
});

describe("a message of a chat that was opened again", () => {
  const chat = (...rows: readonly string[]) => {
    const { savedIn } = pastesOfChat((text) => ({ text }));
    const history = rows.map((content) => ({ role: "user" as const, content }));
    const isThere = attachmentIsThere;
    return (message: string, pasted: readonly string[] = []) => {
      const saved = savedIn("chat-1", history, message);
      history.push({ role: "user", content: message });
      const found = detectAttachmentRefs(message, isThere, { pasted, saved, isThere });
      return { ...found, goes: found.refs.map(({ value }) => path.basename(value)) };
    };
  };
  const mail = (): string => `Backup of last night:\n${at("pay.png")}\nDone in 4 s. Regards`;

  it("is read as the first time: what was a word stays one, also when a sign of it is changed", () => {
    for (const back of [mail(), mail().slice(0, -1)]) {
      const { goes, leftInPaste, leftAsWord } = chat("hello", mail())(back);
      expect({ goes, leftInPaste, leftAsWord }).toEqual({
        ...{ goes: [], leftInPaste: undefined, leftAsWord: [at("pay.png")] },
      });
      expect(leftInPasteLine(leftInPaste, leftAsWord)).toBe(
        "pay.png went as a word the first time too, so Omega gets only its name. To give it along, drop it here or write @ before the name.",
      );
    }
  });

  it("does not hold back a picture that went along, one that is dropped now, or a new question", () => {
    const sent = `what is this\n\n[1 attachment supplied for this turn; "pay.png" went along with this message only and is no longer in view]`;
    expect(chat(sent)(`what is this ${at("pay.png")}`).goes).toEqual(["pay.png"]);
    expect(chat(mail())(at("pay.png"), [at("pay.png")]).goes).toEqual(["pay.png"]);
    expect(chat(mail())(`what stands on ${at("pay.png")} here`).goes).toEqual(["pay.png"]);
  });

  it("of which one file went along and another stayed a word is read like that again", () => {
    const row = `what about the log: cp ${at("pay.png")} /srv\n\n[1 attachment supplied for this turn; "plan.png" went along with this message only and is no longer in view. To see it again, open the file or ask for it]`;
    const message = `${at("plan.png")} what about the log: cp ${at("pay.png")} /srv`;
    for (const back of [message, message.slice(0, -1)]) {
      const { goes, leftAsWord } = chat(row)(back);
      expect({ goes, leftAsWord }).toEqual({ goes: ["plan.png"], leftAsWord: [at("pay.png")] });
    }
  });

  it("is not looked for as long as a message names no file that is there", () => {
    const saved = (): never => {
      throw new Error("asked");
    };
    const isThere = attachmentIsThere;
    const read = (text: string) =>
      detectAttachmentRefs(text, isThere, { pasted: [], saved, isThere });
    expect(read(`why is ${at("gone.png")} not in src/a.png or on https://h.test/x`).refs).toEqual(
      [],
    );
    expect(() => read(`see ${at("pay.png")}`)).toThrow("asked");
  });

  it("is only one that was there when the chat was opened: a file that Omega made since goes along", () => {
    const ask = chat("hello");
    const wish = `draw the chart as ${at("chart.png")} please`;
    expect(ask(wish).goes).toEqual([]);
    writeFileSync(at("chart.png"), "x");
    expect(ask(wish).goes).toEqual(["chart.png"]);
  });
});

describe("the line about files that stayed behind", () => {
  it("is not said about a file that went along under another spelling", () => {
    const text = `cp ${at("my shot.png")} /srv`;
    const { goes, left, leftInPaste } = read(
      `'${at("my shot.png")}' and ${text}`,
      `'${at("my shot.png")}'`,
      text,
    );
    expect({ goes, left }).toEqual({ goes: ["my shot.png"], left: [] });
    expect(leftInPasteLine(leftInPaste)).toBeUndefined();
  });
});
