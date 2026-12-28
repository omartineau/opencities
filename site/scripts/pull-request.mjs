// What `npm run ready` and `npm run review` share: running checks side by side, a site to look at, and pictures of the landmarks.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { totalmem } from "node:os";
import { join } from "node:path";

export const REPO = "william-wei-zhu/opencities";
const json = (f) => JSON.parse(readFileSync(f, "utf8")), wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** What `npm run review` left in `folder` for `npm run finish`, or `why` there is nothing for commit `sha`. A merge takes only a review whose checks all passed, in passed.json.
 *  A train takes only one where a person read it and none of its code ran, in read.json, and only for exactly the commit that was read. Neither takes the other's. */
export function handedOver(folder, number, sha, train = false) {
  const file = join(folder, train ? "read.json" : "passed.json"), again = `npm run review -- ${number}${train ? " --train" : ""}`, r = existsSync(file) && json(file);
  if (!r || !!r.train !== train) return { why: `Review it first: ${again}` };
  if (!train && !r.ok) return { why: `Something failed in the review. Fix it, then run: ${again}` };
  return r.sha === sha ? r : { why: `The pull request has newer commits than the review. Review it again: ${again}` };
}

/** Names of settings that can hold a key, a password or a way to log in somewhere. */
const SECRET = /TOKEN|SECRET|PASS|CREDENTIAL|KEY|AUTH|COOKIE|SESSION|IPC_HANDLE|^GIT_CONFIG|^(GH|GITHUB|NPM_CONFIG|AWS|AZURE|GCP|GOOGLE|OPENAI|ANTHROPIC|EXA|CLOUDFLARE|CF|VERCEL|POSTHOG|SENTRY|DOCKER|HF)_/i;
/** The settings of this computer without those, for code from a pull request. What git and gh keep in files, such as gh's own login, that code can still read. */
export const bare = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET.test(k)));
/** Runs a program without a shell. `out` is everything it printed, and `said` only its answer, without hints and warnings. After `timeout` milliseconds it is stopped. With `bare` it gets none of the keys and logins in the settings, for code from a pull request. `input` is what it reads.
 *  @param {string} command
 *  @param {string[]} args
 *  @param {{ cwd?: string, env?: Record<string, string>, timeout?: number, bare?: boolean, input?: string }} [options]
 *  @returns {Promise<any>} */
export const run = (command, args, { cwd, env, timeout, bare: strip, input } = {}) => new Promise((done) => {
  const p = spawn(command, args, { cwd, env: { ...(strip ? bare() : process.env), ...env }, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], timeout });
  let out = "", said = "";
  for (const s of [p.stdout, p.stderr]) s.setEncoding("utf8"); // Otherwise a letter that arrives in two halves is lost.
  p.stdout.on("data", (d) => { said += d; });
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => { out += d; });
  // A program that stops early closes its end. Its own answer says why.
  if (input !== undefined) { p.stdin.on("error", () => {}); p.stdin.end(input); }
  p.on("error", (e) => done({ ok: false, out: e.message, said: "" }));
  p.on("close", (code) => done({ ok: code === 0, code, out: out.trim(), said: said.trim() }));
});
/** The same, for a command that has to work.
 *  @param {Parameters<typeof run>} a */
export async function must(...a) { const r = await run(...a); if (!r.ok) throw new Error(`${a[0]} ${a[1].join(" ")}\n${r.out}`); return r.said; }

/** Git without its hooks, for putting a pull request's files in a folder. A hook that somebody set up can start a script from that folder, before anyone read it. */
export const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
/** Runs git's `checkout` or `merge` in `cwd`, but stops rather than overwrite a file that git ignores, which can be somebody's own work. Git's own flag misses a merge of two
 *  lines of work, so for a merge the files it would write are compared first. Our own build output may go. Hooks stay off, except with `--verify`, for the merge that goes on main after everything was read. */
