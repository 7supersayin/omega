import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redactFindings, scanSecretsAndPii } from "@omega/memory";
import { describe, expect, it } from "vitest";
import { KEY_BEHIND_A_WORD, KEY_STARTS, WRITTEN_SIGN } from "./secret-key-starts.js";
import {
  redactSecretsInText,
  redactSecretValuesInText,
  SECRET_VALUE_PATTERNS,
  type SecretShapeClass,
  secretValueShape,
} from "./secret-redaction.js";

const small = "abcdefghijklmnopqrstuvwxyz";
const capital = small.toUpperCase();
const digit = "0123456789";
const letters = small + capital + digit;
const web = `${letters}-_`;
const hex = `${digit}abcdef`;
/** Bytes as if by chance, and the same ones in every run: a test that is red once is red again. */
let drawn = 0;
const randomBytes = (outputLength: number): Buffer => {
  drawn += 1;
  return createHash("shake256", { outputLength }).update(`made for this test ${drawn}`).digest();
};
let pool: Buffer = Buffer.alloc(0);
const randomInt = (most: number): number => {
  if (pool.length < 4) pool = randomBytes(65_536);
  const value = pool.readUInt32LE() % most;
  pool = pool.subarray(4);
  return value;
};
const some = (from: string, length: number): string =>
  Array.from({ length }, () => from[randomInt(from.length)]).join("");

const randomUUID = (): string =>
  `${some(hex, 8)}-${some(hex, 4)}-4${some(hex, 3)}-a${some(hex, 3)}-${some(hex, 12)}`;

