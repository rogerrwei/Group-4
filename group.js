const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "app",
  "are",
  "article",
  "as",
  "at",
  "be",
  "best",
  "blog",
  "but",
  "buy",
  "by",
  "chat",
  "chrome",
  "com",
  "comment",
  "comments",
  "compared",
  "docs",
  "download",
  "drive",
  "edit",
  "extension",
  "facebook",
  "for",
  "free",
  "from",
  "github",
  "gmail",
  "google",
  "guide",
  "home",
  "how",
  "html",
  "http",
  "https",
  "images",
  "in",
  "inbox",
  "index",
  "instagram",
  "is",
  "it",
  "its",
  "listing",
  "login",
  "mail",
  "maps",
  "mobile",
  "net",
  "new",
  "news",
  "of",
  "official",
  "on",
  "online",
  "open",
  "or",
  "org",
  "outlook",
  "page",
  "pdf",
  "post",
  "price",
  "reddit",
  "results",
  "review",
  "reviews",
  "search",
  "sheets",
  "shop",
  "sign",
  "signin",
  "signup",
  "site",
  "slides",
  "store",
  "tab",
  "that",
  "the",
  "this",
  "thread",
  "to",
  "top",
  "twitter",
  "untitled",
  "video",
  "view",
  "vs",
  "was",
  "watch",
  "website",
  "were",
  "what",
  "when",
  "where",
  "who",
  "why",
  "wikipedia",
  "with",
  "www",
  "yahoo",
  "you",
  "your",
  "youtube",
  "account",
  "accounts",
  "amazon",
  "devpost",
  "linkedin",
]);

const BROAD_WORDS = new Set(["world", "play", "make", "learn", "get"]);
const APP_LABELS = new Set(["slack", "discord"]);

const GENERIC_HOST_PARTS = new Set([
  "www",
  "www2",
  "com",
  "net",
  "org",
  "co",
  "uk",
  "io",
  "edu",
  "gov",
  "app",
  "mail",
  "docs",
  "accounts",
  "drive",
  "google",
]);

const ASSOCIATION_CLUSTERS = [
  {
    name: "School",
    tokens: [
      "classroom",
      "plusportals",
      "plusportal",
      "canvas",
      "schoology",
      "powerschool",
      "gradescope",
      "blackboard",
      "edgenuity",
      "homework",
      "assignment",
      "coursework",
    ],
  },
  {
    name: "Debate",
    tokens: ["1nc", "2ac", "1ac", "2nc", "1nr", "1ar", "2ar", "2nr", "ndca", "debate", "policy", "aff", "neg"],
  },
  {
    name: "Electronics",
    tokens: [
      "pedal",
      "schematic",
      "pcb",
      "resistor",
      "capacitor",
      "distortion",
      "overdrive",
    ],
  },
];

const TOKEN_TO_TOPIC = new Map();
for (const cluster of ASSOCIATION_CLUSTERS) {
  for (const token of cluster.tokens) {
    TOKEN_TO_TOPIC.set(token, cluster.name);
  }
}

const SITE_TOPICS = [
  {
    name: "School",
    hosts: [
      "plusportals.com",
      "classroom.google.com",
      "pearson.com",
      "mybib.com",
      "quizlet.com",
      "khanacademy.org",
      "gradescope.com",
      "desmos.com",
      "schoology.com",
      "instructure.com",
      "powerschool.com",
      "edpuzzle.com",
      "fiveable.me",
      "lumisource.io",
      "spanishdict.com",
      "digitalhistory.uh.edu",
    ],
  },
  {
    name: "Coding",
    hosts: [
      "stackoverflow.com",
      "developer.mozilla.org",
      "developer.chrome.com",
      "kaggle.com",
      "colab.research.google.com",
      "huggingface.co",
      "arxiv.org",
    ],
  },
  {
    name: "Hackathon",
    hosts: ["mlh.io", "hackclub.com"],
  },
  {
    name: "Debate",
    hosts: ["tabroom.com"],
  },
  {
    name: "Electronics",
    hosts: ["digikey.com", "pcbway.com"],
  },
  {
    name: "Comics",
    hosts: [
      "xkcd.com",
      "buttersafe.com",
      "asofterworld.com",
      "threewordphrase.com",
      "smbc-comics.com",
      "explosm.net",
      "questionablecontent.net",
      "webtoons.com",
      "mangadex.org",
      "weebcentral.com",
    ],
  },
];

function isDevpostPortfolio(url) {
  try {
    const parsed = new URL(url || "");
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host !== "devpost.com") return false;
    const parts = parsed.pathname.split("/").filter(Boolean);
    return parts.length === 1;
  } catch {
    return false;
  }
}

