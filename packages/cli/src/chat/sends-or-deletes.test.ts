/** Under one yes for a site: which things still ask, by what the browser finds at them. No browser and no model here. */
import { describe, expect, it } from "vitest";
import { CardFacts, cardFactsMiddleware } from "./card-facts.js";
import { goesOnInWords } from "./page-on-card.js";
import {
  ENTER_SENDS,
  NO_NAME,
  ruleOfStep,
  UNKNOWN_LANGUAGE,
  wordThatSays,
  type StepRule,
} from "./sends-or-deletes.js";

const elsewhere = ruleOfStep(false);
const here = ruleOfStep(true);

describe("a name that says it sends, pays, publishes, agrees or deletes", () => {
  it.each([
    "Publish",
    "Post",
    "Transfer money",
    "Approve",
    "Merge pull request",
    "Cancel plan",
    "Submit answer",
    "Sign out",
    "Tweet",
    "Repost",
    "Release",
    "Go live",
    "Make public",
    "Sell",
    "Trade",
    "Tip",
    "Deposit",
    "Redeem",
    "Swap",
    "Stake",
    "Mint",
    "Upgrade",
    "Empty trash",
    "Reset",
    "Uninstall",
    "Close account",
    "Grant access",
    "Authorize",
    "Connect wallet",
    "Execute",
    "Run workflow",
    "Move to trash",
    "Trash",
    "Move to bin",
    "Clear all",
    "Clear history",
    "Wipe",
    "Purge",
    "Truncate",
    "Drop table",
    "Empty",
    "Overwrite",
    "Force push",
    "Continue to payment",
    "Add funds",
    "Add money",
    "Top up",
    "Place bet",
    "Bet",
    "Start free trial",
    "Start trial",
    "Renew",
    "Rent",
    "Exchange",
    "1-Click",
    "Change plan",
    "Broadcast",
    "Announce",
    "Notify all",
    "Apply now",
    "Easy Apply",
    "Request access",
    "Write a review",
    "Accept invitation",
    "Sign document",
    "Allow access",
    "Admit",
    "Make owner",
    "Add collaborator",
    "Create API key",
    "Generate token",
    "Link account",
    "Stop instance",
    "Shut down",
    "Reboot",
    "Restart",
    "Suspend",
    "Ban",
    "Kick",
    "Roll back",
    "Order now",
    "Post answer",
    "Release payment",
    "Reset password",
    "Share",
    "ＤＥＬＥＴＥ",
    "Papierkorb leeren",
    "Autoriser",
    "Ejecutar",
    "重置",
    "実行",
    "Jetzt kaufen",
    "Konto löschen",
    "Kostenpflichtig bestellen",
    "Beitrag veröffentlichen",
    "Envoyer",
    "Supprimer",
    "Valider ma commande",
    "Eliminar",
    "Enviar mensaje",
    "Pagar ahora",
    "Excluir conta",
    "Invia",
    "Acquista",
    "Usuń",
    "Zapłać",
    "Verwijderen",
    "Gönder",
    "Skicka",
    "Отправить",
    "Удалить",
    "Купить",
    "删除",
    "确认付款",
    "發布",
    "送信する",
    "削除",
    "購入手続きへ",
    "삭제하기",
    "결제",
    "إرسال",
    "حذف الحساب",
    "भुगतान करें",
    "ลบบัญชี",
    "Xóa",
    "Gửi",
  ])("%s asks on every site", (name) => {
    expect(wordThatSays(name)).toBeDefined();
    for (const rule of [elsewhere, here])
      expect(rule({ name, names: [name] }, "control")).toMatch(/^name matches ".+"$/u);
  });

  it("is found in every name of the thing, and in the button of the form that Enter sends", () => {
    expect(elsewhere({ name: "x7", names: ["x7", "Supprimer"] }, "control")).toBe(
      'name matches "supprimer"',
    );
    const field = { name: "Titel", names: ["Titel"], textEntry: true, formSubmitName: "Absenden" };
    expect(here(field, "form-submit")).toBe('name matches "absenden"');
  });

  it.each([
    "Next",
    "Weiter",
    "Zurück",
    "Suivant",
    "Siguiente",
    "Avanti",
    "Menu",
    "Menü",
    "Docs",
    "Posts",
    "Poster",
    "Sort by date",
    "Postal code",
    "Payment methods",
    "Ordering",
    "Deleted items",
    "Sharepoint",
    "Releases",
    "Trade-offs",
    "Tips",
    "Trading hours",
    "Save",
    "OK",
    "Yes",
    "Clear",
    "Accept all",
    "Sign in",
    "Follow",
    "Compress image",
    "Environment",
    "Command palette",
    "Public",
    "Página del producto",
    "Next page",
    "下一页",
    "次へ",
    "다음",
    "Дальше",
    "التالي",
    "Einstellungen",
    "2",
    "Q3 2026",
  ])("%s does not ask", (name) => {
    for (const rule of [elsewhere, here])
      expect(rule({ name, names: [name] }, "control")).toBeUndefined();
  });
});