/** How each provider writes its keys. The keys are made here, so none stands in this file. */
const MADE_UP: Readonly<Record<string, () => string>> = {
  "LangSmith, a person's": () => `lsv2_pt_${some(hex, 32)}_${some(hex, 10)}`,
  "LangSmith, a service's": () => `lsv2_sk_${some(hex, 32)}_${some(hex, 10)}`,
  Anthropic: () => `sk-${"ant"}-api03-${some(web, 93)}AA`,
  "OpenAI, a project's": () => `sk-${"proj"}-${some(web, 156)}`,
  "OpenAI, a service's": () => `sk-${"svcacct"}-${some(web, 156)}`,
  "OpenAI, an administrator's": () => `sk-${"admin"}-${some(web, 156)}`,
  OpenRouter: () => `sk-${"or"}-v1-${some(hex, 64)}`,
  Langfuse: () => `sk-${"lf"}-${randomUUID()}`,
  "LangSmith, an older one": () => `ls__${some(hex, 32)}`,
  Jina: () => `jina_${some(web, 60)}`,
  LlamaCloud: () => `llx-${some(letters, 48)}`,
  Mem0: () => `m0-${some(letters, 40)}`,
  Perplexity: () => `pplx-${some(letters, 48)}`,
  NVIDIA: () => `nvapi-${some(web, 64)}`,
  Cerebras: () => `csk-${some(small + digit, 48)}`,
  Replicate: () => `r8_${some(letters, 37)}`,
  Firecrawl: () => `fc-${some(hex, 32)}`,
  ElevenLabs: () => `sk_${some(hex, 48)}`,
  "GitLab, a person's": () => `glpat-${some(web, 20)}`,
  "GitLab, a longer one": () => `glpat-${some(web, 40)}.01.${some(small + digit, 9)}`,
  "GitLab, a deployment's": () => `gldt-${some(web, 20)}`,
  "GitLab, a runner's": () => `glrt-${some(web, 20)}`,
  "GitLab, a trigger's": () => `glptt-${some(hex, 40)}`,
  "GitLab, a job's": () => `glcbt-${some(hex, 2)}_${some(web, 20)}`,
  "GitLab, an app's": () => `gloas-${some(hex, 64)}`,
  npm: () => `npm_${some(letters, 36)}`,
  PyPI: () => `pypi-AgEIcHlwaS5vcmc${some(web, 140)}`,
  "PyPI, for tests": () => `pypi-AgENdGVzdC5weXBpLm9yZw${some(web, 140)}`,
  "Docker, a person's": () => `dckr_pat_${some(web, 27)}`,
  "Docker, an organisation's": () => `dckr_oat_${some(web, 32)}`,
  Terraform: () => `${some(letters, 14)}.atlasv1.${some(web, 67)}`,
  Heroku: () => `HRKU-AA${some(web, 58)}`,
  "Fly, an older one": () => `fo1_${some(web, 43)}`,
  Fly: () => `fm2_${some(`${letters}+/`, 400)}==`,
  "Fly, for an app": () => `fm1a_${some(`${letters}+/`, 300)}`,
  "Fly, for a read": () => `fm1r_${some(`${letters}+/`, 300)}`,
  "DigitalOcean, a person's": () => `dop_v1_${some(hex, 64)}`,
  "DigitalOcean, an app's": () => `doo_v1_${some(hex, 64)}`,
  "DigitalOcean, what renews it": () => `dor_v1_${some(hex, 64)}`,
  Vault: () => `hvs.${some(web, 95)}`,
  "Vault, root": () => `hvs.${some(letters, 24)}`,
  "Vault, a batch": () => `hvb.${some(web, 150)}`,
  "Doppler, a person's": () => `dp.pt.${some(letters, 43)}`,
  "Doppler, a service's": () => `dp.st.dev_personal.${some(letters, 43)}`,
  "Doppler, a service's without a name": () => `dp.st.${some(letters, 43)}`,
  Tailscale: () => `tskey-auth-${some(letters, 11)}CNTRL-${some(letters, 32)}`,
  age: () => `AGE-SECRET-KEY-1${some(capital + digit, 58)}`,
  "1Password": () => `ops_eyJ${some(letters, 300)}=`,
  "Google, an app's": () => `GOCSPX-${some(web, 28)}`,
  "Google, a sign-in": () => `ya29.${some(web, 160)}`,
  "Google, a service account's sign-in": () => `ya29.c.b0${some(web, 200)}`,
  "Google, what renews it": () => `1//0${some(web, 99)}`,
  "Google, Gemini's newer one": () => `AQ.Ab8RN6${some(web, 44)}`,
  "Google, Gemini's newer one, with other letters": () =>
    `AQ.${some(web, 20)}${some(digit, 1)}${some(web, 29)}`,
  Linear: () => `lin_api_${some(letters, 40)}`,
  Notion: () => `ntn_${some(digit, 11)}${some(letters, 35)}`,
  "Notion, an older one": () => `secret_${some(letters, 43)}`,
  Airtable: () => `pat${some(letters, 14)}.${some(hex, 64)}`,
  Atlassian: () => `ATATT3${some(web, 178)}=${some(`${digit}ABCDEF`, 8)}`,
  Bitbucket: () => `ATCTT3${some(web, 180)}=${some(`${digit}ABCDEF`, 8)}`,
  Apify: () => `apify_api_${some(letters, 36)}`,
  "Slack, what renews it": () => `xoxe-1-${some(letters, 146)}`,
  "Slack, an app's": () =>
    `xapp-1-A${some(capital + digit, 10)}-${some(digit, 13)}-${some(hex, 64)}`,
  Telegram: () => `${some("123456789", 1)}${some(digit, 9)}:AA${some(web, 33)}`,
  Figma: () => `figd_${some(web, 40)}`,
  Postman: () => `PMAK-${some(hex, 24)}-${some(hex, 34)}`,
  Shopify: () => `shpat_${some(hex, 32)}`,
  Square: () => `sq0csp-${some(web, 43)}`,
  SendGrid: () => `SG.${some(web, 22)}.${some(web, 43)}`,
  Resend: () => `re_${some(letters, 8)}_${some(letters, 24)}`,
  "Supabase, a person's": () => `sbp_${some(hex, 40)}`,
  "Supabase, a project's": () => `sb_secret_${some(web, 31)}`,
  Databricks: () => `dapi${some(hex, 32)}`,
  PostHog: () => `phx_${some(letters, 43)}`,
  "Sentry, an organisation's": () => `sntrys_eyJ${some(letters, 90)}=_${some(letters, 43)}`,
  "Sentry, a person's": () => `sntryu_${some(hex, 64)}`,
  "Grafana, a service's": () => `glsa_${some(letters, 32)}_${some(hex, 8)}`,
  "Grafana Cloud": () => `glc_eyJ${some(letters, 90)}==`,
  Fireworks: () => `fw_${some(letters, 24)}`,
  Together: () => `tgp_v1_${some(web, 43)}`,
  Bedrock: () => `ABSK${some(`${letters}+/`, 128)}=`,
  "Bedrock, made by the console": () => `ABSKQmVkcm9ja0FQSUtleS${some(`${letters}+/`, 108)}=`,
  "Bedrock, for some hours": () => `bedrock-api-key-${some(`${letters}+/`, 900)}=`,
  "GitHub, an app's since 2026": () =>
    `ghs_${some("123456789", 1)}${some(digit, 4)}_${[
      { alg: "ES256", typ: "JWT" },
      { iss: some(letters, 60) },
    ]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .concat(some(web, 86))
      .join(".")}`,
  "Cloudflare, of a whole account": () => `cfk_${some(letters, 48)}`,
  "Cloudflare, a person's": () => `cfut_${some(letters, 48)}`,
  "Cloudflare, an account's": () => `cfat_${some(letters, 48)}`,
  "Vercel, a person's": () => `vcp_${some(letters, 56)}`,
  "Vercel, an integration's": () => `vci_${some(letters, 56)}`,
  "Vercel, an app's": () => `vca_${some(letters, 56)}`,
  "Vercel, what renews it": () => `vcr_${some(letters, 56)}`,
  "Vercel, for models": () => `vck_${some(letters, 56)}`,
  Tavily: () => `tvly-dev-${some(letters, 32)}`,
  Pinecone: () => `pcsk_${some(letters, 6)}_${some(letters, 63)}`,
  E2B: () => `e2b_${some(hex, 40)}`,
  Daytona: () => `dtn_${some(hex, 64)}`,
  // Known before, but one of 64 ends in "-" and was shown.
  "Google, a key": () => `AIza${some(web, 35)}`,
};