function isDevpostEvent(host, url) {
  const h = String(host || "").toLowerCase();
  if (h === "devpost.com" || h.endsWith(".devpost.com")) {
    return !isDevpostPortfolio(url);
  }
  return false;
}

function siteTopic(host, url) {
  const h = String(host || "").toLowerCase();
  if (!h) return "";
  if (isDevpostEvent(h, url)) return "Hackathon";
  for (const topic of SITE_TOPICS) {
    if (topic.hosts.some((site) => h === site || h.endsWith(`.${site}`))) {
      return topic.name;
    }
  }
  return "";
}

const GROUP_PALETTE = [
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
];

const GENERIC_NOISE = new Set([
  "access",
  "blocked",
  "captcha",
  "denied",
  "error",
  "forbidden",
  "loading",
  "please",
  "software",
  "sorry",
  "success",
  "unauthorized",
  "unavailable",
  "warning",
]);

const MAX_TOKENS = 10;

function splitWords(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

let personalWords = new Set();

function stripEmails(text) {
  return String(text || "").replace(EMAIL_PATTERN, (email) => ` ${email.split("@")[1]} `);
}

function stripTitleChrome(text) {
  let s = String(text || "");
  s = s.replace(/\s+-\s+[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\s+-\s+.*$/i, "");
  s = s.replace(/\s+-\s+(?:[\w.-]+\s+)*(?:workspace\s+)?mail\s*$/i, "");
  s = s.replace(/\s+-\s+gmail\s*$/i, "");
  return s;
}

function titleWords(text) {
  return splitWords(stripEmails(stripTitleChrome(text))).filter(
    (word) => !personalWords.has(word)
  );
}

const GENERIC_MAIL_SUBJECTS = new Set([
  "inbox",
  "sent",
  "draft",
  "drafts",
  "spam",
  "starred",
  "unread",
  "snoozed",
  "scheduled",
  "important",
  "subject",
  "no",
]);

function schoolEmailTopic(title) {
  let schoolDomain = false;
  for (const email of String(title || "").match(EMAIL_PATTERN) || []) {
    const domain = email.split("@")[1].toLowerCase();
    if (domain.includes("student.") || domain.endsWith(".edu")) schoolDomain = true;
  }
  if (!schoolDomain) return "";
  const words = titleWords(title).filter((word) => !isNumeric(word));
  if (!words.length || words.every((word) => GENERIC_MAIL_SUBJECTS.has(word))) return "";
  for (const word of words) {
    const topic = TOKEN_TO_TOPIC.get(word);
    if (topic && topic !== "School") return "";
  }
  return "School";
}

function setPersonalWords(words) {
  personalWords = new Set((words || []).map((word) => String(word).toLowerCase()));
}

function learnPersonalWords(titles) {
  const locals = [];
  const words = new Set();
  for (const title of titles) {
    for (const email of String(title || "").match(EMAIL_PATTERN) || []) {
      locals.push(email.split("@")[0].toLowerCase());
    }
    for (const word of splitWords(stripEmails(stripTitleChrome(title)))) {
      if (word.length >= 3 && !isNumeric(word) && !TOKEN_TO_TOPIC.has(word)) {
        words.add(word);
      }
    }
  }
  const found = new Set();
  for (const local of locals) {
    for (const part of local.split(/[^a-z]+/)) {
      if (words.has(part)) found.add(part);
      for (let i = 3; i <= part.length - 3; i += 1) {
        const head = part.slice(0, i);
        const tail = part.slice(i);
        if (words.has(head) && words.has(tail)) {
          found.add(head);
          found.add(tail);
        }
      }
    }
  }
  return [...found];
}

function isNumeric(token) {
  return /^\d+$/.test(token);
}

function isOpaqueId(token) {
  if (/^[a-f0-9]{8,}$/.test(token) && /\d/.test(token)) return true;
  return token.length >= 10 && /\d/.test(token) && /[a-z]/.test(token);
}

function tokenRank(token) {
  let score = token.length;
  if (/\d/.test(token)) score += 12;
  if (TOKEN_TO_TOPIC.has(token)) score += 8;
  return score;
}

function unique(list) {
  return [...new Set(list)];
}

function tokenize(text) {
  return unique(
    titleWords(text).filter(
      (token) =>
        !STOPWORDS.has(token) && (token.length >= 2 || isNumeric(token))
    )
  );
}

const PATH_GENERIC = new Set([
  "app",
  "article",
  "articles",
  "browse",
  "channel",
  "channels",
  "chat",
  "client",
  "dashboard",
  "home",
  "item",
  "items",
  "post",
  "posts",
  "product",
  "products",
  "profile",
  "project",
  "projects",
  "result",
  "results",
  "search",
  "setting",
  "settings",
  "tourn",
  "wiki",
  "course",
  "courses",
  "document",
  "documents",
  "edit",
  "folder",
  "folders",
  "index",
  "lesson",
  "lessons",
  "pdf",
  "pdfs",
  "presentation",
  "presentations",
  "score",
  "scores",
  "spreadsheet",
  "spreadsheets",
  "take",
  "unit",
  "units",
  "user",
  "users",
  "view",
  "watch",
]);

function pathTokens(url) {
  try {
    return splitWords(new URL(url || "").pathname).filter((token) => !PATH_GENERIC.has(token));
  } catch {
    return [];
  }
}

function hostTokens(host) {
  if (!host) return [];
  const labels = splitWords(host.replace(/\./g, " ")).filter(
    (token) => !GENERIC_HOST_PARTS.has(token) && !STOPWORDS.has(token)
  );
  if (host.includes("classroom.google")) labels.push("classroom");
  if (host.includes("plusportals")) labels.push("plusportals");
  if (host.includes("mail.google") || host.includes("gmail")) labels.push("gmail");
  return unique(labels);
}

function analyzeTab(tab) {
  const host = effectiveHost(tab);
  const raw = unique([...titleWords(tab.title), ...hostTokens(host)]);
  const ranked = unique(
    raw.filter(
      (token) =>
        !STOPWORDS.has(token) && (token.length >= 2 || isNumeric(token))
    )
  ).sort((a, b) => tokenRank(b) - tokenRank(a) || b.length - a.length);
  const tokens = ranked.slice(0, MAX_TOKENS);
  const fromSite = siteTopic(host, tab.url);
  const topics = [];
  if (fromSite) {
    topics.push(fromSite);
  } else {
    for (const word of raw) {
      const topic = TOKEN_TO_TOPIC.get(word);
      if (topic) topics.push(topic);
    }
  }
  const fromEmail = schoolEmailTopic(tab.title);
  if (fromEmail) topics.push(fromEmail);
  return {
    id: tab.id,
    tokenSet: new Set(tokens),
    topics: unique(topics),
  };
}

function colorForName(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return GROUP_PALETTE[hash % GROUP_PALETTE.length];
}

function titleCase(part) {
  if (isNumeric(part)) return part;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

function baseName(name) {
  return String(name || "").replace(/\s*\(\d+\)\s*$/, "").trim();
}

function addCount(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

function isNoiseToken(token) {
  return GENERIC_NOISE.has(token);
}

const TYPE_MIN_SIZE = 2;
const LINK_MIN_SIZE = 3;
const MAX_ACTIVITY_GROUPS = 5;
const MIN_SHARED_VOCABULARY = 3;
const SITE_BONUS = 0.35;
const TOPIC_BONUS = 0.4;
const RESERVED_NAMES = ["Docs", "Gmail", "YouTube", "Chat", "Misc"];
const TOPIC_NAME_TOKENS = new Set([
  "school",
  "debate",
  "hackathon",
  "electronics",
  "coding",
  "comics",
  "chat",
  "docs",
  "gmail",
  "youtube",
  "misc",

]);

const NO_SIGNAL_SITES = new Set([
  "google.com",
  "docs.google.com",
  "drive.google.com",
  "mail.google.com",
  "calendar.google.com",
]);

function hostFromMaybeUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return new URL(s).hostname.toLowerCase();
    if (s.includes("/") && s.includes(".")) return new URL(`https://${s}`).hostname.toLowerCase();
  } catch {
    return "";
  }
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(s)) return s.toLowerCase();
  return "";
}

function destinationHost(url) {
  try {
    const parsed = new URL(url || "");
    for (const key of ["d", "url", "u"]) {
      const host = hostFromMaybeUrl(parsed.searchParams.get(key));
      if (host) return host;
    }
  } catch {
    return "";
  }
  return "";
}

function effectiveHost(tab) {
  return destinationHost(tab && tab.url) || String((tab && tab.host) || "").toLowerCase();
}

function siteKey(host) {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  if (!h) return "";
  if (h === "google.com" || h.endsWith(".google.com")) return h;
  const parts = h.split(".");
  if (parts.length > 2 && ["co", "com", "org", "ac"].includes(parts[parts.length - 2])) {
    return parts.slice(-3).join(".");
  }
  return parts.slice(-2).join(".");
}

function hasSiteSignal(host) {
  if (!host || isHugeHost(host)) return false;
  const key = siteKey(host);
  if (key === "devpost.com" || key === "github.com" || key === "linkedin.com") return false;
  return !NO_SIGNAL_SITES.has(key);
}

function stem(token) {
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function linkable(token) {
  return (
    !STOPWORDS.has(token) &&
    !BROAD_WORDS.has(token) &&
    !isNumeric(token) &&
    !isNoiseToken(token) &&
    !isOpaqueId(token) &&
    (token.length >= 4 || /\d/.test(token) || TOKEN_TO_TOPIC.has(token))
  );
}

function linkTokens(list) {
  return new Set(list.filter(linkable).map(stem).filter(linkable));
}

function phraseWord(word) {
  return (
    word.length >= 4 &&
    /^[a-z]+$/.test(word) &&
    !STOPWORDS.has(word) &&
    !APP_LABELS.has(word) &&
    !isNoiseToken(word) &&
    !isOpaqueId(word)
  );
}

function wordPlaces(words) {
  const places = new Map();
  words.forEach((word, index) => {
    const key = stem(word);
    if (!places.has(key)) places.set(key, index / words.length);
  });
  return places;
}

function titlePhrases(words, siteBrand) {
  const phrases = new Map();
  const usable = (word) => phraseWord(word) && word !== siteBrand;
  for (let i = 0; i + 1 < words.length; i += 1) {
    const a = words[i];
    const b = words[i + 1];
    if (a === b || !usable(a) || !usable(b)) continue;
    const key = `${a} ${b}`;
    if (!phrases.has(key)) phrases.set(key, i / words.length);
  }
  return phrases;
}

function linkFeatures(tab) {
  const host = effectiveHost(tab);
  const hosts = siteTopic(host, tab.url) ? [] : hostTokens(host);
  const words = titleWords(tab.title);
  const tokens = linkTokens([...tokenize(tab.title), ...hosts]);
  const extra = new Set(
    [...linkTokens(pathTokens(tab.url))].filter((token) => !tokens.has(token))
  );
  return {
    id: tab.id,
    tokens,
    extra,
    all: new Set([...tokens, ...extra]),
    topics: new Set(analyzeTab(tab).topics),
    site: hasSiteSignal(host) ? siteKey(host) : "",
    places: wordPlaces(words),
    phrases: titlePhrases(words, siteKey(host).split(".")[0]),
    vector: tab.vector || null,
  };
}

function markSharedWords(feats) {
  const counts = new Map();
  for (const feat of feats) {
    for (const token of feat.all) addCount(counts, token);
  }
  for (const feat of feats) {
    feat.shared = new Set([...feat.tokens].filter((token) => counts.get(token) >= 2));
  }
  return feats;
}

function unionSize(a, b) {
  return a.size + b.size - intersectionSize(a, b);
}

function wordOverlap(a, b) {
  const shared = intersectionSize(a.all || a.tokens, b.all || b.tokens);
  if (!shared) return 0;
  if (a.shared && b.shared) {
    return Math.min(1, shared / Math.max(MIN_SHARED_VOCABULARY, unionSize(a.shared, b.shared)));
  }
  const union = unionSize(a.tokens, b.tokens) || unionSize(a.all || a.tokens, b.all || b.tokens);
  return union ? Math.min(1, shared / union) : 0;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  const shared = intersectionSize(a, b);
  return shared / (a.size + b.size - shared);
}

function cosine(a, b) {
  const left = a.vector;
  const right = b.vector;
  let dot = 0;
  for (let i = 0; i < left.length; i += 1) dot += left[i] * right[i];
  return dot;
}

let lexicalWeight = 0.05;

function similarity(a, b) {
  if (a.vector && b.vector && a.vector.length === b.vector.length) {
    const dot = cosine(a, b);
    if (!lexicalWeight) return dot;
    return Math.min(1, dot + lexicalWeight * wordOverlap(a, b));
  }
  let sim = wordOverlap(a, b);
  if (a.site && a.site === b.site) sim += SITE_BONUS;
  if (intersectionSize(a.topics, b.topics) > 0) sim += TOPIC_BONUS;
  return Math.min(1, sim);
}

function averageLinkage(feats, threshold) {
  const n = feats.length;
  const sum = [];
  for (let i = 0; i < n; i += 1) {
    sum.push(new Array(n).fill(0));
    for (let j = 0; j < i; j += 1) {
      const s = similarity(feats[i], feats[j]);
      sum[i][j] = s;
      sum[j][i] = s;
    }
  }
  const members = feats.map((f) => [f]);
  const alive = new Set(feats.map((_, i) => i));

  while (alive.size > 1) {
    let best = -1;
    let bi = -1;
    let bj = -1;
    const live = [...alive];
    for (let x = 0; x < live.length; x += 1) {
      for (let y = x + 1; y < live.length; y += 1) {
        const i = live[x];
        const j = live[y];
        const avg = sum[i][j] / (members[i].length * members[j].length);
        if (avg > best) {
          best = avg;
          bi = i;
          bj = j;
        }
      }
    }
    if (best < threshold) break;
    for (const k of alive) {
      if (k === bi || k === bj) continue;
      sum[bi][k] += sum[bj][k];
      sum[k][bi] = sum[bi][k];
    }
    members[bi].push(...members[bj]);
    alive.delete(bj);
  }
  return [...alive].map((i) => members[i]);
}

function nameCandidates(members) {
  const topicCount = new Map();
  const tokenCount = new Map();
  const tokenPlace = new Map();
  const phraseCount = new Map();
  const siteCount = new Map();
  for (const f of members) {
    for (const topic of f.topics) addCount(topicCount, topic);
    for (const token of f.tokens) {
      addCount(tokenCount, token);
      const place = f.places && f.places.has(token) ? f.places.get(token) : 1;
      tokenPlace.set(token, (tokenPlace.get(token) || 0) + place);
    }
    for (const [key, place] of f.phrases || []) {
      const seen = phraseCount.get(key) || { count: 0, place: 0 };
      seen.count += 1;
      seen.place += place;
      phraseCount.set(key, seen);
    }
    if (f.site) addCount(siteCount, f.site);
  }
  const names = [];
  const topic = [...topicCount].sort((a, b) => b[1] - a[1])[0];
  if (topic && topic[1] * 2 > members.length) names.push(topic[0]);

  const place = (token) => tokenPlace.get(token) / tokenCount.get(token);
  const words = [...tokenCount]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || place(a[0]) - place(b[0]) || b[0].length - a[0].length)
    .map(([token]) => token);
  const top = words[0];
  if (top) {
    const phrases = [...phraseCount]
      .filter(
        ([key, phrase]) =>
          phrase.count >= 2 &&
          phrase.count * 2 >= members.length &&
          key.split(" ").map(stem).includes(top)
      )
      .sort((a, b) => b[1].count - a[1].count || a[1].place / a[1].count - b[1].place / b[1].count);
    if (phrases.length) names.push(phrases[0][0].split(" ").map(titleCase).join(" "));
  }
  for (const token of words) names.push(titleCase(token));
  const site = [...siteCount].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0];
  if (site) names.push(titleCase(site[0].split(".")[0]));
  return names;
}