export async function gently(cwd, what, ...a) {
  const into = what === "merge" && (await run("git", ["merge-tree", "--write-tree", "HEAD", a.at(-1)], { cwd })).said.split("\n")[0];
  if (into && /^[0-9a-f]{40,64}$/.test(into)) {
    // Also a file that would take the place of a folder holding one of them, or a folder that would take the place of one.
    // Where the disk doesn't tell capitals apart, neither does this.
    const fold = (await run("git", ["config", "--bool", "core.ignorecase"], { cwd })).said === "true" ? (s) => s.toLowerCase() : (s) => s;
    const mine = (await must("git", ["ls-files", "-z", "--others", "--ignored", "--exclude-standard"], { cwd })).split("\0").filter((p) => p && !p.startsWith("packages/opencities/dist/"));
    const hit = (await must("git", ["diff", "--no-renames", "--name-only", "-z", "HEAD", into], { cwd })).split("\0").filter(Boolean).map(fold).flatMap((w) => mine.filter((m) => { const p = fold(m); return p === w || p.startsWith(`${w}/`) || w.startsWith(`${p}/`); }))[0];
    if (hit) return { ok: false, code: 1, out: `It would overwrite ${hit}, which git ignores here.`, said: "" };
  }
  return run("git", [...(a.includes("--verify") ? [] : NO_HOOKS), what, "--no-overwrite-ignore", ...a], { cwd });
}
/** A word for a shell that keeps `s` exactly as it is, also a name that a stranger chose. */
export const quote = (s) => (/[\0-\x1f\x7f]/.test(s) ? `$'${[...s].map((c) => (/[\0-\x1f\x7f'\\]/.test(c) ? `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}` : c)).join("")}'` : `'${s.replaceAll("'", `'\\''`)}'`);
/** The command that shows exactly `files` as joining `head` to `main` changes them. The pull request can call its own file binary in `.gitattributes`, which would hide the text, so this shows every file as text. */
export const diffCommand = (tree, main, files) => `git -C ${quote(tree)} --literal-pathspecs diff --text --no-ext-diff --no-textconv --no-renames ${main} HEAD -- ${files.map(quote).join(" ")}`;
/** Files that can run: everything but data in a place's folder and words. */
export const isCode = (f) => !/^places\/[^/]+\/[^/]+\/.*\.(json|webp|jpg|bin)$/.test(f) && !/^(docs\/)?[^/]+\.md$/.test(f) && !/^docs\/contributing\/[^/]+\.md$/.test(f);
/** A file that can run, or a symbolic link, that joining HEAD to `main` changes, and that is different from `reviewed`, the join someone reviewed. Null when there is none. */
export async function newCode(cwd, reviewed, main) {
  const raw = async (a, b) => { const p = (await must("git", ["diff-tree", "-r", "-z", "--no-renames", a, b], { cwd })).split("\0").filter(Boolean); return p.flatMap((x, i) => (i % 2 ? [] : [{ mode: x.split(" ")[1], path: p[i + 1] }])); };
  const since = new Set((await raw(reviewed, "HEAD")).map((c) => c.path));
  return (await raw(main, "HEAD")).find((c) => since.has(c.path) && (isCode(c.path) || c.mode === "120000"))?.path ?? null;
}
/** The same, for one that has to work. */
export const mustGently = async (cwd, what, ...a) => { const r = await gently(cwd, what, ...a); if (!r.ok) throw new Error(`git ${what} stopped in ${cwd}, maybe so as not to overwrite a file that git ignores. Move it, then run this again.\n${r.out}`); return r.said; };

/** The commit on main that brought in `head`. When main moved after a review, GitHub can name the merge of main into the branch instead, which never deploys. */
export async function mergeOf(head, main, cwd) {
  const list = async (...a) => (await must("git", ["rev-list", ...a, main, `^${head}`], { cwd })).split("\n").filter(Boolean), after = new Set(await list("--ancestry-path"));
  return (await list("--first-parent")).findLast((c) => after.has(c)) ?? null;
}

/** The remote that is the main repository, because "origin" is a fork for many people. Both its addresses have to name it, so nothing is ever pushed anywhere else. */
export async function mainRemote(cwd) {
  const is = (url) => /^(?:https:\/\/(?:[^/@\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url)?.[1].toLowerCase() === REPO.toLowerCase();
  const all = (await must("git", ["remote"], { cwd })).split("\n").filter(Boolean);
  for (const name of [...all].sort((a, b) => +(b === "origin") - +(a === "origin"))) {
    const urls = (await Promise.all([[], ["--push"]].map((push) => must("git", ["remote", "get-url", "--all", ...push, name], { cwd })))).join("\n").split("\n");
    if (urls.every(is)) return name;
  }
  throw new Error(`None of the addresses that git knows here is the main repository, ${REPO}${all.length ? `. It knows: ${all.join(", ")}` : ""}. Add it once, then run this again:\n  git remote add upstream https://github.com/${REPO}.git`);
}
/** The commits in `tips` that are neither in `kept` nor hold only what git makes again by itself. A merge with something on `main` that is exactly what git makes of its two sides has no work of its own. One that somebody solved by hand does. */
export async function onlyHere(cwd, tips, kept) {
  const list = (await must("git", ["rev-list", "--parents", ...tips, "--not", ...kept], { cwd })).split("\n").filter(Boolean).map((l) => l.split(" ")), mine = new Set(list.map(([c]) => c)), own = [];
  for (const [commit, ...sides] of list) {
    const again = sides.length === 2 && sides.some((s) => !mine.has(s)) ? await run("git", ["merge-tree", "--write-tree", ...sides], { cwd }) : null;
    if (!again?.ok || again.said !== await must("git", ["rev-parse", `${commit}^{tree}`], { cwd })) own.push(await must("git", ["log", "-1", "--format=%h %s", commit], { cwd }));
  }
  return own;
}
/** The files a person reads for a train in `tree`: pull request `number`'s own commit `sha` joined with `base` by git alone, never a review's branch or what anybody added here.
 *  Refuses a worktree with changes, or with commits that are neither the pull request's nor main's. Gives `{ main, tree, head }`, the files as a git tree, or `why` not. */