/** The places a key stands in when no name says that it is one. */
const PLACES: readonly ((key: string) => string)[] = [
  (key) => `I use ${key} for the calls`,
  (key) => `the server answered 401 to ${key}.`,
  (key) => `["${key}","next"]`,
  (key) => `https://example.test/hook/${key}/run`,
  (key) => `${key}\n`,
  // Behind a sign written with letters: a line break in a JSON text, a "=" in an address, a colour of the terminal.
  (key) => JSON.stringify({ out: `my key:\n${key}\nthat is all` }),
  (key) => `GET /run?token%3D${key}%26x`,
  (key) => `\u001b[1;32m${key}\u001b[0m`,
];

/** What of the key is still there, without its beginning. */
const shown = (key: string, text: string): boolean => {
  const secret = key.slice(-24);
  return text.includes(secret) || text.includes(secret.slice(0, 12));
};

describe("a key without a name before it", () => {
  it.each(Object.entries(MADE_UP))("%s is hidden, 300 made-up ones of 300", (_name, make) => {
    for (let round = 0; round < 300; round += 1) {
      const key = make();
      const line = PLACES[round % PLACES.length]!(key);
      expect(shown(key, redactSecretsInText(line)), line.length.toString()).toBe(false);
    }
  });

  it("has a row for each made-up key, and each row a made-up key", () => {
    for (const { start, pattern } of KEY_STARTS) {
      const key = Object.values(MADE_UP)
        .map((make) => make())
        .find((made) => made.includes(start) && new RegExp(pattern).test(made));
      expect(key, pattern).toBeDefined();
    }
    for (const { pattern } of KEY_STARTS)
      expect(SECRET_VALUE_PATTERNS.map(({ source }) => source)).toContain(
        new RegExp(pattern).source,
      );
  });
});