function nameCluster(members, taken) {
  const name = nameCandidates(members).find((candidate) => !taken.has(candidate));
  if (name) return name;
  let n = 2;
  while (taken.has(`Group ${n}`)) n += 1;
  return taken.has("Group") ? `Group ${n}` : "Group";
}

const SITE_TOPIC_NAMES = new Set(SITE_TOPICS.map((topic) => topic.name));

function clusterSharesSiteTopic(cluster) {
  if (cluster.length < 2) return false;
  for (const topic of cluster[0].topics) {
    if (!SITE_TOPIC_NAMES.has(topic)) continue;
    if (cluster.every((item) => item.topics.has(topic))) return true;
  }
  return false;
}

function clusterSharesSite(cluster) {
  if (cluster.length < 2) return false;
  const site = cluster[0].site;
  if (!site) return false;
  return cluster.every((item) => item.site === site);
}

function keepCluster(cluster) {
  if (cluster.length >= LINK_MIN_SIZE) return true;
  if (cluster.length === 2 && (clusterSharesSiteTopic(cluster) || clusterSharesSite(cluster))) {
    return true;
  }
  return false;
}

function tokensOf(members) {
  const tokens = new Set();
  for (const member of members) {
    for (const token of member.tokens) tokens.add(token);
  }
  return tokens;
}

