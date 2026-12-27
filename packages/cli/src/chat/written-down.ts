import { truncateText } from "./utils.js";

type IssueTemplate = "bug_report.yml" | "feature_request.yml";

/** What stands under a report that `/bug` or `/feedback` wrote down: where it is, and how it gets to us. */
export function writtenDown(template: IssueTemplate, words: string): readonly string[] {
  return [
    "Written down. Nothing was sent.",
    "To send it to us, open this page, look it over and send it:",
    newIssueLink(template, words),
  ];
}

/**
 * The page for a new report with its title filled in, from the person's own words. Only the title: a link that wraps over many rows
 * cannot be clicked everywhere, and the page asks for everything else.
 */
function newIssueLink(template: IssueTemplate, words: string): string {
  const oneLine = words
    .replace(/\s+/gu, " ")
    .replace(/\p{Surrogate}/gu, "")
    .trim();
  const title = encodeURIComponent(truncateText(oneLine, 90));
  return `https://github.com/future-agi/omega/issues/new?template=${template}&title=${title}`;
}
