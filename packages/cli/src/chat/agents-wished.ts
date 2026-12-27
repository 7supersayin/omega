/**
 * How many agents a person asks for: "use 200 agents", "200s of agents", "a swarm of forty", "thousands of agents".
 *
 * It decides nothing. It is held beside the number that really worked, so that nobody has to guess why fewer came. A
 * sentence that only speaks of agents ("the table lists 200 agents") asks for none.
 */

/** `words` is how they said it: "200", "hundreds of". `count` is the least that they can have meant. */
export interface AgentsWished {
  readonly count: number;
  readonly words: string;
}

const UNITS =
  "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const LARGE: ReadonlyMap<string, number> = new Map([
  ["dozen", 12],
  ["hundred", 100],
  ["thousand", 1_000],
]);

const WORDS = [...UNITS, ...TENS].join("|");
const NUMBER = String.raw`(?:\d[\d,.]*\s?k?s?|(?:(?:a|${WORDS}|\d+)\s+)?(?:dozen|hundred|thousand)|(?:dozens|hundreds|thousands)|(?:${WORDS}))`;
/** Between the number and the agents. Any other word there makes them somebody else: "three travel agents". */
const KIND = String.raw`(?:(?:of|your|independent|parallel|separate|different|more|ai|background|sub|coding|worker)[\s-]+){0,4}`;

/** What a person does with agents that they ask for, before the number. */
const ASKS =
  /\b(?:use|using|launch|spawn|start|run|send|get|take|give|want|need|let|have|with|spin\s+up|fan\s+out|spread|split|span|bring\s+in|put|make|form|create|build)\b/iu;
const COUNTED = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,$])(${NUMBER})\s+${KIND}(\p{L}[\p{L}-]*)`,
  "giu",
);
const TEAM_OF = new RegExp(
  String.raw`\b(?:teams?|swarms?|soci\w*t\w*|groups?|crews?|fleets?)\s+of\s+(${NUMBER})(?![\p{L}\p{N}])`,
  "iu",
);
const NUMBER_FIRST = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,$])(${NUMBER})[\s-]+(?:(?:sub|ai)[\s-]*)?(?:agents?|members?|workers?)[\s-]+(?:teams?|swarms?|soci\w*t\w*|groups?|crews?|fleets?)`,
  "iu",
);
/** Behind the agents the sentence ends or says what they are to do; "agents table" and "agents in the CRM" are things. */
const GOES_ON =
  /^\s*(?:$|[.,;:!?)]|(?:to|for|on|at|and|that|which|who|please|with|so|here|now|working|each|all|as|if|one|because|or|instead|but|total|max|work|do|look|check|compare|review|read|write|build|make|find|fix|test|try|help|in\s+(?:parallel|total|all|one\s+go))\b)/iu;

/** `200`, `1,000`, `2k`, `200s`, `two hundred`, `hundreds`; undefined for "3.5". */
function countIn(words: string): number | undefined {
  const plain = words.toLowerCase().trim();
  const digits = /^(\d[\d,.]*?)[.,]?\s?(k?)s?$/u.exec(plain);
  if (digits !== null) {
    const [, figures = "", kilo] = digits;
    if (kilo === "k") return Math.round(Number(figures.replace(/,/gu, "")) * 1_000) || undefined;
    if (!/^\d+(?:[.,]\d{3})*$/u.test(figures)) return undefined;
    return Number(figures.replace(/[.,]/gu, "")) || undefined;
  }
  const [first = "", second] = plain.split(/\s+/u);
  const small = (word: string): number =>
    word === "a"
      ? 1
      : /^\d+$/u.test(word)
        ? Number(word)
        : UNITS.includes(word)
          ? UNITS.indexOf(word) + 1
          : TENS.includes(word)
            ? (TENS.indexOf(word) + 2) * 10
            : 0;
  if (second !== undefined) return small(first) * (LARGE.get(second) ?? 0) || undefined;
  // "Hundreds of agents" are two hundred at least.
  return (
    LARGE.get(first) ??
    ((LARGE.get(first.replace(/s$/u, "")) ?? 0) * 2 || small(first) || undefined)
  );
}

/** One letter too many, too few, wrong or changed with the next one: "aghents", "agnets". */
function isNearly(word: string, target: string): boolean {
  if (word === target) return true;
  if (word[0] !== target[0] || Math.abs(word.length - target.length) > 1) return false;
  let at = 0;
  while (at < word.length && word[at] === target[at]) at += 1;
  const rests = [
    [word.slice(at + 1), target.slice(at)],
    [word.slice(at), target.slice(at + 1)],
    [word.slice(at + 1), target.slice(at + 1)],
  ];
  if (word[at] === target[at + 1] && word[at + 1] === target[at])
    rests.push([word.slice(at + 2), target.slice(at + 2)]);
  return rests.some(([one, other]) => one === other);
}

const isAgent = (word: string): boolean => {
  const plain = word.toLowerCase().replace(/^(?:sub|multi)-?/u, "");
  return ["agent", "agents", "helper", "helpers"].some((name) => isNearly(plain, name));
};

/** How the person said it, for a sentence that says it back: `200`, `hundreds of`. */
const wordsOf = (said: string): string => {
  const plain = said
    .trim()
    .toLowerCase()
    .replace(/(\d)s$/u, "$1");
  return /^(?:dozen|hundred|thousand)s$/u.test(plain) ? `${plain} of` : plain;
};

/** Only a message that names a number of anything can ask for one of agents. */
export const mayNameNumber = (message: string): boolean => SOME_NUMBER.test(message);
const SOME_NUMBER = new RegExp(String.raw`\d|\b(?:dozen|hundred|thousand|${WORDS})`, "iu");

/** The number of agents that one sentence asks for. */
export function agentsWishedIn(sentence: string): AgentsWished | undefined {
  const verb = ASKS.exec(sentence);
  if (verb === null) return undefined;
  const asked = sentence.slice(verb.index);
  const wished = (said: string): AgentsWished | undefined => {
    const count = countIn(said);
    return count === undefined ? undefined : { count, words: wordsOf(said) };
  };
  for (const found of asked.matchAll(COUNTED)) {
    const [whole, said = "", word = ""] = found;
    if (isAgent(word) && GOES_ON.test(asked.slice(found.index + whole.length))) return wished(said);
  }
  const team = TEAM_OF.exec(asked) ?? NUMBER_FIRST.exec(asked);
  return team === null ? undefined : wished(team[1] ?? "");
}

/** Every number of agents that a text names, whatever it says about them. */
export function agentsNamedIn(text: string): readonly number[] {
  const named = [...text.matchAll(COUNTED)].flatMap(([, said = "", word = ""]) =>
    isAgent(word) ? [countIn(said)] : [],
  );
  for (const pattern of [TEAM_OF, NUMBER_FIRST, NUMBER_AGENT]) {
    const all = new RegExp(pattern.source, "giu");
    named.push(...[...text.matchAll(all)].map(([, said = ""]) => countIn(said)));
  }
  return named.filter((count): count is number => count !== undefined);
}

/** "a 200-agent budget" */
const NUMBER_AGENT = new RegExp(String.raw`(?<![\p{L}\p{N}.,$])(${NUMBER})-agents?\b`, "iu");