function distinctiveToken(members) {
  const counts = new Map();
  for (const member of members) {
    const seen = new Set();
    for (const token of member.tokens) {
      if (token.length < 5 || TOPIC_NAME_TOKENS.has(token) || seen.has(token)) continue;
      seen.add(token);
      addCount(counts, token);
    }
  }
  const best = [...counts].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0];
  if (!best || best[1] < 2) return "";
  return best[0];
}

function tokenMentions(tokens, needle) {
  if (!needle || needle.length < 5) return false;
  for (const token of tokens) {
    if (token === needle || token.includes(needle)) return true;
  }
  return false;
}

function absorbSmallerGroups(groups) {
  const ranked = [...groups].sort(
    (a, b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name)
  );
  const used = new Set();
  const kept = [];
  for (let i = 0; i < ranked.length; i += 1) {
    if (used.has(i)) continue;
    const large = ranked[i];
    let largeTokens = tokensOf(large.members);
    let largeToken = distinctiveToken(large.members);
    for (let j = i + 1; j < ranked.length; j += 1) {
      if (used.has(j)) continue;
      const small = ranked[j];
      const smallTokens = tokensOf(small.members);
      const smallToken = distinctiveToken(small.members);
      if (
        tokenMentions(largeTokens, smallToken) ||
        tokenMentions(smallTokens, largeToken)
      ) {
        large.ids = unique([...large.ids, ...small.ids]);
        large.members = large.members.concat(small.members);
        largeTokens = tokensOf(large.members);
        largeToken = distinctiveToken(large.members);
        used.add(j);
      }
    }
    kept.push(large);
  }
  return kept;
}

