// Arik TV PWA
//
// Kategori -> kanal listesi akisi MainActivity ile ayni:
//   "Kategoriler" ekraninda kategori kutulari, kategori secilince kanal listesi.
// Oynatma:
//   1) Sayfa icinde dene (Safari yerlesik HLS / hls.js)
//   2) Olmazsa harici oynaticiya devret; kanalin referer/userAgent basliklari
//      harici oynaticiya parametre olarak verilir.

const WORKER_BASE = "https://arik-tv-resolver.umtark3.workers.dev";
const CATALOG_URL = "remote_sources.json";

// Kendi yayin listemizdeki baslik zorunlu sunucular
const HEADER_HOSTS = /daioncdn|dizifilmbox|sprbox|ecanlitvizle|trt\.com\.tr|cloudflare|ciner|tabii/i;

// Kategori kutularinin simgeleri (Android'de drawable; burada emoji ile esdeger)
const CATEGORY_ICON = {
  "Tümü": "▦", "Tumü": "▦", "Türk Kanalları": "📺", "Spor": "🏆",
  "Derbiler": "⚽", "Sinema": "🍿", "Belgesel": "🎞", "Ulusal": "🌐",
  "Haber": "📰", "Çocuk": "🧸", "Dini": "🕌", "Müzik": "🎵", "Music": "🎵",
  "Genel": "📡", "General": "📡", "Yerli Diziler": "🎭", "Yerli Filmler": "🎬",
  "Yabancı Diziler": "🎥", "Azerbaycan": "🇦🇿"
};
const ALL_CATEGORY = "Tümü";

let CHANNELS = [];
let CATEGORY_COUNTS = new Map();
let activeCategory = ALL_CATEGORY;
let query = "";
let current = null;
let hls = null;

const $ = id => document.getElementById(id);

// ---------- veri ----------

function absoluteUrl(url) {
  if (!url) return "";
  if (/^https?:/i.test(url)) return url;
  return new URL(url, location.href).toString();
}

function normalize(item) {
  const name = (item.name || item.title || item.channelName || "").trim();
  const url = (item.url || item.streamUrl || item.link || item.chUrl || "").trim();
  if (!name || !url) return null;
  return {
    name, url: absoluteUrl(url),
    group: (item.group || item.category || "Genel").trim(),
    country: (item.country || "TR").trim(),
    logo: (item.logo || item.tvgLogo || "").trim(),
    referer: (item.referer || item.referrer || "").trim(),
    userAgent: (item.userAgent || "").trim(),
    xRequestedWith: (item.xRequestedWith || item["x-requested-with"] || "").trim(),
    backupUrls: Array.isArray(item.backupUrls) ? item.backupUrls.filter(Boolean) : []
  };
}

function ingest(list, out, seen) {
  for (const raw of list) {
    const ch = normalize(raw);
    if (!ch) continue;
    const key = ch.name.toLowerCase() + "|" + ch.url;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ch);
  }
}

function parseM3u(text, turkeyOnly) {
  const out = [];
  let name = "", logo = "", group = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF")) {
      const i = line.indexOf(",");
      name = i >= 0 ? line.slice(i + 1).trim() : "";
      const l = /tvg-logo="([^"]*)"/i.exec(line);
      const g = /group-title="([^"]*)"/i.exec(line);
      logo = l ? l[1] : ""; group = g ? g[1] : "";
    } else if (!line.startsWith("#")) {
      if (name && /^https?:/i.test(line)) {
        const tr = /\b(tr|tur|turk)\b/i.test(group) || /\btr\b/i.test(name);
        if (!turkeyOnly || tr) out.push({ name, url: line, group: group || "Genel", logo });
      }
      name = logo = group = "";
    }
  }
  return out;
}

async function fetchText(url) {
  try {
    const direct = await fetch(url, { referrerPolicy: "no-referrer" });
    if (direct.ok) return await direct.text();
  } catch (_) { /* CORS: Worker */ }
  const proxied = await fetch(`${WORKER_BASE}/?url=${encodeURIComponent(url)}`);
  if (!proxied.ok) throw new Error("Kaynak alinamadi");
  return await proxied.text();
}

