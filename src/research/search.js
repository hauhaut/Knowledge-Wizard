"use strict";

// ---------- web search ----------
// The backends that research (research.js) and digests (digest-run.js) search with. A backend is
//   { name, request(query, settings, key) -> [url, fetch options], parse(body) -> [{ title, url, snippet }] }.
// cfg.search = { backend, searxng } picks one, and queries go to that one only: nothing falls back to another backend after a
// failure, which would send them where the user did not choose. Brave's key is secrets["search-brave"].
const SEARCH_MAX = 10;
const searchPlain = html => new DOMParser().parseFromString(html || "", "text/html").body.textContent.replace(/\s+/g, " ").trim();
const SEARCH_BACKENDS = {
  // The HTML results page (no key). A result is .result: a.result__a holds the title and DuckDuckGo's redirect with the address in
  // its uddg parameter, .result__snippet the excerpt. Ads (.result--ad) go through duckduckgo.com/y.js and have no uddg.
  duckduckgo: {
    name: "DuckDuckGo", host: () => "html.duckduckgo.com",
    request: query => ["https://html.duckduckgo.com/html/?" + new URLSearchParams({ q: query }), {}],
    parse: html => [...new DOMParser().parseFromString(html, "text/html").querySelectorAll(".result:not(.result--ad)")].map(result => {
      const link = result.querySelector("a.result__a"), href = link && new URL(link.getAttribute("href"), "https://duckduckgo.com/");
      return { title: link?.textContent, url: href && (href.hostname.endsWith("duckduckgo.com") ? href.searchParams.get("uddg") : href.href), snippet: result.querySelector(".result__snippet")?.textContent };
    }),
  },
  // Brave Search API, web search (api-dashboard.search.brave.com, web-search/get-started): web.results[] { title, url, description },
  // with the query's words in <strong>
  brave: {
    name: "Brave Search", host: () => "api.search.brave.com",
    request: (query, settings, key) => ["https://api.search.brave.com/res/v1/web/search?" + new URLSearchParams({ q: query, count: SEARCH_MAX }), { headers: { Accept: "application/json", "X-Subscription-Token": key } }],
    parse: body => (JSON.parse(body).web?.results || []).map(r => ({ title: searchPlain(r.title), url: r.url, snippet: searchPlain(r.description) })),
  },
  // The user's own instance (docs.searxng.org dev/search_api): GET /search?q=…&format=json gives results[] { url, title, content }
  searxng: {
    name: "SearXNG", host: settings => URL.canParse(settings.searxng) ? new URL(settings.searxng).host : "",
    request: (query, settings) => [settings.searxng.replace(/\/+$/, "") + "/search?" + new URLSearchParams({ q: query, format: "json" }), {}],
    parse: body => (JSON.parse(body).results || []).map(r => ({ title: r.title, url: r.url, snippet: r.content })),
  },
};

// A backend on this machine or network: the only kind a local-only workspace or digest may send its searches to
const searchIsLocal = settings => settings.backend === "searxng" && URL.canParse(settings.searxng) && isLocalBase(settings.searxng);

// Up to SEARCH_MAX results for a query: web addresses only, each once (without its fragment). No cookies go with the request.
async function searchWeb(query, signal, settings = cfg.search) {
  const backend = SEARCH_BACKENDS[settings.backend], key = secretOf("search-brave");
  if (!backend) throw new Error("Choose a search backend in Settings → Search.");
  if (settings.backend === "searxng" && !/^https?:\/\//i.test(settings.searxng || "")) throw new Error("Enter the address of your SearXNG in Settings → Search.");
  if (settings.backend === "brave" && !key) throw new Error("Save a Brave Search API key in Settings → Search.");
  const [url, options] = backend.request(query, settings, key);
  let res;
  try { res = await fetch(url, { ...options, signal, credentials: "omit", referrerPolicy: "no-referrer" }); }
  catch (e) { throw e.name === "AbortError" ? e : new Error(`${backend.name} could not be reached: ${e.message}`); }
  if (!res.ok) throw new Error(`${backend.name} answered ${res.status}` + (settings.backend === "searxng" && res.status === 403 ? ": add json to search.formats in its settings.yml." : settings.backend === "brave" && [401, 403, 422].includes(res.status) ? ": check the API key." : "."));
  // DuckDuckGo answers 202 with a picture puzzle ("bots use DuckDuckGo too") instead of results when it takes the searches for a robot's
  if (settings.backend === "duckduckgo" && res.status === 202) throw new Error("DuckDuckGo asked for a check that a person is searching, which it does when searches look automated. Search once at duckduckgo.com in a tab and try again, or choose another backend in Settings → Search.");
  const seen = new Set(), results = [];
  for (const r of backend.parse(await res.text())) {
    const address = /^https?:\/\//i.test(r.url || "") && URL.canParse(r.url) && new URL(r.url);
    if (!address || seen.has(address.href.split("#")[0])) continue;
    seen.add(address.href.split("#")[0]);
    results.push({ title: (r.title || "").trim() || address.host, url: address.href, snippet: (r.snippet || "").trim() });
  }
  return results.slice(0, SEARCH_MAX);
}

// Addresses on this machine or a private network, which research and digests read only when the user typed them: everything
// isLocalBase counts as local, the other special-use IPv4 ranges (IANA IPv4 special-purpose registry: 0/8, 169.254/16 link-local,
// where cloud metadata services answer, 192.0.0/24, 198.18/15 and 224/3 multicast and reserved), IPv4 written inside IPv6
// (::ffff: mapped, :: compatible, 64:ff9b:: NAT64), IPv6 multicast and names that only resolve inside a network (RFC 6761
// .localhost, RFC 8375 .home.arpa, ICANN's .internal, and the common .lan, .home, .corp, .intranet, .private).
// The URL parser has already written the host in its one canonical form: 2130706433 and 0x7f.1 are 127.0.0.1.
function privateAddress(url) {
  if (!URL.canParse(url)) return true;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (isLocalBase(`http://${host.includes(":") ? `[${host}]` : host}/`)) return true;
  if (/\.(localhost|home\.arpa|internal|lan|home|corp|intranet|private)$/.test(host)) return true;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.\d+$/);
  if (v4) {
    const [a, b, c] = v4.slice(1).map(Number);
    return a === 0 || a >= 224 || (a === 169 && b === 254) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const inner = host.match(/^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (inner) { const [a, b] = inner.slice(1).map(n => parseInt(n, 16)); return privateAddress(`http://${a >> 8}.${a & 255}.${b >> 8}.${b & 255}/`); }
  return host === "::" || /^ff[0-9a-f]{2}:/.test(host);
}