/** A key of each named shape. A shape that is new in the table has no row here, and the types say so. */
const NAMED: Readonly<Record<SecretShapeClass, () => string>> = {
  "private-key": () =>
    [`-----BEGIN ${"PRIVATE"} KEY-----`, some(letters, 64), `-----END ${"PRIVATE"} KEY-----`].join(
      "\n",
    ),
  "openai-key": () => `sk-${"proj"}-${some(letters, 60)}`,
  "anthropic-key": () => `sk-${"ant"}-api03-${some(letters, 93)}`,
  "github-token": () => `ghp_${some(letters, 36)}`,
  "stripe-key": () => `sk_${"live"}_${some(letters, 24)}`,
  "aws-access-key-id": () => `AKIA${some(capital + digit, 16)}`,
  "huggingface-token": () => `hf_${some(letters, 34)}`,
  "slack-token": () => `xoxb-${some(digit, 12)}-${some(letters, 24)}`,
  "google-api-key": MADE_UP["Google, a key"]!,
  "groq-key": () => `gsk_${some(letters, 52)}`,
  "xai-key": () => `xai-${some(letters, 80)}`,
  "fireworks-key": MADE_UP["Fireworks"]!,
  "together-key": MADE_UP["Together"]!,
  "bedrock-key": MADE_UP["Bedrock"]!,
  "tavily-key": MADE_UP["Tavily"]!,
  "pinecone-key": MADE_UP["Pinecone"]!,
  "e2b-key": MADE_UP["E2B"]!,
  "daytona-key": MADE_UP["Daytona"]!,
  "json-web-token": () =>
    [{ alg: "HS256" }, { sub: some(letters, 12) }]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .concat(some(web, 43))
      .join("."),
};

it.each(Object.entries(NAMED))(
  "%s is hidden in a command's output as in every other text",
  (shape, make) => {
    for (let round = 0; round < 80; round += 1) {
      const key = make();
      expect(secretValueShape(key)).toBe(shape);
      const text = PLACES[round % PLACES.length]!(key);
      expect(shown(key, redactFindings(text, scanSecretsAndPii(text))), text).toBe(false);
    }
  },
);

/** The forms that a table asks about only where a word begins: in one of them any id could stand behind a word. */
const ONLY_WHERE_A_WORD_BEGINS = [
  ...["LangSmith, an older one", "Mem0", "Firecrawl", "ElevenLabs", "1Password", "Resend"],
  ...[
    "Google, what renews it",
    "Google, Gemini's newer one, with other letters",
    "Notion, an older one",
  ],
  ...["Airtable", "Databricks", "Bedrock", "E2B", "Daytona"],
];
const BEHIND_A_WORD = Object.entries({
  ...MADE_UP,
  // No key that is made has less.
  ...{
    "GitHub, a person's": NAMED["github-token"],
    "GitHub, for some places": () => `github_pat_${some(letters, 22)}_${some(letters, 59)}`,
  },
  ...{
    Stripe: NAMED["stripe-key"],
    AWS: NAMED["aws-access-key-id"],
    "Hugging Face": NAMED["huggingface-token"],
  },
  ...{
    Slack: NAMED["slack-token"],
    Groq: NAMED["groq-key"],
    xAI: NAMED["xai-key"],
    "a web token": NAMED["json-web-token"],
  },
  ...{ DeepSeek: () => `sk-${some(hex, 32)}`, Moonshot: () => `sk-${some(letters, 48)}` },
}).filter(([name]) => !ONLY_WHERE_A_WORD_BEGINS.includes(name));