async function loadCatalogue() {
  const out = [], seen = new Set();
  try {
    const parsed = JSON.parse(await fetchText(CATALOG_URL));
    if (Array.isArray(parsed.streams)) ingest(parsed.streams, out, seen);
    if (Array.isArray(parsed.sources)) {
      for (const src of parsed.sources) {
        if (/your-project|your-bucket/i.test(src)) continue;
        try {
          const json = JSON.parse(await fetchText(src));
          const rows = Array.isArray(json) ? json
            : (json.channels || json.items || json.data || json.list || json.results || []);
          ingest(rows, out, seen);
        } catch (_) {}
      }
    }
  } catch (_) {}

  const M3U = [
    "https://iptv-org.github.io/iptv/countries/tr.m3u",
    "https://iptv-org.github.io/iptv/languages/tur.m3u"
  ];
  for (const src of M3U) {
    try { ingest(parseM3u(await fetchText(src), true), out, seen); } catch (_) {}
  }

  out.sort((a, b) => a.name.localeCompare(b, "tr"));
  return out;
}

// ---------- kategori ekrani ----------

function buildCategoryCounts() {
  CATEGORY_COUNTS = new Map();
  for (const ch of CHANNELS) CATEGORY_COUNTS.set(ch.group, (CATEGORY_COUNTS.get(ch.group) || 0) + 1);
}

function renderCategories() {
  const box = $("cats");
  box.innerHTML = "";
  $("list").innerHTML = "";
  $("msg").textContent = "";

  const total = CHANNELS.length;
  $("statusline").textContent = `${CATEGORY_COUNTS.size} kategori · Bir kategori seçin`;

  const tiles = [[ALL_CATEGORY, total],
    ...[...CATEGORY_COUNTS.entries()].sort((a, b) => a[0].localeCompare(b[0], "tr"))];

  for (const [name, count] of tiles) {
    const button = document.createElement("button");
    button.type = "button";
    button.innerHTML =
      `<span class="emj">${CATEGORY_ICON[name] || "📺"}</span>` +
      `<span class="nm"></span>` +
      `<span class="cnt">${count} içerik</span>`;
    button.querySelector(".nm").textContent = name;
    button.onclick = () => openCategory(name);
    box.appendChild(button);
  }
}

// ---------- kanal ekrani ----------

function renderChannels() {
  const needle = query.trim().toLowerCase();
  const rows = CHANNELS.filter(ch =>
    (activeCategory === ALL_CATEGORY || ch.group === activeCategory) &&
    (!needle || ch.name.toLowerCase().includes(needle))
  );

  const list = $("list");
  list.innerHTML = "";
  $("statusline").textContent = `${rows.length} kanal`;
  $("msg").textContent = rows.length ? "" : "Sonuç yok";

  for (const ch of rows) {
    const li = document.createElement("li");

    if (ch.logo) {
      const img = document.createElement("img");
      img.src = ch.logo; img.alt = ""; img.loading = "lazy";
      img.onerror = () => img.replaceWith(placeholderTile());
      li.appendChild(img);
    } else {
      li.appendChild(placeholderTile());
    }

    const meta = document.createElement("div");
    meta.className = "meta";
    const nm = document.createElement("div");
    nm.className = "nm"; nm.textContent = ch.name;
    const grp = document.createElement("div");
    grp.className = "grp";
    grp.textContent = ch.group === "Genel" ? ch.group : `Türk Kanalları · ${ch.group}`;
    meta.append(nm, grp);

    const chev = document.createElement("span");
    chev.className = "chev"; chev.textContent = "›";

    li.append(meta, chev);
    li.onclick = () => openChannel(ch);
    list.appendChild(li);
  }
}

function placeholderTile() {
  const div = document.createElement("div");
  div.className = "ph";
  div.textContent = "📺";
  return div;
}

function openCategory(name) {
  activeCategory = name;
  query = "";
  $("q").value = "";
  $("cats").innerHTML = "";
  $("btnBack").classList.add("on");
  $("sectionTitle").textContent = name;
  renderChannels();
  $("list").scrollIntoView({ block: "start" });
  document.querySelector(".scroll").scrollTop = 0;
}

function backToCategories() {
  activeCategory = ALL_CATEGORY;
  $("btnBack").classList.remove("on");
  $("sectionTitle").textContent = "Kategoriler";
  $("q").value = "";
  query = "";
  renderCategories();
  document.querySelector(".scroll").scrollTop = 0;
}

// ---------- oynatma ----------

function needsHeaders(ch) {
  return Boolean(ch.referer || ch.userAgent || ch.xRequestedWith) || HEADER_HOSTS.test(ch.url);
}