// Synthetic sweep, confirmed on the real windows: pair F1 0.641 to 0.703, fragmentation unchanged.
const EMBED_DECENT_FLOOR = 0.76;
const EMBED_COARSE_FLOOR = 0.72;

function usesEmbeddings(feats) {
  return feats.some((feat) => feat && feat.vector && feat.vector.length);
}

function decentFloor(tabCount, embedded, embedDecent) {
  if (embedded) return embedDecent != null ? embedDecent : EMBED_DECENT_FLOOR;
  return tabCount >= 60 ? 0.1 : 0.15;
}

function coarseFloor(tabCount, embedded, embedCoarse) {
  if (embedded) return embedCoarse != null ? embedCoarse : EMBED_COARSE_FLOOR;
  if (tabCount >= 60) return 0.05;
  if (tabCount >= 30) return 0.08;
  return 0.12;
}

function memberSimilarity(aMembers, bMembers) {
  if (!aMembers.length || !bMembers.length) return 0;
  let sum = 0;
  for (const a of aMembers) {
    for (const b of bMembers) sum += similarity(a, b);
  }
  return sum / (aMembers.length * bMembers.length);
}

function limitActivityGroups(clusters, tabCount, maxGroups, embedCoarse) {
  if (maxGroups <= 0) return { kept: [], ejected: [...clusters] };
  const floor = coarseFloor(
    tabCount,
    clusters.some((members) => usesEmbeddings(members)),
    embedCoarse
  );
  const kept = clusters.filter(keepCluster);
  const ejected = clusters.filter((cluster) => !keepCluster(cluster));
  while (kept.length > maxGroups) {
    let best = -1;
    let bi = 0;
    let bj = 1;
    for (let i = 0; i < kept.length; i += 1) {
      for (let j = i + 1; j < kept.length; j += 1) {
        const score = memberSimilarity(kept[i], kept[j]);
        if (score > best) {
          best = score;
          bi = i;
          bj = j;
        }
      }
    }
    if (best >= floor && kept.length > 1) {
      kept[bi] = kept[bi].concat(kept[bj]);
      kept.splice(bj, 1);
      continue;
    }
    let smallest = 0;
    for (let i = 1; i < kept.length; i += 1) {
      if (kept[i].length < kept[smallest].length) smallest = i;
    }
    ejected.push(kept[smallest]);
    kept.splice(smallest, 1);
  }
  return { kept, ejected };
}

