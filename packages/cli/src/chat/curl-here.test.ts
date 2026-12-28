import { expect, it } from "vitest";
import { readPlainCommandLine } from "./plain-command-line.js";
import { curlHere } from "./curl-here.js";

const yesTo = (line: string): string | undefined => {
  const [command, ...more] = readPlainCommandLine(line) ?? [];
  return command === undefined || more.length > 0 ? undefined : curlHere(command.words);
};
const reads = (line: string): boolean => yesTo(line) !== undefined;

it.each([
  "curl localhost",
  "curl -s localhost:3000",
  "curl -sS http://127.0.0.1:8080/health",
  "curl -i 'http://[::1]:5173/'",
  "curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/cart",
  "curl -so /dev/null -w '%{http_code}\\n' localhost:3000",
  "curl -sf -m 5 --retry 5 --retry-connrefused localhost:3000/ready",
  "curl -sm5 localhost:3000",
  "curl --max-time=2 -I http://localhost:4321/a/b.html?x=1",
  "curl -s -H 'Accept: application/json' -X GET localhost:3000/api/items localhost:3000/api/carts",
  // Unquoted, the shell may put file names there: each of them still begins with this host.
  "curl -s localhost:3000/?a=1",
  "curl -s http://127.0.0.1:3000/api/items?limit=5 localhost:3000/*",
  "curl -s 'localhost?a=1'",
])("only reads from this computer: %s", (line) => {
  expect(reads(line)).toBe(true);
});

it.each([
  ["curl localhost", "curl to localhost:80"],
  ["curl https://localhost/a", "curl to localhost:443"],
  ["curl http://127.0.0.1:3000 'http://[::1]:3000/b' LOCALHOST:3000", "curl to localhost:3000"],
  ["curl 127.0.0.2:3000", "curl to 127.0.0.2:3000"],
  ["curl localhost:3000 localhost:3001", undefined],
])("the yes is for one port: %s", (line, name) => {
  expect(yesTo(line)).toBe(name);
});

// A file of the folder can have the name of another host, and the shell puts it in the place of these signs.
it.each([
  "curl -sv 127.0.0.1?shop.example",
  "curl -s localhost?shop.example",
  "curl -s localhost?shop.example/data",
  "curl -s localhost?s*",
  "curl -s 'localhost'?shop.example",
  "curl -s [::1]?shop.example",
  "curl -s [::1]:3000/",
  "curl -s localhost:3000?a=1",
  "curl -s http://localhost:300[0-9]/",
  "curl -H accept:*/* localhost:3000",
  "curl -Haccept:*/* localhost:3000",
  "curl --header=accept:*/* localhost:3000",
  "curl -s localhost:3000 *",
  "curl -s* localhost:3000",
])("is asked about, because the shell can make another address of it: %s", (line) => {
  expect(reads(line)).toBe(false);
});

it.each([
  "curl",
  "curl -s",
  "curl example.com",
  "curl localhost.example.com",
  "curl http://localhost:3000@example.com/",
  "curl 'http://localhost\\@example.com/'",
  "curl 'http://localhost#@example.com/'",
  "curl http://127.0.0.1.example.com/",
  "curl http://0.0.0.0:3000",
  "curl http://192.168.1.4/",
  "curl file:///etc/passwd",
  "curl localhost:3000 example.com",
  "curl http://{localhost,example.com}/",
  "curl -L localhost:3000",
  "curl -sL localhost:3000",
  "curl --location localhost:3000",
  "curl -x example.com:1 localhost:3000",
  "curl --proxy example.com:1 localhost:3000",
  "curl --resolve localhost:80:1.2.3.4 localhost",
  "curl --connect-to ::example.com:80 localhost",
  "curl --unix-socket /var/run/docker.sock localhost/containers/json",
  "curl -K a.txt localhost",
  "curl -d a=1 localhost:3000",
  "curl --data-binary @.env localhost:3000",
  "curl -F f=@a.txt localhost:3000",
  "curl -T a.txt localhost:3000",
  "curl -X POST localhost:3000",
  "curl -XDELETE localhost:3000/a",
  "curl -H @a.txt localhost:3000",
  "curl -H 'Authorization: Bearer a' localhost:3000",
  "curl -b a=1 localhost:3000",
  "curl -u a:b localhost:3000",
  "curl -o page.html localhost:3000",
  "curl -O localhost:3000/a.js",
  "curl -so page.html localhost:3000",
  "curl --output=page.html localhost:3000",
  "curl -w '%output{a.txt}x' localhost:3000",
  "curl -w @a.txt localhost:3000",
  "curl --stderr a.txt localhost:3000",
  "curl -s localhost:3000 -m",
  "curl --next localhost:3000",
  "./curl localhost:3000",
  "wget localhost:3000",
])("does more, or goes elsewhere: %s", (line) => {
  expect(reads(line)).toBe(false);
});