describe("a key straight behind a word", () => {
  const WORDS = [
    "here is the code",
    "I put it inside",
    "look at the shop",
    "my new key is",
    "the token",
    "MY_KEY",
    "a_",
    "add it to the task",
    "page 2",
  ];

  // A short one without a digit, or without a capital, reads as a name does: at most 3 in 100 are such.
  it.each(BEHIND_A_WORD)("%s is hidden, and the word before it stays", (name, make) => {
    const readers = [
      redactSecretValuesInText,
      redactSecretsInText,
      (text: string) => redactFindings(text, scanSecretsAndPii(text)),
    ];
    const left = readers.map(() => 0);
    for (let round = 0; round < 90; round += 1) {
      const key = make();
      // The number of a bot is one with the digit before it.
      const word = name === "Telegram" ? "the token" : WORDS[round % WORDS.length]!;
      const text = `${word}${key} please`;
      for (const [at, read] of readers.entries()) {
        const hidden = read(text);
        if (shown(key, hidden)) left[at]! += 1;
        else expect(hidden.startsWith(word), hidden).toBe(true);
        expect(hidden.endsWith(" please"), hidden).toBe(true);
      }
    }
    for (const count of left) expect(count).toBeLessThan(13);
  });

  it("is found in a stored text as well, where a line break or a sign is written with letters", () => {
    for (let round = 0; round < 50; round += 1) {
      const key = MADE_UP["Anthropic"]!();
      const stored = JSON.stringify({
        text: `look at the shop${key}\nthank you`,
        next: `the key is${key}`,
      });
      const hidden = redactSecretValuesInText(stored);
      if (!shown(key, hidden))
        expect(JSON.parse(hidden)).toEqual({
          text: expect.stringMatching(/^look at the shop\[[^\]]+\]\nthank you$/u),
          next: expect.stringMatching(/^the key is\[[^\]]+\]$/u),
        });
    }
  });

  const title = (): string =>
    ["Farm", "Q3", "Review", "Plan", "API", "Rollout", "2024", "v2", "EU", "Notes", "Results", "H1"]
      .sort(() => randomInt(3) - 1)
      .join("-");
  /** With a sign in it, and no beginning of a key by chance. */
  const id = (): string => `${some(letters, 19)}7-${some(letters, 11)}3_${some(letters, 20)}`;
  const ORDINARY: readonly (() => string)[] = [
    ...[
      "task",
      "Task",
      "subtask",
      "ask",
      "mask",
      "flask",
      "disk",
      "Disk",
      "risk",
      "desk",
      "helpdesk",
      "kiosk",
    ].flatMap((word) => [
      () => `${word}-${some(hex, 32)}`,
      () => `${word}-${some(hex, 40)}`,
      () => `${word}-${some(letters, 36)}`,
      () => `${word}-ant-${title()}`,
      () => `${word}-proj-${title()}-${randomUUID()}`,
      () => `${word}-admin-${id()}`,
    ]),
    ...["task_live_", "risk_live_", "disk_live_"].map(
      (name) => () => `${name}${some(letters, 24)}`,
    ),
    () => `psk-${some(hex, 32)}, msk-${some(hex, 32)} and minsk-${some(hex, 32)}.jpg`,
    () => `configd_${id()} info1_${id()} usb_secret_${id()}`,
    () => `FAQ.${id()} FAQ.About-our-Plans-in-2024-and-how-to-change-Them-Later-On`,
    () => `chf_ConvertAmountToOtherCurrencyWithRate2024 vhf_AntennaGainForEveryChannel2024XYZ`,
    () => `pnpm_${some(small + digit, 36)} usersk-container-1${some(letters, 6)}-MuiTask-Root`,
    () => `props_eyJ${some(letters, 140)}`,
    () => `SLOVAKIA2024EUROPEANCUP1 EURASIAPACIFICREGIONSALE2 AUSTRALASIA2024SUMMERTOURX`,
    () => `see https://example.test/blog/how-to-ask-ant-colony-${title()}-${some(hex, 32)}`,
    () => `s3://bucket/desk-proj-${title()}-${randomUUID()}/part-1.parquet`,
    () => `checkout-kiosk-${some(hex, 10)}-${some(small + digit, 5)}`,
    () => `${some(capital + "234567", 32)} ${randomBytes(48).toString("base64")}`,
  ];
  it("leaves a word that ends as a key begins, with an id or a title behind it", () => {
    for (const make of ORDINARY)
      for (let round = 0; round < 40; round += 1) {
        const text = make();
        expect(redactSecretValuesInText(text)).toBe(text);
        expect(redactSecretsInText(text)).toBe(text);
        const found = scanSecretsAndPii(text).filter(({ detector }) =>
          detector.startsWith("secret"),
        );
        expect(redactFindings(text, found)).toBe(text);
      }
  });

  it("leaves the address of a page that is a title and an id", () => {
    const TITLES = [
      ...[
        "HelpDesk",
        "helpDesk",
        "Helpdesk",
        "ServiceDesk",
        "Servicedesk",
        "FrontDesk",
        "Frontdesk",
        "NewsDesk",
        "Newsdesk",
        "Sportsdesk",
      ],
      ...[
        "TradingDesk",
        "StandingDesk",
        "Bookingdesk",
        "Webdesk",
        "hotDesk",
        "Hotdesk",
        "Zendesk",
        "ZenDesk",
        "Freshdesk",
        "FreshDesk",
      ],
      ...[
        "Autodesk",
        "AutoDesk",
        "CoinDesk",
        "Coindesk",
        "Opendesk",
        "My_Desk",
        "Desk",
        "Import-from-Zendesk",
        "JustAsk",
        "justAsk",
      ],
      ...[
        "CanIAsk",
        "Dansk",
        "Norsk",
        "Svensk",
        "Engelsk",
        "Fransk",
        "Tysk",
        "Polsk",
        "Slovensk",
        "Finsk",
        "Russk",
        "Kursk",
        "Minsk",
        "Gdansk",
      ],
      ...[
        "Omsk",
        "Tomsk",
        "Murmansk",
        "Smolensk",
        "Irkutsk",
        "Donetsk",
        "Novosibirsk",
        "Mollusk",
        "Fisk",
        "Kiosk",
        "Asterisk",
        "Flask",
        "Task",
      ],
    ];
    for (const title of TITLES)
      for (let round = 0; round < 20; round += 1) {
        const id = some(hex, 32);
        for (const text of [
          `https://docs.example.com/shop/${title}-${id}?pvs=4`,
          `Plan-for-${title}-${id}`,
          `${title}-${id}.md`,
        ]) {
          expect(redactSecretValuesInText(text)).toBe(text);
          expect(redactSecretsInText(text)).toBe(text);
        }
      }
  });

  it("is in few of the ids that are made at random", () => {
    const behind = new RegExp(KEY_BEHIND_A_WORD, "g");
    const ids = Array.from({ length: 50_000 }, () => randomBytes(45).toString("base64url"));
    // One in 50,000; an id can hold any beginning by chance.
    expect(ids.filter((one) => one.match(behind) !== null).length).toBeLessThan(10);
  });

  it("is no place in something encoded", () => {
    const behind = new RegExp(KEY_BEHIND_A_WORD, "g");
    for (const encoded of [
      randomBytes(3_000_000).toString("base64"),
      randomBytes(3_000_000).toString("base64url"),
      randomBytes(1_000_000).toString("hex"),
    ])
      expect(encoded.match(behind)).toBeNull();
  });
});

