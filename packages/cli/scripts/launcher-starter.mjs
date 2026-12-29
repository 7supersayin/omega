/**
 * The first lines of `omega-launch.cjs`: what a start on Windows runs.
 *
 * On macOS and Linux npm makes a link, and an update points it at the new version. On Windows npm makes scripts that always
 * start this file in the copy npm installed. So these lines look for the version that an update put beside that copy and
 * start it in the same process. The copy stays as npm installed it, which can be for years: what these lines read may never
 * change. When the other launcher throws while it is loaded, npm's own copy goes on: a later launcher that finds this Node too
 * old relies on that. Their text is pinned (scripts/release/load-sites.mjs, STARTER_DIGEST). A new form needs a new name, and the old one
 * has to be written beside it.
 */
export const STARTER = String.raw`// --- starter v1 ---
// Windows: npm's scripts always start this file, in the copy that npm installed. An update by itself puts a new version
// beside that copy, because an open window can still use it, and names it in .omega-ready/use. These lines start it.
// They stay on a computer until npm installs again, so every later version writes that file in exactly this form
// (src/update/use-file.ts). In any doubt npm's own copy runs. OMEGA_PLAIN_START=1 always runs that one.
const copyBeside = () => {
  try {
    const ready = path.join(__dirname, '.omega-ready');
    const use = /^omega-use-v1\n((\d+\.\d+\.\d+)-[A-Za-z0-9]{6})\n([0-9a-f]{64})\n(back\n)?$/.exec(fs.readFileSync(path.join(ready, 'use'), 'utf8'));
    const modules = __dirname.lastIndexOf(path.sep + 'node_modules' + path.sep);
    if (!use || modules < 0 || fs.existsSync(path.join(ready, use[1], 'broken'))) return undefined;
    const copy = path.join(ready, use[1], __dirname.slice(modules + 1));
    // It lies in npm's own folder, with no link on the way, and that folder in the profile of the person who starts it:
    // elsewhere another user of this computer could have put it there. Asked of the system: USERPROFILE can name any folder.
    const [here, there, home] = [__dirname, copy, require('node:os').userInfo().homedir].map((dir) => fs.realpathSync.native(dir).toLowerCase());
    if (there !== path.join(here, path.relative(__dirname, copy).toLowerCase()) || !there.startsWith(home + path.sep)) return undefined;
    const launcher = path.join(copy, 'omega-launch.cjs');
    const [own, manifest, program] = [path.join(__dirname, 'package.json'), path.join(copy, 'package.json'), launcher].map((file) => fs.readFileSync(file));
    const sum = require('node:crypto').createHash('sha256').update(manifest).update(program).digest('hex');
    const [has, gets] = [own, manifest].map((text) => JSON.parse(text));
    const rank = (version) => version.split('.').slice(0, 3).reduce((all, part) => all * 1e5 + parseInt(part, 10), 0);
    if (sum !== use[3] || gets.name !== has.name || gets.version !== use[2]) return undefined;
    // Never older than npm's own copy, unless a person went back to it.
    return use[4] || rank(gets.version) > rank(has.version) ? launcher : undefined;
  } catch { return undefined; }
};
if (process.platform === 'win32' && !process.env.OMEGA_PLAIN_START && !__dirname.includes(path.sep + '.omega-ready' + path.sep)) {
  const beside = copyBeside();
  if (beside !== undefined) { try { return void require(beside); } catch { /* it cannot be loaded: npm's own copy goes on */ } }
}
// --- end of starter v1 ---
`;
