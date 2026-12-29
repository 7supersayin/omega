/**
 * How many agents a person asks for: "use 200 agents", "200s of agents", "a swarm of forty", "thousands of agents".
 *
 * It starts nothing. It is held beside the number that really worked, so that nobody has to guess why fewer came, and the
 * question before many agents opens on its yes only for a number that was asked for. People who build with Omega write about
 * agents all day, so a number counts only right behind the words that ask for agents: "make a page that lists 200 agents", "we
 * have 300 agents in support", "let the simulation take 500 agents" and "up to 5 agents" ask for none. In doubt nothing is said.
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

const COUNTED = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,$])(${NUMBER})\s+${KIND}(\p{L}[\p{L}-]*)`,
  "giu",
);
const TEAM = String.raw`(?:teams?|swarms?|soci\w*t\w*|groups?|crews?|fleets?)`;
const TEAM_OF = new RegExp(String.raw`\b${TEAM}\s+of\s+(${NUMBER})(?![\p{L}\p{N}])`, "iu");
const NUMBER_FIRST = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,$])(${NUMBER})[\s-]+(?:(?:sub|ai)[\s-]*)?(?:agents?|members?|workers?)[\s-]+${TEAM}`,
  "iu",
);

/** Whoever asks says it to Omega: the verb begins its part of the sentence. "My app can start 200 agents" does not ask. */
const TO_OMEGA = String.raw`(?:^|[,;:(–-]\s*|\b(?:and|then|please|now|also|so|just|but|or|again|instead|you|you\s+to|let['’]?s|want\s+to|like\s+to|should|ok|okay|hey|hi|omega)[\s,]+)`;
const START = String.raw`(?:use|launch|spawn|start|run|send|get|bring\s+in|spin\s+up|fan\s+out|put|deploy|give\s+(?:me|it|this|that))`;
const I_WANT = String.raw`\b(?:i|we)(?:['’]d|\s+would)?\s+(?:really\s+|also\s+)?(?:want|need|like)`;
/** Of "5 to 10" the first counts: that is the least they asked for. "Up to" and "at most" are limits, no wish. */
const SOME = String.raw`(?:(?:at\s+least|about|around|roughly|all|another|a\s+total\s+of|like)\s+)?`;
const RANGE = String.raw`(?:\s*(?:or|to|-|–)\s*\d[\d,.]*)?`;
const AGENTS = String.raw`(${NUMBER})${RANGE}\s+${KIND}(\p{L}[\p{L}-]*)`;
const A_TEAM = String.raw`(?:an?\s+|the\s+|one\s+)?(?:\p{L}+\s+){0,2}?`;
const NEED_TO = String.raw`\b(?:i|we)\s+need\s+to\s+${START}\s+${SOME}${AGENTS}`;
const FAN_OUT_TO = String.raw`\bto\s+fan\s+out\s+${SOME}${AGENTS}`;
const ASKED: readonly RegExp[] = [
  NEED_TO,
  FAN_OUT_TO,
  String.raw`${TO_OMEGA}${START}\s+${SOME}${AGENTS}`,
  String.raw`${I_WANT}\s+(?:to\s+(?:use|have)\s+)?${SOME}${AGENTS}`,
  // "span this out to thousands of agents", "split it between 20 agents"
  String.raw`\b(?:span|fan|split|spread|divide|share|distribute|scale)\b[^.;\n]{0,60}?\b(?:to|into|between|among|across|over|with)\s+${SOME}${AGENTS}`,
  String.raw`\busing\s+${SOME}${AGENTS}`,
].map((pattern) => new RegExp(pattern, "giu"));
/** "Create 20 agents in the CRM" makes things. These ask only where the agents are put to work. */
const MADE = new RegExp(
  String.raw`${TO_OMEGA}(?:make|create|let|have)\s+${SOME}${AGENTS}(?=\s+(?:to\s+)?(?:do|work|look|check|compare|review|read|write|build|make|find|fix|test|try|help|go|create|research)\b)`,
  "giu",
);
/** "Build it with 200 agents". With "a game with 200 agents" they can be a part of the game. */
const WITH = new RegExp(
  String.raw`${TO_OMEGA}(?:do|build|make|create|write|finish|solve|check|review|test|fix|try|work\s+on|handle)\s+(?:(?!\b(?:an?|some|another|with)\b)[^.;\n]){1,60}?\bwith\s+${SOME}${AGENTS}`,
  "giu",
);
/** "200 agents on this please" */
const FIRST_WORD = new RegExp(
  String.raw`^\s*(?:please\s+)?${AGENTS}(?=,?\s+(?:please|one\s+(?:for|per)|(?:for|on)\s+(?:it|this|that|these|those|them|everything)\b))`,
  "giu",
);
/** "a swarm of forty", "3 swarms of 50 agents", "a 50-agent swarm" */
const TEAMS_ASKED: readonly RegExp[] = [
  String.raw`(?:${TO_OMEGA}(?:${START}|make|form|create|build|set\s+up|put\s+together|work\s+(?:as|with))|${I_WANT}|\busing)\s+(?:(${NUMBER})\s+(?=${TEAM})|${A_TEAM})${TEAM}\s+(?:of|with)\s+(${NUMBER})(?![\p{L}\p{N}])`,
  String.raw`(?:${TO_OMEGA}${START}|${I_WANT}|\busing)\s+(?:(${NUMBER})\s+(?=\d))?${A_TEAM}(${NUMBER})[\s-]+(?:(?:sub|ai)[\s-]*)?(?:agents?|members?|workers?)[\s-]+${TEAM}`,
].map((pattern) => new RegExp(pattern, "iu"));

