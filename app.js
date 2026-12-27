// Arik TV PWA - app.js
//
// Veri kaynaklari RemoteChannelLoader.kt ile ayni sekilde okunur.
// Oynatma stratejisi:
//   1) Sayfa icinde dene (hls.js / Safari yerlesik HLS)
//   2) Acilmazsa harici oynaticiya devret (VLC, MX Player, sistem oynaticisi)
//      Harici oynatici referer/userAgent basliklarini gonderebilir; tarayici gonderemez.

const WORKER_BASE = "https://arik-tv-resolver.umtark3.workers.dev";
const CATALOG_URL = "remote_sources.json";

// Kanalin kendi basliklari varsa harici oynaticiya devretmek gerekir.
const HEADER_BOUND_HINT = /daioncdn|dizifilmbox|sprbox|ecanlitvizle|cloudflare|trt\.com\.tr/i;

let CHANNELS = [];
let CATEGORIES = [];
let activeCategory = "Tumu";
let query = "";
let current = null;

const $ = id => document.getElementById(id);

// ---------- yardimcilar ----------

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
    name,
    url: absoluteUrl(url),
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
  let pendingName = "", pendingLogo = "", pendingGroup = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF")) {
      const commaIndex = line.indexOf(",");
      pendingName = commaIndex >= 0 ? line.slice(commaIndex + 1).trim() : "";
      const logoMatch = /tvg-logo="([^"]*)"/i.exec(line);
      const groupMatch = /group-title="([^"]*)"/i.exec(line);
      pendingLogo = logoMatch ? logoMatch[1] : "";
      pendingGroup = groupMatch ? groupMatch[1] : "";
    } else if (!line.startsWith("#")) {
      if (pendingName && /^https?:/i.test(line)) {
        const isTr = /\b(tr|tur|turk|türk)\b/i.test(pendingGroup) || /\btr\b/i.test(pendingName);
        if (!turkeyOnly || isTr) {
          out.push({ name: pendingName, url: line, group: pendingGroup || "Genel", logo: pendingLogo });
        }
      }
      pendingName = pendingLogo = pendingGroup = "";
    }
  }
  return out;
}

async function fetchText(url) {
  try {
    const direct = await fetch(url, { referrerPolicy: "no-referrer" });
    if (direct.ok) return await direct.text();
  } catch (_) { /* CORS: Worker'a dus */ }
  const proxied = await fetch(`${WORKER_BASE}/?url=${encodeURIComponent(url)}`);
  if (!proxied.ok) throw new Error("Kaynak alinamadi: " + url);
  return await proxied.text();
}

// ---------- veri yukleme ----------

async function loadCatalogue() {
  const out = [];
  const seen = new Set();

  try {
    const own = await fetchText(CATALOG_URL);
    const parsed = JSON.parse(own);
    if (Array.isArray(parsed.streams)) ingest(parsed.streams, out, seen);
    if (Array.isArray(parsed.sources)) {
      for (const src of parsed.sources) {
        if (/your-project|your-bucket/i.test(src)) continue;
        try {
          const json = JSON.parse(await fetchText(src));
          const rows = Array.isArray(json) ? json
            : (json.channels || json.items || json.data || json.list || json.results || []);
          ingest(rows, out, seen);
        } catch (_) { /* tek kaynak dusse de devam */ }
      }
    }
  } catch (_) { /* kendi liste yoksa M3U'lara dus */ }

  const M3U_SOURCES = [
    "https://iptv-org.github.io/iptv/countries/tr.m3u",
    "https://iptv-org.github.io/iptv/languages/tur.m3u"
  ];
  for (const src of M3U_SOURCES) {
    try {
      ingest(parseM3u(await fetchText(src), true), out, seen);
    } catch (_) { /* kaynak dusse de devam */ }
  }

  out.sort((a, b) => a.name.localeCompare(b.name, "tr"));
  return out;
}

// ---------- arayuz ----------

function renderCategories() {
  const counts = new Map();
  for (const ch of CHANNELS) counts.set(ch.group, (counts.get(ch.group) || 0) + 1);
  CATEGORIES = ["Tumu", ...[...counts.keys()].sort((a, b) => a.localeCompare(b, "tr"))];

  const nav = $("cats");
  nav.innerHTML = "";
  for (const cat of CATEGORIES) {
    const button = document.createElement("button");
    button.textContent = cat === "Tumu" ? `Tumu (${CHANNELS.length})` : `${cat} (${counts.get(cat)})`;
    button.className = cat === activeCategory ? "on" : "";
    button.onclick = () => { activeCategory = cat; renderCategories(); renderList(); };
    nav.appendChild(button);
  }
}