export async function readForTrain(root, tree, number, sha, base) {
  const at = { cwd: tree }, branch = `refs/heads/review-${number}`, other = `A train is read from the pull request itself. Remove ${tree}, or push what it has to the pull request's branch, then run this again.`;
  if (existsSync(tree)) {
    if (await must("git", ["status", "--porcelain"], at)) return { why: `${tree} has changes that aren't in a commit. ${other}` };
    const mine = await run("git", ["rev-parse", "-q", "--verify", branch], { cwd: root }), own = await onlyHere(root, [await must("git", ["rev-parse", "HEAD"], at), ...(mine.ok ? [mine.said] : [])], [sha, base]).catch(() => null);
    if (own === null || own.length) return { why: `${tree} has commits that aren't in the pull request${own?.length ? `:\n${own.map((c) => `  ${c}`).join("\n")}` : ""}\n${other}` };
  }
  if (!(await run("git", ["cat-file", "-e", `${sha}:packages/opencities/src/builder/cities`], { cwd: root })).ok) return { why: `#${number} still adds its city to the lists that are now one file for each city. A train never moves those lines. The contributor brings in the newest main first, with npm run split, and pushes.` };
  const joined = await run("git", ["merge-tree", "--write-tree", base, sha], { cwd: root }), main = await must("git", ["rev-parse", base], { cwd: root });
  if (!joined.ok) return { why: `#${number} doesn't join main cleanly. The contributor brings in the newest main first, and pushes.` };
  const files = joined.said.split("\n")[0], head = await must("git", ["-c", "user.name=OpenCities review", "-c", "user.email=review@opencities.dev", "commit-tree", files, "-p", main, "-p", sha, "-m", `#${number} joined with main, as read for a train`], { cwd: root });
  if (!existsSync(tree)) { if (!(await run("git", ["rev-parse", "-q", "--verify", branch], { cwd: root })).ok) await must("git", ["branch", `review-${number}`, sha], { cwd: root }); await must("git", [...NO_HOOKS, "worktree", "add", "-q", "--detach", tree, head], { cwd: root }); }
  else if (!(await gently(tree, "checkout", "-q", "--detach", head)).ok) return { why: `Git wouldn't put what is read in ${tree} without overwriting files that it ignores. ${other}` };
  return { main, tree: files, head };
}
/** Puts a review's worktree `tree` that a train review left without a branch back on `review-NUMBER` at the pull request's commit `sha`, so that an ordinary review and finish go on there.
 *  Only when it holds nothing of its own: no changes, and no commits that are neither the pull request's nor `base`'s. Gives why not, or null. A worktree on a branch stays as it is. */