const NEAREST_MEMBERS = 3;

function nearestSimilarity(feat, members) {
  if (!members.length) return 0;
  const scores = members.map((member) => similarity(feat, member)).sort((a, b) => b - a);
  const top = scores.slice(0, NEAREST_MEMBERS);
  return top.reduce((sum, score) => sum + score, 0) / top.length;
}

function assignLeftovers(groups, pool, tabCount, embedDecent) {
  const embedded =
    usesEmbeddings(pool) || groups.some((group) => usesEmbeddings(group.members || []));
  const floor = decentFloor(tabCount, embedded, embedDecent);
  const misc = [];
  for (const feat of pool) {
    let best = null;
    let bestScore = 0;
    for (const group of groups) {
      const score = nearestSimilarity(feat, group.members);
      if (score > bestScore) {
        bestScore = score;
        best = group;
      }
    }
    if (best && bestScore >= floor) {
      best.members.push(feat);
      best.ids.push(feat.id);
    } else {
      misc.push(feat.id);
    }
  }
  return misc;
}

function clusterTabs(tabs, options = {}) {
  if (!tabs.length) return [];
  const previousWeight = lexicalWeight;
  if (options.lexicalWeight != null) lexicalWeight = options.lexicalWeight;
  try {
  const slots = Math.max(0, options.slots ?? MAX_ACTIVITY_GROUPS);
  const windowSize = Math.max(tabs.length, options.windowSize || 0);
  const order = new Map(tabs.map((tab, index) => [tab.id, index]));
  const byOrder = (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0);
  const feats = options.features
    ? tabs.map((tab) => options.features.get(tab.id)).filter(Boolean)
    : markSharedWords(tabs.map(linkFeatures));
  const tabById = new Map(tabs.map((tab) => [tab.id, tab]));
  const linked = averageLinkage(
    feats,
    decentFloor(windowSize, usesEmbeddings(feats), options.decentFloor)
  );
  const container = [];
  const activities = [];
  const loose = [];
  for (const members of linked) {
    if (!keepCluster(members)) {
      loose.push(members);
      continue;
    }
    const onlyContainer = members.every((feat) => {
      const type = detectType(tabById.get(feat.id));
      return type === "Chat" || type === "Gmail";
    });
    if (onlyContainer) container.push(members);
    else activities.push(members);
  }

  const taken = new Set([...RESERVED_NAMES, ...(options.taken || [])]);
  let groups = activities.map((members) => ({
    name: "",
    color: "grey",
    ids: members.map((feat) => feat.id),
    keepId: null,
    kind: "context",
    members,
  }));
  groups = absorbSmallerGroups(groups);
  loose.push(...container);
  if (groups.length > slots) {
    const limited = limitActivityGroups(
      groups.map((group) => group.members),
      windowSize,
      slots,
      options.coarseFloor
    );
    loose.push(...limited.ejected);
    groups = limited.kept.map((members) => ({
      name: "",
      color: "grey",
      ids: members.map((feat) => feat.id),
      keepId: null,
      kind: "context",
      members,
    }));
  }

  const used = new Set(groups.flatMap((group) => group.ids));
  const pool = new Map();
  for (const feat of loose.flat()) pool.set(feat.id, feat);
  for (const feat of feats) {
    if (!used.has(feat.id)) pool.set(feat.id, feat);
  }
  const miscIds = assignLeftovers(groups, [...pool.values()], windowSize, options.decentFloor);

  for (const group of groups) {
    group.name = nameCluster(group.members, taken);
    taken.add(group.name);
    group.color = colorForName(group.name);
    group.ids = unique(group.ids).sort(byOrder);
    delete group.members;
  }
  groups.sort((a, b) => b.ids.length - a.ids.length || byOrder(a.ids[0], b.ids[0]));

  if (miscIds.length) {
    groups.push({
      name: "Misc",
      color: "grey",
      ids: miscIds.sort(byOrder),
      keepId: null,
      kind: "misc",
    });
  }
  return groups;
  } finally {
    lexicalWeight = previousWeight;
  }
}