/** Cihaza uygun seçenekler; oynatıcı kuruluysa ilk tutan açılır. */
function externalLinks(ch) {
  const u = ch.url;
  const wrap = u.replace(/#/g, "%23").replace(/;/g, "%3B");
  const out = [];

  // Android: intent semasi (VLC, sonra MX Player, sonra varsayilan oynatici)
  out.push({ label: "VLC ile aç", href: `intent:${wrap}#Intent;action=android.intent.action.VIEW;type=video/*;package=org.videolan.vlc;end` });
  out.push({ label: "MX Player ile aç", href: `intent:${wrap}#Intent;action=android.intent.action.VIEW;type=video/*;package=com.mxtech.videoplayer.ad;end` });
  out.push({ label: "Cihazdaki oynatıcıda aç", href: `intent:${wrap}#Intent;action=android.intent.action.VIEW;type=video/*;end` });
  // iOS / masaustu
  out.push({ label: "VLC ile aç (iOS)", href: `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(u)}` });
  out.push({ label: "Bağlantıyı aç", href: u });
  return out;
}

function openChannel(ch) {
  current = ch;
  $("ptitle").textContent = ch.name;
  $("player").classList.add("on");
  stopPlayback();
  $("delegate").style.display = "none";

  if (/\.mpd(\?|$)/i.test(ch.url)) {
    delegate(ch, "MPD (DASH) akışı tarayıcıda oynatılamaz.");
    return;
  }
  if (needsHeaders(ch)) {
    delegate(ch, "Bu kanal referer/user-agent başlığı istiyor. Tarayıcı bu başlıkları gönderemez; oynatıcıya devredelim.");
    return;
  }
  play(ch);
}

function play(ch) {
  const video = $("video");
  const nativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";

  if (nativeHls) {
    video.src = ch.url;
    video.play().catch(() => delegate(ch, "Akış açılamadı."));
    return;
  }
  if (typeof Hls !== "undefined" && Hls.isSupported()) {
    hls = new Hls({ enableWorker: true });
    hls.loadSource(ch.url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
    hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) delegate(ch, "Akış hatası."); });
    return;
  }
  video.src = ch.url;
  video.play().catch(() => delegate(ch, "Akış açılamadı."));
}

function delegate(ch, message) {
  stopPlayback();
  const box = $("delegate");
  box.innerHTML = "";
  const p = document.createElement("p");
  p.textContent = message;
  box.appendChild(p);

  for (const l of externalLinks(ch)) {
    const a = document.createElement("a");
    a.textContent = l.label;
    a.href = l.href;
    if (!/^(intent|vlc)/i.test(l.href)) { a.target = "_blank"; a.rel = "noopener"; }
    box.appendChild(a);
  }
  const s = document.createElement("small");
  s.textContent = "Oynatıcı kurulu değilse kurup tekrar dene. Bağlantı cihazdaki oynatıcıyı açar ve başlıkları o gönderir.";
  box.appendChild(s);
  box.style.display = "flex";
}

function stopPlayback() {
  if (hls) { hls.destroy(); hls = null; }
  const v = $("video");
  v.pause(); v.removeAttribute("src"); v.load();
}

// ---------- olaylar ----------

$("close").onclick = () => {
  stopPlayback();
  $("player").classList.remove("on");
  $("delegate").style.display = "none";
};

$("btnBack").onclick = backToCategories;

$("q").addEventListener("input", e => {
  query = e.target.value;
  if (activeCategory === ALL_CATEGORY && !$("list").children.length) {
    $("cats").innerHTML = "";
    $("msg").textContent = "";
  }
  renderChannels();
  $("cats").innerHTML = "";
});

$("btnClear").onclick = () => { $("q").value = ""; query = ""; renderChannels(); };

$("btnPause").onclick = () => {
  const v = $("video");
  if (v.paused) v.play().catch(() => {}); else v.pause();
};

$("btnReconnect").onclick = () => { if (current) openChannel(current); };

$("btnPrev").onclick = () => stepChannel(-1);
$("btnNext").onclick = () => stepChannel(1);

function stepChannel(delta) {
  const rows = CHANNELS.filter(ch => activeCategory === ALL_CATEGORY || ch.group === activeCategory);
  const i = rows.findIndex(c => c.url === current?.url);
  if (i < 0 || !rows.length) return;
  const next = rows[(i + delta + rows.length) % rows.length];
  openChannel(next);
}

// ---------- basla ----------

(async () => {
  $("msg").textContent = "Kanallar yükleniyor…";
  CHANNELS = await loadCatalogue();
  buildCategoryCounts();
  $("msg").textContent = "";
  $("libraryFooter", "");
  renderCategories();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