export async function backToPull(root, tree, number, sha, base) {
  const at = { cwd: tree };
  if (!existsSync(tree) || (await run("git", ["symbolic-ref", "-q", "HEAD"], at)).ok) return null;
  const why = `${tree} isn't on a branch and holds work of its own. Put it on the pull request's branch, or remove that worktree, then run this again.`;
  if (await must("git", ["status", "--porcelain"], at)) return why;
  const mine = await run("git", ["rev-parse", "-q", "--verify", `refs/heads/review-${number}`], { cwd: root }), own = await onlyHere(root, [await must("git", ["rev-parse", "HEAD"], at), ...(mine.ok ? [mine.said] : [])], [sha, base]).catch(() => null);
  if (own === null || own.length) return why;
  return (await gently(tree, "checkout", "-q", "-B", `review-${number}`, sha)).ok ? null : `Git wouldn't put ${tree} back on review-${number} without overwriting files that it ignores. Remove that worktree, then run this again.`;
}
/** Why what `read` says a person read for a train isn't commit `read.sha` joined with `read.main` by git, or isn't what `tree` holds now, or null. */
export async function stillRead(root, tree, read) {
  const again = read.tree && read.main && (await run("git", ["merge-tree", "--write-tree", read.main, read.sha], { cwd: root }));
  if (!again?.ok || again.said.split("\n")[0] !== read.tree) return "what was read isn't the pull request joined with main";
  if (existsSync(tree) && ((await must("git", ["status", "--porcelain"], { cwd: tree })) || (await must("git", ["rev-parse", "HEAD^{tree}"], { cwd: tree })) !== read.tree)) return `${tree} isn't what was read any more`;
  return null;
}
/** Ignored files that installing, building and checking make again by themselves. Git would remove every other ignored file with the folder, without asking, and those can be someone's own work. */
const MADE = [/(^|\/)node_modules\//, /^packages\/opencities\/dist\//, /\.tsbuildinfo$/, /(^|\/)\.DS_Store$/, /^site\/\.next\//, /^site\/next-env\.d\.ts$/, /^site\/public\/(places|world|avatars|viewer)\//, /^site\/public\/opencities\.js$/];
/** Removes the folder and the branch of a review, but only when all of it is safely in `kept`: main, and what GitHub merged. A train lands the pull request's own commits, so a merge of main that the review made never gets there, and it isn't missed. Gives what would be lost instead, also ignored files that nothing makes again. Never forces: git keeps a folder with other changes. */
export async function cleanUp(root, tree, branch, kept) {
  const own = await onlyHere(root, [`refs/heads/${branch}`, await must("git", ["rev-parse", "HEAD"], { cwd: tree })], kept);
  if (own.length) return own;
  const ignored = (await must("git", ["status", "--porcelain", "-z", "--ignored=matching", "--untracked-files=all"], { cwd: tree })).split("\0").filter((l) => l.startsWith("!! ")).map((l) => l.slice(3)).filter((f) => !MADE.some((m) => m.test(f)));
  if (ignored.length) return ignored.map((f) => `${f} (ignored by git, so nobody else has it)`);
  await must("git", ["worktree", "remove", tree], { cwd: root });
  await must("git", ["branch", "-D", branch], { cwd: root });
  return [];
}
/** Whether a merge is on the live site: "live", "not yet" or "unknown". The site names the commit it was built from, often a later one than the merge, and git says whether that one contains it. "unknown" means that the site didn't say, and it never counts as live. */
export async function isLive(merge, cwd, { ask = fetch, git = run, site = "https://opencities.dev" } = {}) {
  let live;
  try {
    const r = await ask(`${site}/api/version`, { signal: AbortSignal.timeout(10_000), cache: "no-store", headers: { "cache-control": "no-cache" } });
    live = r.ok ? (await r.json())?.commit : null;
  } catch { return "unknown"; }
  if (!/^[0-9a-f]{40}$/.test(live ?? "")) return "unknown";
  const contains = async () => (await git("git", ["merge-base", "--is-ancestor", merge, live], { cwd, timeout: 10_000 })).code;
  let code = await contains();
  // Git answers 0 for yes and 1 for no. Anything else usually means that the live commit isn't here yet. One that git can't find even then doesn't count as having it.
  if (code !== 0 && code !== 1) { await git("git", ["fetch", "-q", `https://github.com/${REPO}.git`, "main"], { cwd, timeout: 30_000 }); code = await contains(); }
  return code === 0 ? "live" : "not yet";
}

// Checks and the deploy in one question. GitHub counts these apart from `gh api repos/...`, whose limit all sessions share.
const QUESTION = `query($owner: String!, $name: String!, $sha: GitObjectID!) { repository(owner: $owner, name: $name) { object(oid: $sha) { ... on Commit { statusCheckRollup { contexts(first: 100) { nodes {
  __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } } } } } } }`;
/** What GitHub says about a commit: `checks` once all have finished, each with its name and result, and `deploy` once it is over. Until then they are null. */
export function stateOf(answer) {
  const all = answer?.data?.repository?.object?.statusCheckRollup?.contexts?.nodes ?? [], runs = all.filter((n) => n.__typename === "CheckRun"), said = all.filter((n) => n.__typename === "StatusContext").map((n) => n.state.toLowerCase());
  return {
    checks: runs.length && runs.every((r) => r.status === "COMPLETED") ? runs.map((r) => ({ name: r.name, result: (r.conclusion ?? "").toLowerCase() })) : null,
    deploy: said.find((s) => s === "failure" || s === "error") ?? (said.length && said.every((s) => s === "success") ? "success" : null),
  };
}
/** Asks GitHub once. Null means that it refused, or couldn't be reached. */
export async function askGitHub(commit, cwd) {
  const [owner, name] = REPO.split("/"), r = await run("gh", ["api", "graphql", "-f", `query=${QUESTION}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `sha=${commit}`], { cwd });
  try { return r.ok ? stateOf(JSON.parse(r.said)) : null; } catch { return null; }
}
/** Looks every 30 seconds until the checks and the deploy are over, or the time is up. After a refusal it waits a minute, because asking again at once only makes it worse. */
export function watch(ask, { minutes = 8, sleep = wait, now = Date.now, say = console.log } = {}) {
  /** @type {(said?: any) => void} */
  let tellDeploy;
  let told = false;
  const found = { checks: null, deploy: null }, deploy = new Promise((r) => { tellDeploy = r; });
  const checks = (async () => {
    for (const end = now() + minutes * 60_000; ;) {
      const a = await ask();
      if (a) { found.checks ??= a.checks; found.deploy ??= a.deploy; } else if (!told) { told = true; say("GitHub refused or did not answer, so this waits a minute before it asks again."); }
      if (found.deploy) tellDeploy(found.deploy);
      if ((found.checks && found.deploy) || now() > end) { tellDeploy(found.deploy); return found.checks; }
      await sleep(a ? 30_000 : 60_000);
    }
  })();
  return { deploy, checks };
}

/** How many checks a computer has room for: one for every 4 GB of memory, and never more than four. */
export const roomFor = (memory) => Math.max(1, Math.min(4, Math.round(memory / 2 ** 30 / 4)));
/** The memory this program may use. In a container that can be less than the computer has, and 0 or nothing means that there is no limit. */
export const memoryFor = (total, limit) => (limit > 0 ? Math.min(total, limit) : total);
/** Does `job` for everything in `list`, a few at a time. The answers keep the order of the list. */
export async function pool(list, job, most = roomFor(memoryFor(totalmem(), process.constrainedMemory?.()))) {
  const answers = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(most, list.length) }, async () => { while (next < list.length) { const i = next++; answers[i] = await job(list[i]); } }));
  return answers;
}
/** Checks don't depend on each other, so several run at the same time. Not all of them, because a review of 26 places once started 54 and filled the memory. */
export async function checks(cwd, places, env) {
  const list = [...places.map((p) => [`check ${p}`, ["run", "-s", "check", "--", `places/${p}`]]), ...places.map((p) => [`neighbors ${p}`, ["run", "-s", "neighbors", "--", p]]), ["tests", ["test"]], ["typecheck", ["run", "-s", "typecheck", "-w", "site"]]];
  return pool(list, async ([name, args]) => { const r = await run("npm", args, { cwd, env, bare: true }); console.log(`${r.ok ? "✓" : "✗"} ${name}`); return { name, ...r }; });
}

const free = () => new Promise((done, fail) => { const s = createServer().on("error", fail).listen(0, "127.0.0.1", () => { const { port } = /** @type {import("node:net").AddressInfo} */ (s.address()); s.close(() => done(port)); }); });
const has = async (site, place) => { try { const r = await fetch(`${site}/places/${place}/place.json`, { signal: AbortSignal.timeout(5000) }); return r.ok ? await r.json() : null; } catch { return null; } };
/** Starts the site for as long as `use` needs it, on a port nobody has.
 *  @param {string} cwd
 *  @param {string} place
 *  @param {(site: string) => any} use
 *  @param {{ reuse?: string }} [options] */
export async function withSite(cwd, place, use, { reuse } = {}) {
  if (reuse && (await has(reuse, place))) { console.log(`Using the site that is already running at ${reuse}. If you changed the place since, start it again first.`); return use(reuse); }
  console.log("Starting the site...");
  await must("npm", ["run", "prepare-data", "-w", "site"], { cwd, bare: true });
  const port = await free(), site = `http://localhost:${port}`;
  // Its own process group, so everything it starts also stops.
  const p = spawn("npx", ["next", "dev", "-p", String(port)], { cwd: join(cwd, "site"), env: bare(), stdio: "ignore", detached: true });
  const stop = () => { try { process.kill(-p.pid); } catch { /* already stopped */ } }, quit = () => { stop(); process.exit(130); };
  process.once("SIGINT", quit); process.once("SIGTERM", quit);
  try {
    for (let i = 0; !(await has(site, place)); i++) { if (i > 90 || p.exitCode !== null) throw new Error("The site didn't start. Try npm run dev to see why."); await wait(1000); }
    return await use(site);
  } finally { stop(); process.off("SIGINT", quit); process.off("SIGTERM", quit); }
}

/** The opening view and each landmark, one after another in one browser. `around` adds one from behind, and one from high above in case neighbors stand in the way. */
export async function pictures(site, place, landmarks, out, { opening = true, around = false } = {}) {
  const { chromium } = await import("playwright-core"), made = [];
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.CHANNEL, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 750 } })).newPage();
    for (const [i, l] of [...(opening ? [{ name: "Opening view" }] : []), ...landmarks].entries()) {
      const file = `${i}.jpg`;
      try {
        await page.goto(`${site}/${place.split("/").at(-1)}${l.id ? `?building=${encodeURIComponent(l.id)}` : ""}`);
        await page.getByRole("status").filter({ hasText: /\S/ }).first().waitFor({ state: "detached", timeout: 40_000 });
        await wait(4500);
        await page.screenshot({ path: join(out, file), type: "jpeg", quality: 80 });
        const more = [], press = async (key, times) => { for (let k = 0; k < times; k++) await page.getByLabel(/^3D map of/).press(`Shift+${key}`); };
        if (around) for (const side of ["back", "above"]) {
          // Straight down is where the view stops, so a few steps back from there.
          if (side === "back") await press("ArrowRight", 20); else { await press("ArrowUp", 20); await press("ArrowDown", 3); }
          await wait(1800);
          more.push(`${i}-${side}.jpg`);
          await page.screenshot({ path: join(out, more.at(-1)), type: "jpeg", quality: 80 });
        }
        made.push({ name: l.name, file, more });
      } catch (e) { made.push({ name: l.name, problem: e.message.split("\n")[0] }); }
    }
  } finally { await browser.close(); }
  return made;
}