function isHugeHost(host) {
  const h = String(host || "").toLowerCase();
  if (!h) return true;
  if (h.includes("youtube.") || h.includes("youtu.be")) return true;
  if (h === "google.com" || h === "www.google.com") return true;
  if (h.includes("amazon.")) return true;
  if (h.includes("reddit.")) return true;
  if (h.includes("wikipedia.")) return true;
  if (h.includes("facebook.")) return true;
  if (h.includes("instagram.")) return true;
  if (h.includes("twitter.") || h === "x.com" || h.endsWith(".x.com")) return true;
  if (h === "github.com" || h.endsWith(".github.com")) return true;
  if (h === "linkedin.com" || h.endsWith(".linkedin.com")) return true;
  return false;
}

function detectType(tab) {
  const host = effectiveHost(tab);
  const title = String(tab.title || "").toLowerCase();
  if (host.includes("chat.google") || host === "chat.google.com") return "Chat";
  if (host.includes("mail.google") || host.includes("gmail") || /\bgmail\b/.test(title)) {
    return "Gmail";
  }
  if (
    host.includes("docs.google") ||
    host.includes("sheets.google") ||
    host.includes("slides.google") ||
    host.includes("drive.google") ||
    title.includes("google docs") ||
    title.includes("google sheets") ||
    title.includes("google slides") ||
    title.includes("google drive")
  ) {
    return "Docs";
  }
  if (host.includes("youtube.") || host.endsWith("youtube.com") || host.includes("youtu.be")) {
    return "YouTube";
  }
  return "";
}

function unusedTabs(tabs, groups) {
  const used = new Set(groups.flatMap((group) => group.ids));
  return tabs.filter((tab) => !used.has(tab.id));
}

function typeAndMiscGroups(tabs) {
  if (!tabs.length) return [];
  const order = new Map(tabs.map((tab, index) => [tab.id, index]));
  const byType = new Map();
  const rest = [];
  for (const tab of tabs) {
    const type = detectType(tab);
    if (!type) {
      rest.push(tab);
      continue;
    }
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push(tab);
  }

  const groups = [];
  for (const [name, typed] of byType) {
    if (typed.length >= TYPE_MIN_SIZE) {
      const ids = typed
        .map((tab) => tab.id)
        .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      groups.push({
        name,
        color: colorForName(name),
        ids,
        keepId: null,
        kind: "type",
      });
    } else {
      rest.push(...typed);
    }
  }

  if (rest.length) {
    const ids = rest
      .map((tab) => tab.id)
      .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    groups.push({
      name: "Misc",
      color: "grey",
      ids,
      keepId: null,
      kind: "misc",
    });
  }
  return groups;
}

function withTypeAndMisc(tabs, groups) {
  groups.push(...typeAndMiscGroups(unusedTabs(tabs, groups)));
  return groups;
}

function titleSortKey(tab) {
  return String(tab.title || "").toLowerCase();
}