describe("ordinary text stays as it is", () => {
  const same = (text: string): void => {
    expect(redactSecretValuesInText(text)).toBe(text);
    expect(redactSecretsInText(text)).toBe(text);
  };

  it("ids, sums and pictures", () => {
    const ids = Array.from({ length: 2_000 }, () => [
      randomBytes(20).toString("hex"),
      randomBytes(4).toString("hex"),
      randomUUID(),
      `sha256:${randomBytes(32).toString("hex")}`,
      `integrity sha512-${randomBytes(64).toString("base64")}`,
      `${some(digit, 10)}:${some(digit, 4)}`,
    ]).flat();
    expect(redactSecretValuesInText(ids.join("\n"))).toBe(ids.join("\n"));
    const picture = `data:image/png;base64,${randomBytes(1_000_000).toString("base64")}`;
    expect(redactSecretValuesInText(picture) === picture).toBe(true);
  });

  it("names that begin alike", () => {
    for (const text of [
      "npm_config_registry=https://registry.npmjs.org npm_lifecycle_event=build npm_package_json=/work/package.json",
      "npm_config_user_agent and npm_package_devDependencies_typescript are set by npm",
      "pypi-attestations 0.0.27, pypi-AgE is how such a token begins",
      "GitLab's tokens begin with glpat-, a deployment's with gldt-; write glpat-<your token>",
      `export the token as glpat-${"your-personal"}-access-token-here`,
      "A sign-in of Google begins with ya29. and lives for an hour. See ya29.example",
      "The library r8_optimizer_rules_for_android_release_builds shrinks the app",
      "fc-list, fc-cache and fc-match belong to fontconfig",
      "sk_buff and sk_wmem_alloc in the kernel, sk_live_ and sk_test_ at Stripe",
      "re_compile_pattern_with_flags, re_match_object, re_sub",
      "patch.0123 and pat.com, path/to/pattern.test.ts",
      "lin_reg_coefficients = lin_api_client.fit(x)",
      "the class dapiConnectionPool, hvs.getAuthenticationTokenOfTheUserThatIsSignedIn()",
      "dp.st.example is a host; SG.UU is a singular noun",
      "Bot 123456789:AA is no token, and 10:AAA neither",
      "csk-learn, pplx-api, nvapi-client, xapp-1, figd_, PMAK-, HRKU-",
      "sb_secret_your-secret-key-goes-in-here-please",
      "see https://example.test/1//0/index.html",
      "sk-or-something, sk-lf-... of Langfuse, sk-proj-... of OpenAI",
      "secret_access_key_of_the_account, secret_value_from_the_store",
      "m0-model, llx-client, jina_embeddings_v3_base_en, ls__init, fm2_radio",
      "AQ. is short for air quality, the AQ.index table has it",
      "AQ.getAuthenticationTokenOfTheUserThatIsSignedInToTheConsole(1)",
      "ghs_12345_ and a JSON Web Token make the token of an app",
      "bedrock-api-key-rotation-for-every-team, vck_tools, cfk_ and vcp_",
      "C:\\new\\glpat-notes, 100%25glpat-tokens, \\nsk-learn and \\tnpm_config_user_agent",
    ])
      same(text);
  });
});

