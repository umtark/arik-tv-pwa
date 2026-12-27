// Arik TV PWA - app.js
//
// Veri kaynaklari RemoteChannelLoader.kt ile ayni sekilde okunur:
//   - kendi yayin listesi (bu dosyaya gomulu, remote_sources.json'dan uretildi)
//   - acik M3U listeleri (iptv-org)
//   - istege bagli: Worker uzerinden imzali kaynaklar
//
// CORS'a takilan adresler WORKER_BASE uzerinden gecer.

const WORKER_BASE = "https://arik-tv-resolver.umtark3.workers.dev";
const CATALOG_URL = "remote_sources.json"; // public/ klasorune koyacaksin

let CHANNELS = [];
let CATEGORIES = [];
let activeCategory = "Tumu";
let query = "";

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

// M3U metnini ayristirir (RemoteChannelLoader.parseM3u davranisi)
function parseM3u(text, turkeyOnly) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let pendingName = "", pendingLogo = "", pendingGroup = "";
  for (const raw of lines) {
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
  // Once dogrudan dene; CORS'a takilirsa Worker uzerinden gec.
  try {
    const direct = await fetch(url, { referrerPolicy: "no-referrer" });
    if (direct.ok) return await direct.text();
  } catch (_) { /* CORS veya ag hatasi: Worker'a dus */ }
  const proxied = await fetch(`${WORKER_BASE}/?url=${encodeURIComponent(url)}`);
  if (!proxied.ok) throw new Error("Kaynak alinamadi: " + url);
  return await proxied.text();
}

// ---------- veri yukleme ----------

async function loadCatalogue() {
  const out = [];
  const seen = new Set();

  // 1) Kendi yayin listemiz
  try {
    const own = await fetchText(CATALOG_URL);
    const parsed = JSON.parse(own);
    if (Array.isArray(parsed.streams)) ingest(parsed.streams, out, seen);
    if (Array.isArray(parsed.sources)) {
      for (const src of parsed.sources) {
        if (/your-project|your-bucket/i.test(src)) continue; // sablon adresleri atla
        try {
          const text = await fetchText(src);
          const json = JSON.parse(text);
          const rows = Array.isArray(json) ? json
            : (json.channels || json.items || json.data || json.list || json.results || []);
          ingest(rows, out, seen);
        } catch (_) { /* tek kaynak dusse de devam */ }
      }
    }
  } catch (_) { /* kendi liste yoksa M3U'lara dus */ }

  // 2) Acik M3U listeleri (yalnizca Turkiye)
  const M3U_SOURCES = [
    "https://iptv-org.github.io/iptv/countries/tr.m3u",
    "https://iptv-org.github.io/iptv/languages/tur.m3u"
  ];
  for (const src of M3U_SOURCES) {
    try {
      const text = await fetchText(src);
      ingest(parseM3u(text, true), out, seen);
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
    button.onclick = () => {
      activeCategory = cat;
      renderCategories();
      renderList();
    };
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
    li.onclick = () => play(ch);
    list.appendChild(li);
  }
}

// ---------- oynatma ----------

let hls = null;

function play(channel) {
  const video = $("video");
  $("title").textContent = channel.name;
  $("player").classList.add("on");
  document.body.style.overflow = "hidden";

  const isDash = /\.mpd(\?|$)/i.test(channel.url);
  const canNativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";

  stopPlayback();

  if (isDash) {
    // MPD akislari tarayicida desteklenmiyor; kullaniciya bildir.
    $("title").textContent = channel.name + " (MPD tarayicida oynatilamaz)";
    return;
  }

  if (canNativeHls) {
    // iOS Safari HLS'i kendi oynatir
    video.src = channel.url;
    video.play().catch(() => {});
  } else if (typeof Hls !== "undefined" && Hls.isSupported()) {
    hls = new Hls({ enableWorker: true, lowLatencyMode: false });
    hls.loadSource(channel.url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) $("title").textContent = channel.name + " (akis hatasi)";
    });
  } else {
    video.src = channel.url;
    video.play().catch(() => {});
  }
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
  document.body.style.overflow = "";
};

$("q").addEventListener("input", event => {
  query = event.target.value;
  renderList();
});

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
