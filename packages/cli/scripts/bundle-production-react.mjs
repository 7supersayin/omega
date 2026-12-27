// React, its reconciler, its scheduler and its JSX runtime each ship two builds, and pick one when they load. The chat
// always loads the production build (src/chat/tui/react-production-load.ts), so the bundle holds that one alone: the
// development build is 0.8 MB that every chat start read and compiled before its first screen, for nothing.

import path from "node:path";

const DEVELOPMENT_BUILD = /^\.\/cjs\/((?:react|scheduler)[a-z.-]*)\.development\.js$/;

export function productionReactPlugin() {
  let replaced = 0;
  return {
    name: "bundle-production-react",
    setup(build) {
      build.onResolve({ filter: DEVELOPMENT_BUILD }, ({ path: file, resolveDir }) => {
        replaced += 1;
        return {
          path: path.resolve(resolveDir, file.replace(".development.js", ".production.js")),
        };
      });
      build.onEnd(({ errors }) => {
        if (errors.length === 0 && replaced === 0)
          throw new Error(
            "no development build of React was replaced; keep bundle-production-react in step with its packages",
          );
      });
    },
  };
}