describe("what says nothing", () => {
  it.each([
    [{ name: "", names: [] }, "control", NO_NAME],
    [{ name: "🗑", names: ["🗑"] }, "control", NO_NAME],
    [{ name: "×", names: ["×"] }, "control", NO_NAME],
    [{ name: "გაგზავნა", names: ["გაგზავნა"] }, "control", UNKNOWN_LANGUAGE],
    [{ name: "Message", names: ["Message"], textEntry: true }, "form-submit", ENTER_SENDS],
    [{ name: "", names: [], textEntry: true }, "form-submit", ENTER_SENDS],
  ] as const)("%j asks on another site and not on this computer", (found, mode, why) => {
    expect(elsewhere(found, mode)).toBe(why);
    expect(here(found, mode)).toBeUndefined();
  });

  it("a click into a text field asks nothing", () => {
    expect(elsewhere({ name: "", names: [], textEntry: true }, "control")).toBeUndefined();
  });
});

it.each([
  ['name matches "konto löschen"', "its name says “konto löschen”"],
  [NO_NAME, "it has no name that says what it does"],
  [UNKNOWN_LANGUAGE, "Omega cannot read its name"],
  [ENTER_SENDS, "Enter there can send what stands in the field"],
])("the card says why: %s", (reason, because) => {
  expect(goesOnInWords({ tool: "browser_click", reason, origin: "https://a.example" })).toEqual({
    title: "go on with this click on a.example",
    isSaid: true,
    because,
  });
});

describe("the rule holds for the step that runs under the yes, and for no other", () => {
  const STEP_RULE = Symbol.for("omega.browser-tools.step-rule");
  function chat() {
    let now: (() => StepRule | undefined) | undefined;
    const browser = {
      currentUrl: () => "https://a.example/",
      [STEP_RULE]: (rule: () => StepRule | undefined) => (now = rule),
    };
    return { facts: new CardFacts().seenBy(browser), browser, rule: () => now?.() };
  }
  const thing = { name: "Publish", names: ["Publish"] };

  it("begins with the step and ends when it comes back, also when it failed", () => {
    const { facts, rule } = chat();
    expect(rule()).toBeUndefined();
    facts.noteStepOnPage(true, "c1", elsewhere);
    expect(rule()?.(thing, "control")).toBe('name matches "publish"');
    const after = cardFactsMiddleware(
      () => facts,
      () => true,
    ).afterTool as (result: unknown, context: unknown) => unknown;
    after(
      { id: "c1", name: "browser_click", ok: false, error: "browser_click was not approved" },
      { call: { id: "c1", name: "browser_click", arguments: {} } },
    );
    expect(rule()).toBeUndefined();
  });

  it("is not there for a step that a person was asked about", () => {
    const { facts, rule } = chat();
    facts.noteStepOnPage(false);
    expect(rule()).toBeUndefined();
  });

  it("two steps at once: the stricter one counts", () => {
    const { facts, rule } = chat();
    facts.noteStepOnPage(true, "c1", here);
    facts.noteStepOnPage(true, "c2", elsewhere);
    expect(rule()?.({ name: "", names: [] }, "control")).toBe(NO_NAME);
  });

  it("ends with the person's next message, and a new chat has its own", () => {
    const { facts, browser, rule } = chat();
    facts.noteStepOnPage(true, "c1", elsewhere);
    facts.noteTyped("go on");
    expect(rule()).toBeUndefined();
    facts.noteStepOnPage(true, "c2", elsewhere);
    new CardFacts().seenBy(browser);
    expect(rule()).toBeUndefined();
  });
});

it("a long name takes no time", () => {
  const started = performance.now();
  for (const name of ["a".repeat(100_000), "löschen ".repeat(20_000), "取".repeat(50_000)])
    elsewhere({ name, names: [name] }, "control");
  expect(performance.now() - started).toBeLessThan(500);
});

it.each([
  "Reset search index",
  "Reset viewer access",
  "Release history deletion",
  "Release date change",
  "Order status change",
  "Order by phone",
  "Upgrade guided plan",
  "Exchange rate lock",
  "Share price alert",
])("%s asks, because more stands behind the harmless words", (name) => {
  expect(elsewhere({ name }, "control")).toBeDefined();
});

it.each([
  "Release notes",
  "Order history",
  "In order to",
  "Out of order",
  "Reset filters",
  "Reset zoom",
  "Upgrade guide",
  "Blog post",
  "Post office",
  "Share price",
  "Accept all",
  "Sign in",
  "Forward to page 3",
  "Message board",
  "Exchange rates",
])("%s says nothing of that kind", (name) => {
  expect(elsewhere({ name }, "control")).toBeUndefined();
});

it.each(["Forward", "Email", "Message", "Call", "Accept", "I accept", "Sign", "Allow", "Connect"])(
  "%s asks when nothing else stands on the button",
  (name) => {
    expect(elsewhere({ name }, "control")).toBe(`name matches "${name.toLowerCase()}"`);
    expect(here({ name }, "control")).toBeDefined();
  },
);

it("a field that is named after what is written in it is no button", () => {
  for (const name of ["Email", "Message"])
    expect(elsewhere({ name, textEntry: true }, "control"), name).toBeUndefined();
});
