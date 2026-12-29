/**
 * The search behind `@` (project-files.ts), loaded when somebody types the first `@`: until then a chat needs none of it.
 */
import type { ChatProjectFiles, chatProjectFiles } from "./project-files.js";

export function projectFilesLater(...given: Parameters<typeof chatProjectFiles>): ChatProjectFiles {
  let files: Promise<ChatProjectFiles> | undefined;
  const there = (): Promise<ChatProjectFiles> => {
    files ??= import("./project-files.js").then((search) => search.chatProjectFiles(...given));
    return files;
  };
  return {
    findPaths: async (...asked) => (await there()).findPaths(...asked),
    listPathEntries: async (...asked) => (await there()).listPathEntries(...asked),
  };
}
