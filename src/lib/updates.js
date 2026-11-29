// The latest commits shown on the home page, read from GitHub by the server (visitors never contact GitHub). The API
// allows only 60 requests an hour per address without a token, and hosts share addresses, so when it refuses, the
// repository's public commit feed is read instead. Cached for ten minutes. A failed read keeps the last good list.
const REPO = (process.env.GITHUB_REPO || 'mikaelleon/4BFW').trim();
const CACHE_MS = 10 * 60_000;
const SHOWN = 8; // three in view, the rest behind a row the reader can open
const MAX_TITLE = 120;

export const repoUrl = `https://github.com/${REPO}/commits`;

let cached = null;
let readAt = 0;
let reading = null;

/** "refactor(ui): tidy the page" -> "Tidy the page": the first line, without the commit-type prefix. */
export function updateTitle(message) {
  const line = String(message).split('\n')[0].trim();
  const plain = line.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '') || line;
  const title = plain.charAt(0).toUpperCase() + plain.slice(1);
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': '\'' };
const decode = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => ENTITIES[name]);

/** The commit feed (Atom) -> the same list the API gives. */
export function parseFeed(xml) {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, SHOWN).flatMap(([, entry]) => {
    const title = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1].trim();
    const date = entry.match(/<updated>([^<]+)<\/updated>/)?.[1];
    const url = entry.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/)?.[1];
    return title && date && url?.startsWith('https://github.com/') ? [{ title: updateTitle(decode(title)), date, url: decode(url) }] : [];
  });
}

async function get(url, accept) {
  const res = await fetch(url, { headers: { Accept: accept, 'User-Agent': 'stfw-bot' }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res;
}

async function fromApi() {
  const res = await get(`https://api.github.com/repos/${REPO}/commits?per_page=${SHOWN}`, 'application/vnd.github+json');
  return (await res.json()).map((c) => ({ title: updateTitle(c.commit.message), date: c.commit.committer.date, url: c.html_url }));
}

async function fromFeed() {
  const list = parseFeed(await (await get(`https://github.com/${REPO}/commits.atom`, 'application/atom+xml')).text());
  if (!list.length) throw new Error('the commit feed held no entries');
  return list;
}

const read = () =>
  fromApi().catch((err) => {
    console.warn(`GitHub API unavailable (${err.message}), reading the commit feed.`);
    return fromFeed();
  });

/** -> [{ title, date, url }], newest first, or null when GitHub has never answered. */
export async function latestUpdates() {
  if (Date.now() - readAt < CACHE_MS) return cached;
  reading ??= read()
    .then((list) => {
      cached = list;
    })
    .catch((err) => console.error('Could not read the latest updates:', err.message))
    .finally(() => {
      readAt = Date.now();
      reading = null;
    });
  await reading;
  return cached;
}