it("everybody who reads the table has it as it is here", () => {
  const sync = fileURLToPath(new URL("../../../scripts/sync-key-starts.mjs", import.meta.url));
  const checked = spawnSync(process.execPath, [sync, "--check"], { encoding: "utf8" });
  expect(checked.stderr).not.toContain("sync-key-starts.mjs\n");
  expect(checked.status).toBe(0);
});

it("a class that core names is also what the table calls it", () => {
  for (const make of Object.values(MADE_UP)) {
    const key = make();
    const row = KEY_STARTS.find(({ pattern }) => new RegExp(`^(?:${pattern})$`).test(key));
    if (row?.shape !== undefined) expect(secretValueShape(`it is ${key}`)).toBe(row.shape);
  }
});

/** Lists of how keys begin that are not the table: what they ask is another question. A new list is a form that somebody forgets. */
const OTHER_LISTS = [
  // They ask how a name, a word or the first piece of something begins, and read a whole key by the table or by its mixture.
  "packages/browser-tools-provider/src/page-logs.ts",
  "packages/cli/src/chat/credential-value.ts",
  "packages/cli/src/chat/hidden-keys.ts",
  "packages/cli/src/chat/key-in-address.ts",
  "packages/cli/src/chat/sensitive-text-redaction.ts",
  "packages/cli/src/chat/tui/open-field.ts",
  "packages/cli/src/chat/typed-keys.ts",
  "packages/cli/src/connect/vendor-argument.ts",
  "packages/cli/src/import/settings-secrets.ts",
  "packages/core/src/shown-name.ts",
  "packages/memory/src/ingest/write-screen.ts",
  "packages/studio-protocol/src/conformance/openapi-prompts.ts",
  "packages/studio-protocol/src/shown-name.ts",
  "packages/studio-ui/src/fork/fork-name.ts",
  "packages/studio/src/project/parse-error.ts",
  // They have the table beside an older list of their own, which finds shorter keys too.
  "packages/cli/src/deploy-preflight.ts",
  "packages/cli/src/export-command.ts",
  "packages/cli/src/project-archive.ts",
  "packages/core/src/trajectdb.ts",
  "packages/memory/src/traject-memory-bridge.ts",
  "sdks/python/omega_bridge/_secret_text.py",
  // They run before anything else is loaded, and have the forms of the model providers once more.
  "packages/cli/src/cli-fast-dispatch.ts",
  "packages/cli/src/startup-fast-path.ts",
  "packages/cli/src/typed-command.ts",
  // Nobody calls it with a text.
  "packages/cli/src/telemetry/crash-scrub.ts",
];