/** They ask about agents, or tell what they said before. */
const ONLY_SPEAKS =
  /^\s*(?:(?:and|but|so|ok|okay|hey|hi)[\s,]+)*(?:did|do|does|have|has|had|why|how|what|when|where|which|who|is|are|was|were)\b|\b(?:asked|told|said|wanted)\b/iu;
const AT_ONCE = /\b(?:at\s+(?:once|the\s+same\s+time)|in\s+parallel|together|now)\b/giu;
/** Behind the agents the sentence ends or says what they are to do; "agents table" and "agents in the CRM" are things. */
const GOES_ON =
  /^\s*(?:$|[.,;:!?)]|(?:to|for|on|at|and|that|which|who|please|with|so|here|now|working|each|all|as|if|one|because|or|instead|but|total|max|work|do|look|check|compare|review|read|write|build|make|find|fix|test|try|help|beside|alongside|next\s+to|in\s+(?:parallel|total|all|one\s+go|the\s+background))\b)/iu;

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

/** The number of agents that one sentence asks for. `asked` is the part of it before a word that rules something out. */
export function agentsWishedIn(asked: string, sentence = asked): AgentsWished | undefined {
  if (ONLY_SPEAKS.test(asked)) return undefined;
  const wished = (said: string, behind: string, times = 1): AgentsWished | undefined => {
    // "Can you use 200 agents to compare these?" asks for them; "Can you use 200 agents?" wants to know.
    const goesOn = behind.replace(AT_ONCE, " ").match(/\p{L}{2,}/gu) ?? [];
    if (/[?？]/u.test(sentence) && goesOn.length < 2) return undefined;
    const count = countIn(said);
    if (count === undefined) return undefined;
    return times === 1
      ? { count, words: wordsOf(said) }
      : { count: count * times, words: plainCount(count * times) };
  };
  for (const pattern of [...ASKED, MADE, WITH, FIRST_WORD])
    for (const found of asked.matchAll(pattern)) {
      const [whole, said = "", word = ""] = found;
      const behind = asked.slice(found.index + whole.length);
      if (isAgent(word) && GOES_ON.test(behind)) return wished(said, behind);
    }
  for (const pattern of TEAMS_ASKED) {
    const found = pattern.exec(asked);
    if (found === null) continue;
    const [whole, teams, said = ""] = found;
    const times = teams === undefined ? 1 : countIn(teams);
    if (times !== undefined) return wished(said, asked.slice(found.index + whole.length), times);
  }
  return undefined;
}

const plainCount = (count: number): string => count.toLocaleString("en-US");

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