/** Flies the whole tour like a visitor, up to the badge. Says how far it came, and keeps a picture of the end. */
export async function tour(site, place, stops, out) {
  const { chromium } = await import("playwright-core"), browser = await chromium.launch({ channel: process.env.CHANNEL, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
  let seen = 0, page;
  mkdirSync(out, { recursive: true });
  const shot = async () => { try { await page.screenshot({ path: join(out, "tour.jpg"), type: "jpeg", quality: 80 }); } catch { /* the page is gone */ } };
  try {
    page = await (await browser.newContext({ viewport: { width: 1200, height: 750 } })).newPage();
    await page.goto(`${site}/${place.split("/").at(-1)}`);
    await page.getByRole("button", { name: /^Tour the top 5 landmarks/ }).click({ timeout: 60_000 });
    // A flight can pass another landmark on its way and check off both, so wait for the count to go up, not for the next number.
    const count = ([before, all]) => { const n = Number(document.body.innerText.match(new RegExp(`(\\d+) of ${all} visited`))?.[1]); return n > before && n; };
    while (seen < stops) {
      seen = await (await page.waitForFunction(count, [seen, stops], { timeout: 45_000 })).jsonValue();
      if (seen < stops) await page.getByRole("button", { name: /^Next: / }).first().click({ timeout: 10_000 });
    }
    await page.getByRole("dialog").getByText("You visited all five!").waitFor({ timeout: 20_000 });
    await wait(1500);
    return { ok: true, seen };
  } catch (e) { return { ok: false, seen, problem: e.message.split("\n")[0] }; } finally { if (page) await shot(); await browser.close(); }
}
/** All pictures of a place on one sheet, two in a row, so one look is enough. */
export async function sheet(files, to) {
  const { default: sharp } = await import("sharp"), W = 960, H = 600;
  const tiles = await Promise.all(files.map(async (f, i) => ({ input: await sharp(f).resize(W, H, { fit: "cover" }).toBuffer(), left: (i % 2) * W, top: Math.floor(i / 2) * H })));
  await sharp({ create: { width: W * 2, height: H * Math.ceil(files.length / 2), channels: 3, background: "#ffffff" } }).composite(tiles).jpeg({ quality: 82 }).toFile(to);
}

/** Every contributed shape in a place, with its height and where both came from. */
export function contributed(folder, only) {
  return ["buildings", "bridges", "models"].flatMap((kind) => (existsSync(join(folder, kind)) ? readdirSync(join(folder, kind)).filter((f) => f.endsWith(".json") && (!only || only(`${kind}/${f}`))).map((f) => {
    const x = json(join(folder, kind, f)), h = x.facts?.height;
    return { file: `${kind}/${f}`, name: x.name, height: h?.value, source: h?.source, shape: x.shapeSources ?? (x.source ? [x.source] : []), notes: x.notes };
  }) : []));
}
/** Text from a contributor, safe inside a Markdown table. */
export const cell = (v) => String(v ?? "").replace(/[\r\n]+/g, " ").replace(/[|<>`\[\]]/g, (c) => `&#${c.charCodeAt(0)};`);
export const placeAt = (cwd, id) => json(join(cwd, "places", id, "place.json"));
