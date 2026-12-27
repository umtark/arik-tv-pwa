// ARİK TV PWA
//
// Metinler res/values/strings.xml ile birebir ayni:
//   library_title, btn_mirror, search_hint, category_all, loading_channels,
//   player_channel_count, no_search_results, playback_failed, source_pending,
//   playback_unavailable, back_to_channels, reload_stream, library_footer ...
//
// Akis: kategori kutulari -> kanal listesi -> oynatici.

const WORKER_BASE = "https://arik-tv-resolver.umtark3.workers.dev";
const CATALOG_URL = "remote_sources.json";

// strings.xml degerleri
const S = {
  libraryTitle: "ARİK TV",
  btnMirror: "Ekran Yansıt",
  btnSettings: "Ayarlar",
  all: "Tümü",
  searchHint: "Kanal, dizi veya film ara",
  loadingChannels: "Kanal listesi yükleniyor…",
  loadingStream: "Yayın yükleniyor…",
  noSearchResults: "Bu filtreye uygun kayıt bulunamadı.",
  noChannel: "Kanal listesi boş veya okunamadı.",
  playbackFailed: "Bu kaynağın yayını açılamadı. Tekrar deneyebilirsiniz.",
  playbackUnavailable: "Yayın sağlayıcısından çalışan bağlantı alınamadı. Yeni bağlantı veya erişilebilir yedek gerekiyor.",
  sourcePending: "Yayın bağlantısı bekleniyor",
  sourceNotResolved: "Bu kaydın yayın bağlantısı henüz çözülmedi veya süresi doldu.",
  back: "‹ Geri",
  backToChannels: "Kanal listesine dön",
  reloadStream: "Yayını yeniden yükle",
  playerChannels: "Kanallar",
  channelCount: n => `${n} kanal`,
  contentCount: n => `${n} içerik`,
  categoryCount: (a, b) => `${a} kategori · ${b}`,
  selectCategory: "Bir kategori seçin",
  moveHint: "Kategori değiştirmek için kanala uzun basın.",
  footer: () => `© Ümit Arik 2024 - ${new Date().getFullYear()}`
};

const HEADER_HOSTS = /daioncdn|dizifilmbox|sprbox|ecanlitvizle|trt\.com\.tr|cloudflare|ciner|tabii/i;

// category_* degerleriyle eslesen simgeler (Android'de drawable, burada emoji)
const CATEGORY_ICON = {
  "Tümü":"▦","Türk Kanalları":"📺","Haber":"📰","Spor":"🏆","Film":"🎬",
  "Sinema":"🍿","Netflix":"🎞","Çocuk":"🧸","Müzik":"🎵","Belgesel":"🎥",
  "Dini":"🕌","Derbiler":"⚽","Ulusal":"🌐","Yerli Diziler":"🎭",
  "Yerli Filmler":"🎬","Yabancı Diziler":"🎥","Azerbaycan":"🇦🇿",
  "Genel":"📡","General":"📡","Music":"🎵"
};

let CHANNELS = [];
let COUNTS = new Map();
let activeCategory = S.all;
let query = "";
let current = null;
let hls = null;
let lastFocused = null;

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
  if (!proxied.ok) throw new Error("kaynak alinamadi");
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

// ---------- kategori ekranı ----------

function buildCounts() {
  COUNTS = new Map();
  for (const ch of CHANNELS) COUNTS.set(ch.group, (COUNTS.get(ch.group) || 0) + 1);
}

function renderCategories() {
  const box = $("cats");
  box.innerHTML = "";
  $("list").innerHTML = "";
  $("msg").textContent = "";
  $("btnBack").classList.remove("on");

  $("statusline").textContent = S.categoryCount(COUNTS.size, S.selectCategory);

  const tiles = [[S.all, CHANNELS.length],
    ...[...COUNTS.entries()].sort((a, b) => a[0].localeCompare(b[0], "tr"))];

  for (const [name, count] of tiles) {
    const b = document.createElement("button");
    b.type = "button";
    b.innerHTML = `<span class="emj">${CATEGORY_ICON[name] || "📺"}</span>` +
                  `<span class="nm"></span>` +
                  `<span class="cnt">${S.contentCount(count)}</span>`;
    b.querySelector(".nm").textContent = name;
    b.onclick = () => openCategory(name);
    box.appendChild(b);
  }
}

// ---------- kanal listesi ----------