function clusterBlockByTitle(tabs) {
  const items = tabs.map((tab, index) => ({
    tab,
    index,
    tokens: tokenize(tab.title).filter((token) => !isNumeric(token)),
  }));
  const assigned = new Set();
  const usedTokens = new Set();
  const ordered = [];

  while (true) {
    let bestToken = null;
    let bestItems = [];
    const remaining = items.filter((item) => !assigned.has(item.tab.id));
    const tokenCover = new Map();
    for (const item of remaining) {
      for (const token of unique(item.tokens)) {
        if (!tokenCover.has(token)) tokenCover.set(token, []);
        tokenCover.get(token).push(item);
      }
    }
    for (const [token, cover] of tokenCover) {
      if (usedTokens.has(token) || cover.length < 2) continue;
      const better =
        cover.length > bestItems.length ||
        (cover.length === bestItems.length &&
          bestToken &&
          (token.length > bestToken.length ||
            (token.length === bestToken.length && token < bestToken)));
      const first = !bestToken && cover.length >= 2;
      if (first || better) {
        bestToken = token;
        bestItems = cover;
      }
    }
    if (!bestToken) break;
    usedTokens.add(bestToken);
    bestItems.sort(
      (a, b) =>
        titleSortKey(a.tab).localeCompare(titleSortKey(b.tab)) || a.index - b.index
    );
    for (const item of bestItems) {
      assigned.add(item.tab.id);
      ordered.push(item.tab.id);
    }
  }

  const rest = items.filter((item) => !assigned.has(item.tab.id));
  rest.sort(
    (a, b) =>
      titleSortKey(a.tab).localeCompare(titleSortKey(b.tab)) || a.index - b.index
  );
  for (const item of rest) ordered.push(item.tab.id);
  return ordered;
}

function orderTabsForViewing(tabs) {
  if (!tabs || !tabs.length) return [];
  if (tabs.length === 1) return [tabs[0].id];

  const byType = new Map();
  tabs.forEach((tab, index) => {
    const type = detectType(tab) || "";
    if (!byType.has(type)) {
      byType.set(type, { tabs: [], firstIndex: index });
    }
    byType.get(type).tabs.push(tab);
  });

  const blocks = [...byType.values()].sort((a, b) => {
    const size = b.tabs.length - a.tabs.length;
    if (size) return size;
    return a.firstIndex - b.firstIndex;
  });

  const ids = [];
  for (const block of blocks) ids.push(...clusterBlockByTitle(block.tabs));
  return ids;
}

function intersectionSize(a, b) {
  let n = 0;
  const smaller = a.size <= b.size ? a : b;
  const larger = a.size <= b.size ? b : a;
  for (const value of smaller) {
    if (larger.has(value)) n += 1;
  }
  return n;
}

function mergeIntoExisting(existing, ungrouped, options = {}) {
  const allTabs = [...existing.flatMap((group) => group.tabs), ...ungrouped];
  const windowSize = allTabs.length;
  const features = new Map(
    markSharedWords(allTabs.map(linkFeatures)).map((feat) => [feat.id, feat])
  );
  const isMisc = (group) => baseName(group.name) === "Misc";
  const misc = existing.find(isMisc);
  const activities = existing.filter((group) => !isMisc(group));

  const targets = activities.map((group) => ({
    keepId: group.keepId,
    name: baseName(group.name) || group.name,
    color: group.color || colorForName(baseName(group.name) || "Group"),
    ids: [],
    kind: "context",
    members: group.tabs.map((tab) => features.get(tab.id)),
  }));

  let rest = ungrouped;
  if (options.joinExisting && targets.length) {
    const pool = ungrouped.map((tab) => features.get(tab.id));
    const stay = new Set(assignLeftovers(targets, pool, windowSize));
    rest = ungrouped.filter((tab) => stay.has(tab.id));
  }

  const groups = targets
    .filter((group) => group.ids.length)
    .map(({ members, ...group }) => ({ ...group, ids: unique(group.ids) }));
  const fresh = clusterTabs(rest, {
    slots: MAX_ACTIVITY_GROUPS - activities.length,
    windowSize,
    features,
    taken: targets.map((group) => group.name),
  });
  for (const group of fresh) {
    if (group.kind === "misc" && misc) {
      group.keepId = misc.keepId;
      group.color = misc.color || group.color;
    }
    groups.push(group);
  }
  return groups;
}

if (typeof globalThis !== "undefined") {
  globalThis.clusterTabs = clusterTabs;
  globalThis.mergeIntoExisting = mergeIntoExisting;
  globalThis.orderTabsForViewing = orderTabsForViewing;
  globalThis.tokenize = tokenize;
  globalThis.learnPersonalWords = learnPersonalWords;
  globalThis.setPersonalWords = setPersonalWords;
}
