// Ink's layout engine (yoga-layout) carries its WebAssembly as text in its own file and reads it with `fetch("data:...")`.
// The first `fetch` of a process loads all of Node's network code, 30 ms and more, and the first screen of the chat waits for
// it. The engine has a second way, for places without `fetch`, that decodes the text itself. In the bundle it takes that one.
import { readFile } from "node:fs/promises";

const ASKS = 'return w||"function"!=typeof fetch?Promise.resolve()';
const DECODES = 'return w||ua(H)||"function"!=typeof fetch?Promise.resolve()';
/** Letter by letter through a string of 90,000. Node's own decoder takes a tenth of a millisecond for it, and this 5 ms. */
const BY_LETTER =
  "var b=xa(a.slice(37)),c=new Uint8Array(b.length);for(a=0;a<b.length;++a)c[a]=b.charCodeAt(a);var d=c";
const AT_ONCE = 'var d=Buffer.from(a.slice(37),"base64")';
/** `ua(H)`: the bytes stand in this file. */
const IS_TEXT = 'function ua(a){return a.startsWith("data:application/octet-stream;base64,")}';

export function layoutBytesFromText(source) {
  if (source.split(ASKS).length !== 2 || source.split(BY_LETTER).length !== 2 || !source.includes(IS_TEXT))
    throw new Error(
      "yoga-layout loads its WebAssembly in another way now; review bundle-layout-bytes.mjs",
    );
  return source.replace(ASKS, DECODES).replace(BY_LETTER, AT_ONCE);
}

export function layoutBytesPlugin() {
  let isApplied = false;
  return {
    plugin: {
      name: "layout-bytes-from-text",
      setup(build) {
        build.onLoad(
          { filter: /[\\/]yoga-layout[\\/]dist[\\/]binaries[\\/]yoga-wasm-base64-esm\.js$/ },
          async (args) => {
            isApplied = true;
            return {
              contents: layoutBytesFromText(await readFile(args.path, "utf8")),
              loader: "js",
            };
          },
        );
      },
    },
    assertApplied() {
      if (!isApplied)
        throw new Error("the bundle has no yoga-layout any more; review bundle-layout-bytes.mjs");
    },
  };
}