function renderChannels() {
  const needle = query.trim().toLowerCase();
  const rows = CHANNELS.filter(ch =>
    (activeCategory === S.all || ch.group === activeCategory) &&
    (!needle || ch.name.toLowerCase().includes(needle))
  );

  const list = $("list");
  list.innerHTML = "";
  $("statusline").textContent = S.channelCount(rows.length);
  $("msg").textContent = rows.length ? "" : S.noSearchResults;

  for (const ch of rows) {
    const li = document.createElement("li");
    li.tabIndex = 0;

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
  const d = document.createElement("div");
  d.className = "ph"; d.textContent = "📺";
  return d;
}

function openCategory(name) {
  activeCategory = name;
  query = ""; $("q").value = "";
  $("cats").innerHTML = "";
  $("btnBack").classList.add("on");
  $("sectionTitle").textContent = name;
  renderChannels();
  document.querySelector(".scroll").scrollTop = 0;
}

function backToCategories() {
  activeCategory = S.all;
  $("q").value = ""; query = "";
  $("sectionTitle").textContent = "Kategoriler";
  renderCategories();
  document.querySelector(".scroll").scrollTop = 0;
}

// ---------- oynatma ----------

function needsHeaders(ch) {
  return Boolean(ch.referer || ch.userAgent || ch.xRequestedWith) || HEADER_HOSTS.test(ch.url);
}

function openChannel(ch) {
  current = ch;
  $("ptitle").textContent = ch.name;
  $("player").classList.add("on");
  stopPlayback();
  $("delegate").style.display = "none";

  if (/\.mpd(\?|$)/i.test(ch.url)) {
    delegate(S.playbackUnavailable + "\n(MPD/DASH akışı tarayıcıda oynatılamaz.)");
    return;
  }
  if (needsHeaders(ch)) {
    delegate(`${S.playbackUnavailable}\n\n${S.sourcePending}: bu kaynak referer / user-agent başlığı istiyor. Tarayıcı bu başlıkları gönderemediği için akış açılamıyor.`);
    return;
  }
  play(ch);
}

function play(ch) {
  const video = $("video");
  $("msg").textContent = "";
  const nativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";

  if (nativeHls) {
    video.src = ch.url;
    video.play().catch(() => delegate(S.playbackFailed));
    return;
  }
  if (typeof Hls !== "undefined" && Hls.isSupported()) {
    hls = new Hls({ enableWorker: true });
    hls.loadSource(ch.url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
    hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) delegate(S.playbackFailed); });
    return;
  }
  video.src = ch.url;
  video.play().catch(() => delegate(S.playbackFailed));
}

function delegate(message) {
  stopPlayback();
  const box = $("delegate");
  box.innerHTML = "";

  const p = document.createElement("p");
  p.textContent = message;
  box.appendChild(p);

  const back = document.createElement("button");
  back.textContent = S.backToChannels;
  back.onclick = () => {
    $("delegate").style.display = "none";
    $("player").classList.remove("on");
  };
  box.appendChild(back);

  const retry = document.createElement("button");
  retry.textContent = S.reloadStream;
  retry.onclick = () => { if (current) openChannel(current); };
  box.appendChild(retry);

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
  $("cats").innerHTML = "";
  if (!$("btnBack").classList.contains("on")) $("sectionTitle").textContent = S.playerChannels;
  renderChannels();
});

$("btnClear").onclick = () => { $("q").value = ""; query = ""; renderChannels(); };

$("btnPause").onclick = () => {
  const v = $("video");
  if (v.paused) v.play().catch(() => {}); else v.pause();
};
$("btnReconnect").onclick = () => { if (current) openChannel(current); };
$("btnPrev").onclick = () => step(-1);
$("btnNext").onclick = () => step(1);

function step(delta) {
  const rows = CHANNELS.filter(ch => activeCategory === S.all || ch.group === activeCategory);
  const i = rows.findIndex(c => c.url === current?.url);
  if (i < 0 || !rows.length) return;
  openChannel(rows[(i + delta + rows.length) % rows.length]);
}

// ---------- başlat ----------

(async () => {
  $("sectionTitle").textContent = "Kategoriler";
  $("msg").textContent = S.loadingChannels;
  $("foot").textContent = S.footer();
  $("mirrorLabel").textContent = S.btnMirror;
  $("q").placeholder = S.searchHint;

  CHANNELS = await loadCatalogue();
  buildCounts();
  $("msg").textContent = CHANNELS.length ? "" : S.noChannel;
  renderCategories();

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