function renderList() {
  const needle = query.trim().toLowerCase();
  const rows = CHANNELS.filter(ch =>
    (activeCategory === "Tumu" || ch.group === activeCategory) &&
    (!needle || ch.name.toLowerCase().includes(needle))
  );

  const list = $("list");
  list.innerHTML = "";
  $("status").textContent = rows.length ? "" : "Sonuc yok";

  for (const ch of rows) {
    const li = document.createElement("li");
    if (ch.logo) {
      const img = document.createElement("img");
      img.src = ch.logo;
      img.alt = "";
      img.loading = "lazy";
      img.onerror = () => img.remove();
      li.appendChild(img);
    }
    const span = document.createElement("span");
    span.textContent = ch.name;
    li.appendChild(span);
    li.onclick = () => openChannel(ch);
    list.appendChild(li);
  }
}

// ---------- harici oynaticiya devretme ----------

/** Kanalin kendi basliklari var mi? Varsa tarayici acamaz, oynatici gerekir. */
function needsHeaders(ch) {
  return Boolean(ch.referer || ch.userAgent || ch.xRequestedWith) || HEADER_BOUND_HINT.test(ch.url);
}

/** Cihaza gore oynatici semalari. Ilk tutan acilir. */
function externalPlayerLinks(ch) {
  const url = ch.url;
  const name = encodeURIComponent(ch.name);
  const ref = ch.referer ? `&referer=${encodeURIComponent(ch.referer)}` : "";
  const ua = ch.userAgent ? `&userAgent=${encodeURIComponent(ch.userAgent)}` : "";
  const xrw = ch.xRequestedWith ? `&xRequestedWith=${encodeURIComponent(ch.xRequestedWith)}` : "";

  const out = [];
  // Android: niyet ile VLC, sonra MX Player
  out.push({ label: "VLC ile ac", href: `intent:${url}#Intent;type=video/*;S.browser_fallback_url=${encodeURIComponent(url)};package=org.videolan.vlc;end` });
  out.push({ label: "MX Player ile ac", href: `intent:${url}#Intent;type=video/*;package=com.mxtech.videoplayer.ad;end` });
  // iOS / masaustu: vlc semasi, sonra duz adres
  out.push({ label: "VLC ile ac (iOS/masaustu)", href: `vlc://${url}` });
  out.push({ label: "Baska oynaticida ac", href: url });
  return out;
}

function openChannel(ch) {
  current = ch;
  $("title").textContent = ch.name;
  $("player").classList.add("on");
  document.body.style.overflow = "hidden";
  stopPlayback();

  if (needsHeaders(ch)) {
    // Tarayici referer/userAgent gonderemez: dogrudan devretme ekranini goster.
    showDelegate(ch, "Bu kanal icin oynatici gerekiyor");
    return;
  }

  $("delegate").style.display = "none";

  const video = $("video");
  const isDash = /\.mpd(\?|$)/i.test(ch.url);
  if (isDash) {
    showDelegate(ch, "MPD akis tarayicida oynatilamaz");
    return;
  }

  startPlayback(ch, video);
}

let hls = null;

function startPlayback(ch, video) {
  const canNativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";

  if (canNativeHls) {
    video.src = ch.url;
    video.play().catch(() => showDelegate(ch, "Akis acilamadi"));
    return;
  }
  if (typeof Hls !== "undefined" && Hls.isSupported()) {
    hls = new Hls({ enableWorker: true, lowLatencyMode: false });
    hls.loadSource(ch.url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) showDelegate(ch, "Akis hatasi");
    });
    return;
  }
  video.src = ch.url;
  video.play().catch(() => showDelegate(ch, "Akis acilamadi"));
}

function showDelegate(ch, message) {
  stopPlayback();
  const box = $("delegate");
  box.innerHTML = "";
  const note = document.createElement("p");
  note.textContent = message;
  box.appendChild(note);

  for (const link of externalPlayerLinks(ch)) {
    const a = document.createElement("a");
    a.textContent = link.label;
    a.href = link.href;
    if (!/^intent:|^vlc:/i.test(link.href)) { a.target = "_blank"; a.rel = "noopener"; }
    box.appendChild(a);
  }

  const hint = document.createElement("small");
  hint.textContent = "Oynatici kurulu degilse kurduktan sonra tekrar dene. Cihazda bir oynatici varsa baglanti onu acar.";
  box.appendChild(hint);
  box.style.display = "flex";
}

function stopPlayback() {
  if (hls) { hls.destroy(); hls = null; }
  const video = $("video");
  video.pause();
  video.removeAttribute("src");
  video.load();
}

$("close").onclick = () => {
  stopPlayback();
  $("player").classList.remove("on");
  $("delegate").style.display = "none";
  document.body.style.overflow = "";
};

$("q").addEventListener("input", event => { query = event.target.value; renderList(); });

// ---------- baslat ----------

(async () => {
  $("status").textContent = "Kanallar yukleniyor…";
  CHANNELS = await loadCatalogue();
  $("status").textContent = "";
  renderCategories();
  renderList();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();
