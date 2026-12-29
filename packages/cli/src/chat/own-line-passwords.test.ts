/** `!cat config/secrets.yml`: what it prints stays with the person. What they look at every day goes along as before. */
import fs, {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  longOutputShowsPasswords,
  ownLineShowsPasswords,
  whatStaysHere,
} from "./own-line-passwords.js";

let folder: string;
beforeAll(() => {
  folder = mkdtempSync(path.join(tmpdir(), "omega-own-passwords-"));
  mkdirSync(path.join(folder, "config"));
  for (const name of ["src/secrets", "k8s/secrets", "internal/credentials"])
    mkdirSync(path.join(folder, name), { recursive: true });
  for (const name of [
    "config/secrets.yml",
    "config/app.yml",
    "k8s/secrets/shop.yaml",
    "credentials",
    "id_rsa",
    "src/a.ts",
  ])
    writeFileSync(path.join(folder, name), "x\n");
  symlinkSync(path.join(folder, "id_rsa"), path.join(folder, "work-key"));
  symlinkSync(path.join(folder, "k8s", "secrets"), path.join(folder, "config", "live"));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const stays = (line: string, printed = ""): boolean =>
  ownLineShowsPasswords(line, folder, ".", printed);

describe("stays with the person", () => {
  it.each([
    // the files
    "cat credentials.json",
    "cat id_rsa",
    "cat ./deploy/id_ed25519_sk",
    "cat id_rsa.old",
    "cat config/secrets.yml",
    "cat config/secrets.production.yml",
    "cat .env",
    "cat ~/.ssh/config",
    "cat aws-credentials.csv",
    "cat my.app.secrets.json",
    "cat client_secret_1234.apps.googleusercontent.com.json",
    "cat serviceAccountKey.json",
    "cat shop-firebase-adminsdk-x1.json",
    "cat config/master.key",
    "cat privkey.pem",
    "cat terraform.tfvars",
    "cat terraform.tfstate",
    "cat wp-config.php",
    "cat .my.cnf",
    "cat passwords.txt",
    "cat db_password.txt",
    "cat /run/secrets/db",
    "cat k8s/secrets/shop.yaml",
    "sudo cat /etc/shadow",
    "cat credentials",
    "source_file=1 cat secrets.sh",
    // the ways to look into them
    "head -5 config/secrets.yml | tail -1",
    "jq .token credentials.json",
    "grep -i password config/secrets.yml",
    "grep -e pass config/secrets.yml",
    "sed -n 1,5p config/secrets.yml",
    "base64 < id_rsa",
    'echo "$(cat id_rsa)"',
    "echo `cat id_rsa`",
    "echo $(<id_rsa)",
    "diff <(cat id_rsa) x",
    'bash -c "cat id_rsa"',
    "node -p \"require('./credentials.json').token\"",
    "cd config && cat secrets.yml",
    'cat "config/secrets.yml"',
    "cat config/secr\\ets.yml",
    "cp id_rsa /dev/stdout",
    "find . -name id_rsa -exec cat {} +",
    "echo id_rsa | xargs cat",
    "cat config/*.yml",
    "cat *",
    "grep -h PASS config/*",
    "grep PASS id_*",
    "cat work-key",
    "cat config/{app,secrets}.yml",
    "cat k8s/*/*.yaml",
    "cat config/live/shop.yaml",
    "cat config/live/*",
    "find . -name '*.yml' -exec cat {} +",
    "find config -type f -print0 | xargs -0 cat",
    "find . -name '*.yml' | xargs -n1 head -3",
    "find k8s | while read -r f; do cat $f; done",
    "find . -iname '*.YML' -exec cat {} +",
    "for f in $(find . -name '*.yaml'); do cat $f; done",
    "cat $(find config -type f)",
    "cat `git ls-files '*.yml'`",
    "fd -e yml -x cat",
    "ls config | xargs -I{} cat config/{}",
    "ls config | xargs -I{} sh -c 'cat config/{}'",
    "cat **/*.yaml",
    "cat id_[r]sa",
    "cd k8s/secrets && cat shop.yaml",
    "(cd k8s/secrets && cat shop.yaml)",
    'bash -c "cd k8s/secrets && grep -n pass *"',
    "cd config && grep -n pass live/*",
    "cd config/live && grep -n pass *",
    "F=config/secrets.yml; cat $F",
    "type config\\secrets.yml",
    "zcat config/secrets.yml.gz",
    "git show HEAD:config/secrets.yml",
    "git --no-pager diff config/secrets.yml",
    "git log -p -- config/secrets.yml",
    "less credentials.json",
    "vim config/secrets.yml", // without a terminal it prints the file
    // what is written into them stands in the line
    "echo 'db: Sommer-Regen-77' >> config/secrets.yml",
    "printf 'x' > \"config/secrets.yml\"",
    "cat > config/secrets.yml",
    "type credentials.json",
  ])("%s", (line) => {
    expect(stays(line)).toBe(true);
  });

  it.each([
    ["grep -rn password .", "config/secrets.yml:3:  password: plum\nexit 0"],
    [
      "git diff",
      "diff --git a/config/secrets.yml b/config/secrets.yml\n+++ b/config/secrets.yml\n+x",
    ],
    ["git diff", "diff --git a/.env b/.env\n--- a/.env\n+++ /dev/null\n-PASS=plum"],
    ["git diff", "--- i/config/secrets.yml\n+++ w/config/secrets.yml\n+x"],
    ["diff -ru old new", "--- old/secrets.yml\t2026-01-01\n+++ new/secrets.yml\t2026-01-02\n+x"],
    ["git diff --color=always", "\u001b[1m+++ b/config/secrets.yml\u001b[m\n+x"],
    [
      "grep --color=always -rn x .",
      "\u001b[35m\u001b[Kconfig/secrets.yml\u001b[m\u001b[K\u001b[36m:\u001b[m\u001b[K2: x",
    ],
    ["grep -rn PASS .", "./src/a.ts:1:PASS\n./web/.env.local:3:PASS=plum"],
    ["grep -rn PASS /Volumes/My Disk", "/Volumes/My Disk/shop/.env:3:PASS=plum"],
    ["findstr /s PASS src", "C:\\shop\\config\\secrets.yml:PASS=plum"],
    ["grep PASS *", "id_rsa:PASS plum"],
    ["cd k8s/secrets && grep -rn pass .", "./shop.yaml:1:pass: plum"],
    ["(cd k8s/secrets && grep -rn pass .)", "./shop.yaml:1:pass: plum"],
    ["{ cd k8s/secrets; grep -rn pass .; }", "./shop.yaml:1:pass: plum"],
    ["grep -rn pass config", "config/app.yml:1:x\nconfig/live/shop.yaml:1:pass: plum"],
    ["tail -n +1 config/a*", "==> config/secrets.yml <==\npassword: plum"],
  ])("%s, when the output names such a file", (line, printed) => {
    expect(stays(line)).toBe(false);
    expect(stays(line, printed)).toBe(true);
  });
});

it("the same names in front of a line of the output", () => {
  const names = `credentials.json id_rsa deploy/id_ed25519_sk config/secrets.yml .env web/.env.local .npmrc .aws/credentials .my.cnf
    aws-credentials.csv client_secret_1.json serviceAccountKey.json shop-firebase-adminsdk-x1.json config/master.key privkey.pem
    prod.tfvars terraform.tfstate wp-config.php htpasswd passwords.txt db_password.txt k8s/secrets/shop.yaml /etc/shadow
    ~/.m2/settings.xml a.ppk a.p12 a.pfx a.jks a.keystore a.kdbx a.ovpn kubeconfig prod.kubeconfig auth.json token.json
    keystore.properties rclone.conf .htpasswd .vault_pass vault_pass.txt sasl_passwd _netrc .s3cfg .boto .dockercfg .mylogin.cnf`;
  for (const name of names.split(/\s+/u)) {
    expect(stays("make look", `${name}:3: plum`), name).toBe(true);
    expect(stays(`cat ${name}`), name).toBe(true);
  }
});

describe("goes along", () => {
  it.each([
    "cat package.json",
    "cat tsconfig.json",
    "cat .env.example",
    "cat src/secrets.test.ts",
    "cat docs/README-credentials.md",
    "cat credentials.md",
    "cat src/credentials.py",
    "cat src/secrets/index.ts",
    "cat k8s/secrets/README.md",
    "cat k8s/secrets/kustomization.yaml",
    "go test ./internal/credentials",
    "go test ./src/secrets",
    "npm test -- passwords",
    "cat src/{a,b}.ts",
    "find . -name '*.ts' -exec cat {} +",
    "find . -name '*.ts' | xargs cat",
    "find src -type f | xargs cat",
    "find . -not -name '*.ts' | xargs wc -l",
    "find . -type f | xargs grep TODO",
    "find . -name '*.yml' | head -5",
    "git ls-files '*.ts' | xargs cat",
    "ls config && cat src/a.ts",
    "ls src | xargs -I{} cat src/{}",
    "for f in src/*.ts; do cat $f; done",
    "cat secrets.example.yml",
    "cat credentials.json.example",
    "cat locales/en/auth.json",
    "cat .github/workflows/scan-secrets.yml",
    "cat src/i18n/passwords.json",
    "cat id_rsa.pub",
    "cat config/app.yml",
    "cat mail/forgot-password.txt",
    "cat src/*.ts",
    "npm test",
    "npm test -- secrets.test.ts",
    "npx vitest run src/credentials.test.ts",
    "git status --short",
    "git log --oneline -5",
    "git log -- config/secrets.yml",
    "git diff --stat config/secrets.yml",
    "git add credentials.json",
    'git commit -m "take credentials.json out"',
    "git check-ignore -v credentials.json",
    "ls -la config/secrets.yml credentials.json",
    "find . -name credentials.json",
    'grep -rn "credentials.json" src',
    "rg credentials.json",
    "grep credentials README.md",
    "grep -rl password config/secrets.yml",
    "grep TODO *",
    "git grep -n TODO '*'",
    'echo "secrets.yml" >> .gitignore',
    "rm config/secrets.yml",
    "chmod 600 id_rsa",
    "wc -l credentials.json",
    "ssh -i id_rsa shop.example uptime",
    "GOOGLE_APPLICATION_CREDENTIALS=credentials.json npm start",
    "gcloud auth activate-service-account --key-file=credentials.json",
    "docker compose up -d",
    "curl -s localhost:3000/health",
  ])("%s", (line) => {
    expect(stays(line, "ok\nexit 0")).toBe(false);
  });

  it("in the folder where the line ran", () => {
    const there = (line: string, printed = ""): boolean =>
      ownLineShowsPasswords(line, folder, path.join("k8s", "secrets"), printed);
    expect(there("cat shop.yaml")).toBe(true);
    expect(there("cat s*")).toBe(true);
    expect(there("grep -rn pass .", "./shop.yaml:1:pass: plum")).toBe(true);
    expect(there("npm test")).toBe(false);
    expect(there("cat ../../src/a.ts")).toBe(false);
    expect(there("git diff", "+++ b/src/app.json\n+x")).toBe(false);
  });

  it("an output that has the words, and is of no such file", () => {
    const printed = [
      "secrets: inherit",
      "password: must have 8 letters",
      " M config/secrets.yml",
      "src/secrets.ts:3:4 - error TS2304",
      "./config/secrets:",
      "docs/credentials.md:12: how to make them",
      ".env.example:3:PASS=",
      "\tmodified:   .env",
      "cat: credentials.json: No such file or directory",
      "[dotenv] 3 values out of .env",
      "could not read deploy/server.key: no such file",
    ].join("\n");
    expect(stays("npm run lint", printed)).toBe(false);
  });
});

it("looks through a folder with very many files", () => {
  const shop = mkdtempSync(path.join(folder, "shop-"));
  for (let at = 0; at < 80; at += 1) {
    const inside = path.join(shop, `part${at}`, "src");
    mkdirSync(inside, { recursive: true });
    for (let file = 0; file < 100; file += 1) writeFileSync(path.join(inside, `x${file}.ts`), "");
  }
  const deep = path.join(shop, "part79", "deploy", "live");
  mkdirSync(deep, { recursive: true });
  writeFileSync(path.join(deep, "secrets.yml"), "x");
  const held = (line: string): boolean => ownLineShowsPasswords(line, shop);
  const begun = performance.now();
  expect(held("find . -name '*.yml' -exec cat {} +")).toBe(true);
  expect(held("find . -type f | xargs cat")).toBe(true);
  expect(held("cat **/*.yml")).toBe(true);
  expect(held("find . -name '*.ts' | xargs cat")).toBe(false);
  expect(held("find part1 -type f | xargs cat")).toBe(false);
  expect(performance.now() - begun).toBeLessThan(2_000);
  for (let file = 0; file < 21_000; file += 1) writeFileSync(path.join(shop, `y${file}.ts`), "");
  expect(held("find . -name '*.yml' | xargs cat")).toBe(true); // not all were looked at
  expect(held("find . -name '*.ts' | xargs cat")).toBe(false);
}, 60_000);

it("is quick, whatever stands in the line and in the output", () => {
  const begun = performance.now();
  for (const line of [
    `cat ${"a-".repeat(50_000)}secrets.yml`,
    `cat ${"*a".repeat(5_000)}`,
    `echo ${"$(".repeat(20_000)}`,
    `cat ${"'x' ".repeat(20_000)}`,
  ])
    stays(line, `${"config/a.yml:".repeat(40_000)}\n${"a line: of it\n".repeat(300_000)}`);
  expect(performance.now() - begun).toBeLessThan(5_000);
});

describe("the line itself", () => {
  const stay = (line: string, printed = "x") => whatStaysHere(line, folder, ".", printed);

  it.each([
    "cat config/secrets.yml",
    "cat -n config/secrets.yml config/app.yml",
    "head -n 5 config/secrets.yml | tail -2",
    "less id_rsa",
    "cat config/*.yml",
  ])("%s goes along without its output", (line) => {
    expect(stay(line)).toBe("output");
  });

  it.each([
    "echo Sommer-Regen-77 >> .env",
    "echo 'db: Sommer-Regen-77' >> config/secrets.yml",
    "sed -i 's/altes-wort/Sommer-Regen-77/' .env",
    "sed -i '' 's/^PIN=.*/PIN=4821/' .env",
    "grep Sommer-Regen-77 .env",
    "printf 'machine x password Sommer-Regen-77' > ~/.netrc",
    "ssh-keygen -p -P Sommer-Regen-77 -f ~/.ssh/id_rsa",
    "echo Sommer-Regen-77 | gpg --passphrase-fd 0 -d .env.gpg",
    "openssl rsa -in config/server.key -passin pass:Sommer-Regen-77",
    "cat id_rsa Sommer-Regen-77",
    "head -n 5 id_rsa; echo Sommer-Regen-77",
    "PASS=Sommer-Regen-77 cat id_rsa",
    "cat id_rsa 4821",
    "cat id_rsa -Sommer",
    "less +/Sommer-Regen-77 .env",
    "head -c Sommer id_rsa",
    "cat .env #Sommer-Regen-77",
    "cat .env > Sommer-Regen-77",
  ])("%s stays here as a whole", (line) => {
    expect(stay(line)).toBe("line");
  });

  it("stays here with an output that names such a file, for a password can be looked for", () => {
    expect(stay("grep -rn Sommer-Regen-77 .", "config/secrets.yml:2: Sommer-Regen-77")).toBe(
      "line",
    );
    expect(whatStaysHere("npm test", folder, ".", "ok")).toBe(false);
    expect(whatStaysHere("npm test", folder, ".", "ok", true)).toBe("line");
  });
});

describe("names out of an output", () => {
  const spied = (line: string, printed: string): readonly string[] => {
    const looked: string[] = [];
    const real = {
      stat: fs.statSync,
      real: fs.realpathSync,
      link: fs.readlinkSync,
      dir: fs.readdirSync,
    };
    const note = <T extends (...args: never[]) => unknown>(call: T): T =>
      ((...args: Parameters<T>) => {
        looked.push(String(args[0]));
        return call(...args);
      }) as unknown as T;
    Object.assign(fs, {
      statSync: note(real.stat as never),
      realpathSync: note(real.real as never),
      readlinkSync: note(real.link as never),
      readdirSync: note(real.dir as never),
    });
    syncBuiltinESMExports();
    try {
      ownLineShowsPasswords(line, folder, ".", printed);
    } finally {
      Object.assign(fs, {
        statSync: real.stat,
        realpathSync: real.real,
        readlinkSync: real.link,
        readdirSync: real.dir,
      });
      syncBuiltinESMExports();
    }
    return looked;
  };

  it.each([
    "//share.example/public/readme: hello",
    "\\\\share.example\\public\\credentials: hello",
    "+++ b///share.example/public/credentials",
    "==> //share.example/public/credentials <==",
    "/net/share.example/public/credentials: hello",
    "../../../../../../net/share.example/credentials: hello",
    "far/credentials: hello",
    "far/public/readme: hello",
  ])("%s is looked up nowhere outside the open folder", (printed) => {
    symlinkSync("/net/share.example", path.join(folder, "far"));
    try {
      const looked = spied("git log", printed);
      expect(looked.filter((at) => !at.startsWith(folder))).toEqual([]);
      expect(
        looked.filter((at) => at.startsWith(path.join(folder, "far", "x").slice(0, -1))),
      ).toEqual([]);
    } finally {
      unlinkSync(path.join(folder, "far"));
    }
  });

  it("the name alone decides there", () => {
    expect(stays("git log", "//share.example/public/credentials: x")).toBe(true);
    expect(stays("git log", "/net/share.example/public/readme: x")).toBe(false);
  });

  it.each([
    "cat //share.example/public/x",
    "curl https://share.example/x",
    "cd //share.example/p && cat credentials",
  ])("%s: a word with two bars in front is not looked up", (line) => {
    expect(spied(line, "").filter((at) => at.includes("share.example"))).toEqual([]);
  });
});

describe("a very long output", () => {
  const long = async (stdout: string, stderr = ""): Promise<{ held: boolean; most: number }> => {
    let most = 0;
    let last = performance.now();
    const clock = setInterval(() => {
      most = Math.max(most, performance.now() - last);
      last = performance.now();
    }, 1);
    const held = await longOutputShowsPasswords("grep -rn x .", folder, ".", { stdout, stderr });
    clearInterval(clock);
    return { held, most };
  };

  it("is looked through to its end", async () => {
    const much = "src/a.ts:1: x\n".repeat(300_000);
    expect((await long(much)).held).toBe(false);
    expect((await long(`${much}config/secrets.yml:2: plum\n${much}`)).held).toBe(true);
    expect((await long(much, "./.env:2: plum")).held).toBe(true);
  });

  it("does not hold the keys, also with a name of its own in front of each line", async () => {
    const lines = Array.from(
      { length: 200_000 },
      (_, at) => `src/part${at % 900}/x${at}.ts:${at}: a line of text`,
    );
    const { held, most } = await long(lines.join("\n"));
    expect(held).toBe(false);
    expect(most).toBeLessThan(400); // about 20 on a quiet machine
  });
});