it("no other file has a list of how keys begin", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const PIECES = [
    /\bsk-/u,
    /gh[a-z[]/u,
    /\bhf_/u,
    /AKIA/u,
    /AIza/u,
    /gsk_/u,
    /xai-/u,
    /glpat-/u,
    /xox/u,
    /nvapi-/u,
  ];
  // Beside the source folders other tests make and remove folders while this one reads.
  const sources = ["packages", "integrations"]
    .flatMap((folder) =>
      readdirSync(path.join(root, folder)).map((name) => path.join(folder, name, "src")),
    )
    .concat("sdks/python/omega_bridge", "sdks/python/omega_client/src")
    .filter((folder) => existsSync(path.join(root, folder)));
  const lists = sources
    .flatMap((folder) =>
      readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" }).map((file) =>
        path.join(folder, file).replaceAll("\\", "/"),
      ),
    )
    .filter(
      (file) =>
        /\/src\/.*\.(?:tsx?|py)$|omega_bridge\/[^/]*\.py$/u.test(file) &&
        !/\.test\.|node_modules|\/dist\/|secret-key-starts\.ts$|_key_starts\.py$/u.test(file),
    )
    .filter((file) =>
      readFileSync(path.join(root, file), "utf8")
        .split("\n")
        .some((line) => PIECES.filter((piece) => piece.test(line)).length >= 4),
    );
  expect(lists.sort()).toEqual([...OTHER_LISTS].sort());
});

it("the Python bridge has the same rows", () => {
  const sdk = fileURLToPath(new URL("../../../sdks/python", import.meta.url));
  const code = `import json, sys
sys.path.insert(0, sys.argv[1])
from omega_bridge._secret_text import _BEHIND_A_WORD, _KEY_STARTS, _WRITTEN_SIGN
print(json.dumps([_KEY_STARTS, _WRITTEN_SIGN.pattern, _BEHIND_A_WORD.pattern]))`;
  const read = spawnSync("python3", ["-I", "-B", "-c", code, sdk], { encoding: "utf8" });
  expect(read.status, read.stderr).toBe(0);
  const [rows, sign, behindAWord] = JSON.parse(read.stdout) as [unknown, string, string];
  expect(behindAWord).toBe(KEY_BEHIND_A_WORD);
  expect(rows).toEqual(KEY_STARTS.map(({ start, pattern }) => [start, pattern]));
  expect(sign.replaceAll("\\-", "-")).toBe(WRITTEN_SIGN.source.replaceAll("\\/", "/"));
});

it("a long text takes no longer than its length, whatever is in it", () => {
  const long = (piece: string): string => piece.repeat(Math.ceil(300_000 / piece.length));
  const texts = [
    ...KEY_STARTS.map(({ start }) => long(start)),
    long(KEY_STARTS.map(({ start }) => start).join("")),
    long(KEY_STARTS.map(({ start }) => `${start}aaaaaaaaaaaa `).join("")),
    long("tskey-a-aaaaaaaaaaaa"),
    long("xapp-1-AAAAAAAAAAAA-"),
  ];
  const began = performance.now();
  for (const text of texts) redactSecretValuesInText(text);
  expect(performance.now() - began).toBeLessThan(5_000);
});

it("neither does one with the beginning of a key straight behind each word", () => {
  const long = (piece: string): string => piece.repeat(Math.ceil(100_000 / piece.length));
  const texts = KEY_STARTS.flatMap(({ start }) => [long(`a${start}`), long(`a${start}aA0AA1a `)]);
  const began = performance.now();
  for (const text of texts) redactSecretValuesInText(text);
  expect(performance.now() - began).toBeLessThan(8_000);
});
