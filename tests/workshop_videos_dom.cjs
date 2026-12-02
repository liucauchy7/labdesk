// Run from app/: node --test tests/workshop_videos_dom.cjs
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "../public/workshop/daily-videos.js"), "utf8");
const origin = "https://example.test";
const channel = "labdesk-workshop-videos";
const item = {
  id: "daily-2026-11-30",
  title: "<literal title>",
  author: "Cauchy",
  reportDate: "2026-11-30",
  durationSeconds: 65,
  references: [
    { label: "<literal label>", url: "https://doi.org/10.1234/exact" },
    { label: "Spoof host", url: "https://doi.org.example.org/10.1234/exact" },
  ],
};

test("the parent bridge forwards the edition unchanged and rejects foreign frames", async () => {
  const app = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
  const start = app.indexOf("const characterizationVideoPage =");
  const end = app.indexOf("function closeWorkshop(", start);
  assert.ok(start >= 0 && end > start);
  const calls = [], replies = [], attrs = {};
  const source = { postMessage(reply, target) { replies.push({ reply, target }); } };
  const frame = { contentWindow: source, getAttribute: (key) => key === "src" ? frame.src : attrs[key],
    setAttribute(key, value) { attrs[key] = value; }, removeAttribute(key) { delete attrs[key]; } };
  const overlay = { hidden: true }, label = {};
  const window = { location: { origin, href: origin + "/" } };
  const ctx = vm.createContext({ window, state: { token: "test-only" }, history: { pushState() {} },
    document: { getElementById: (id) => ({ 'workshop-frame': frame, 'workshop-overlay': overlay, 'workshop-title': label }[id]), body: { style: {} } },
    api: async (url, options) => {
      calls.push({ url, payload: options && JSON.parse(options.body) });
      return { json: async () => ({ url: "/expected-media" }) };
    },
  });
  vm.runInContext(app.slice(start, end), ctx);
  ctx.openWorkshop("/workshop/daily-videos.html", "old title");
  assert.equal(label.textContent, "表征科普视频");
  assert.equal(attrs.allow, "fullscreen 'self'");
  const event = { origin, source, data: { action: "play", channel, requestId: 1, id: item.id, quality: 720, audio: "en" } };
  await ctx.handleDailyVideoMessage({ ...event, origin: "https://other.test" });
  await ctx.handleDailyVideoMessage({ ...event, source: {} });
  await ctx.handleDailyVideoMessage({ ...event, data: { ...event.data, audio: "unsupported" } });
  assert.equal(calls.length, 0);
  await ctx.handleDailyVideoMessage(event);
  assert.deepEqual(calls, [{ url: "/api/workshop/videos/play", payload: { id: item.id, quality: 720, audio: "en" } }]);
  assert.equal(replies[0].target, origin);
  assert.equal(replies[0].reply.payload.url, "/expected-media");
  assert.ok(!JSON.stringify(replies).includes("test-only"));
});

function harness(direct = false, nativePlayNeedsGesture = false) {
  const events = new Map(), docEvents = new Map(), calls = [], media = [], operations = [];
  const document = {
    addEventListener(name, cb) { docEvents.set(name, cb); },
    fullscreenEnabled: false,
  };
  class Element {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.listeners = new Map();
      this.attrs = {};
      this.currentTime = 0;
      this.paused = true;
      this.duration = 180;
      this.tracks = new Map();
      const classes = new Set();
      this.classList = { contains: (key) => classes.has(key), add: (key) => classes.add(key), remove: (key) => classes.delete(key) };
    }
    replaceChildren(...children) { this.children = []; this.append(...children); }
    append(...children) {
      for (const child of children) {
        if (child.tagName === "fragment") { this.append(...child.children); continue; }
        this.children.push(child);
        child.container = this;
      }
    }
    insertBefore(child, before) {
      this.children.splice(this.children.indexOf(before), 0, child);
      child.container = this;
    }
    addEventListener(event, cb) { this.listeners.set(event, cb); }
    click() { this.emit("click"); }
    emit(event) { this.listeners.get(event)?.(); }
    change(value) { this.value = String(value); this.emit("change"); }
    focus() { this.focused = true; }
    scrollIntoView() { this.scrolled = true; }
    remove() { this.container.children = this.container.children.filter((el) => el !== this); }
    setAttribute(key, value) { this.attrs[key] = value; }
    removeAttribute(key) { delete this.attrs[key]; }
    get src() { return this.attrs.src; }
    set src(value) { this.attrs.src = value; this.error = null; media.push(value); operations.push(value); }
    pause() { this.paused = true; }
    load() { this.released = !this.src; if (this.released) operations.push("release"); }
    play() {
      if (nativePlayNeedsGesture) return Promise.reject(new Error("NotAllowedError"));
      this.paused = false;
      return Promise.resolve();
    }
    addTextTrack(kind, label, language) {
      const cues = [];
      const track = {
        mode: "disabled", kind, label, language,
        get cues() { return this.mode === "disabled" ? null : cues; },
        addCue(cue) { cues.push(cue); }, removeCue(cue) { cues.splice(cues.indexOf(cue), 1); },
      };
      this.tracks.set(language, track);
      return track;
    }
  }
  const status = new Element("p"), catalog = new Element("div"), matchBar = new Element("p");
  matchBar.hidden = true;
  const win = {
    location: { origin },
    VTTCue: class { constructor(startTime, endTime, text) { Object.assign(this, { startTime, endTime, text }); } },
    addEventListener(name, cb) { events.set(name, cb); },
  };
  const parent = { postMessage(message, targetOrigin) { calls.push({ message, targetOrigin }); } };
  win.parent = direct ? win : parent;
  vm.runInNewContext(script, {
    window: win,
    document: Object.assign(document, {
      getElementById: (id) => ({ status, catalog, "daily-match": matchBar })[id] || null,
      createElement: (tag) => new Element(tag),
      createDocumentFragment: () => new Element("fragment"),
    }),
    setTimeout, clearTimeout,
  });
  function reply(payload, overrides = {}) {
    const requestId = calls.at(-1).message.requestId;
    events.get("message")({ origin, source: parent, data: { channel, requestId, payload }, ...overrides });
  }
  return { status, catalog, matchBar, calls, media, events, docEvents, document, operations, reply };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("direct visits neither load a catalog nor mount media", () => {
  const { calls, media, status } = harness(true);
  assert.equal(calls.length, 0);
  assert.equal(media.length, 0);
  assert.match(status.textContent, /请先登录/);
});

test("catalog is passive, renders safe text and DOI, plays only by click and releases on close", async () => {
  const { calls, catalog, media, reply } = harness();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].message.action, "catalog");
  assert.equal(calls[0].targetOrigin, origin);
  reply({ enabled: true, items: [item] }, { origin: "https://untrusted.test" });
  await tick();
  assert.equal(catalog.children.length, 0);
  reply({ enabled: true, items: [item] });
  await tick();
  const [article] = catalog.children;
  assert.equal(article.children[0].textContent, item.title);
  assert.match(article.children[1].textContent, /1:05/);
  const [, referenceList] = article.children.find((el) => el.tagName === "details").children;
  assert.equal(referenceList.children.length, 1);
  const [link] = referenceList.children[0].children;
  assert.equal(link.textContent, "<literal label>");
  assert.equal(link.href, "https://doi.org/10.1234/exact");
  assert.equal(link.rel, "noopener noreferrer");
  assert(!article.children.some((el) => el.tagName === "video"));
  assert.equal(media.length, 0);
  const actions = article.children.at(-1);
  const [play] = actions.children;
  play.click();
  assert.equal(calls[1].message.action, "play");
  assert.equal(calls[1].message.id, item.id);
  assert.equal(media.length, 0, "no stream before the browser receives authorization");
  const url = `/api/workshop/videos/media/${item.id}`;
  reply({ url });
  await tick();
  const player = article.children.at(-1);
  const [video, options] = player.children;
  assert.equal(video.tagName, "video");
  assert.equal(options.children[0].children[1].disabled, true);
  assert.match(options.children[2].children[1].children[0].textContent, /内嵌中文/);
  assert.equal(video.controls, true);
  assert.equal(video.preload, "none");
  assert.deepEqual(media, [url]);
  actions.children[1].click();
  assert.equal(video.paused, true);
  assert.equal(video.released, true);
  assert.equal(play.focused, true);
  assert(!article.children.includes(player));
});

test("a disabled catalog does not expose any playback control", async () => {
  const { catalog, media, reply, status } = harness();
  reply({ enabled: false, items: [item] });
  await tick();
  assert.equal(catalog.children.length, 0);
  assert.equal(media.length, 0);
  assert.match(status.textContent, /暂未开放/);
});

test("today’s report jumps to an existing episode without duplicate cards or media", async () => {
  const { matchBar, catalog, calls, media, reply } = harness();
  const second = { ...item, id: "daily-2026-11-29", title: "Matching episode" };
  reply({ enabled: true, items: [item, second], dailyMatch: { reportDate: "2026-12-02", videoId: second.id } });
  await tick();
  assert.equal(matchBar.hidden, false);
  assert.equal(matchBar.children[0].textContent, "今日对应（2026-12-02） · Matching episode");
  assert.equal(catalog.children.length, 2);
  assert.equal(catalog.children[0].children[0].textContent, item.title);
  matchBar.children[0].click();
  assert.equal(catalog.children[1].scrolled, true);
  assert.equal(catalog.children[1].children.at(-1).children[0].focused, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(media, []);
});

const variants = [{ quality: 1080, audio: "zh" }, { quality: 720, audio: "en" }, { quality: 720, audio: "zh" }];
const captions = { zh: "WEBVTT\n\n00:00.100 --> 00:02.000\n<中文字幕>", en: "WEBVTT\n\nid\n00:00:00.100 --> 00:00:02.200\nEnglish subtitle" };
const mediaBase = `/api/workshop/videos/media/${item.id}`;

async function openEditions(h) {
  h.reply({ enabled: true, items: [{ ...item, variants, subtitles: ["zh", "en"] }] });
  await tick();
  const article = h.catalog.children[0];
  const actions = article.children.at(-1);
  actions.children[0].click();
  assert.equal(h.calls.at(-1).message.quality, 1080);
  assert.equal(h.calls.at(-1).message.audio, "zh");
  assert.deepEqual(h.media, []);
  h.reply({ url: mediaBase + "/1080-zh", captions });
  await tick();
  const player = article.children.at(-1);
  const [video, bar] = player.children;
  const [quality, rate, subs, audio] = bar.children.slice(0, 4).map((label) => label.children[1]);
  return { actions, player, video, quality, rate, subs, audio, full: bar.children[4] };
}

test("only a selected edition loads, time and rate persist, and the real subtitle tracks change", async () => {
  const h = harness();
  const { video, actions, quality, rate, subs, audio } = await openEditions(h);
  assert.equal(quality.value, "1080");
  assert.equal(audio.value, "zh");
  rate.change(1.5);
  assert.equal(video.playbackRate, 1.5);
  subs.change("zh");
  const zh = video.tracks.get("zh"), en = video.tracks.get("en");
  assert.equal(zh.mode, "showing");
  assert.equal(zh.cues[0].text, "&lt;中文字幕&gt;");
  assert.equal(en.mode, "disabled");
  subs.change("en");
  assert.equal(en.mode, "showing");
  assert.equal(en.cues[0].endTime, 2.2);
  assert.equal(zh.mode, "disabled");
  assert.equal(h.calls.length, 2, "subtitle changes do not need requests");
  video.currentTime = 45.25;
  audio.change("en");
  assert.equal(h.calls.at(-1).message.quality, 720);
  assert.equal(h.calls.at(-1).message.audio, "en");
  assert.deepEqual(h.media, [mediaBase + "/1080-zh"]);
  h.reply({ url: mediaBase + "/720-en", captions });
  await tick();
  assert.deepEqual(h.operations, [mediaBase + "/1080-zh", "release", mediaBase + "/720-en"]);
  video.currentTime = 0;
  video.playbackRate = 1;
  video.emit("loadedmetadata");
  assert.equal(quality.value, "720");
  assert.equal(audio.value, "en");
  assert.equal(video.currentTime, 45.25);
  assert.equal(video.playbackRate, 1.5);
  assert.equal(en.mode, "showing");
  assert.equal(en.cues.length, 1, "switch cannot duplicate stale cues");
  actions.children[1].click();
});

test("edition failure restores prior URL and rejects unmatched URLs without touching playback", async () => {
  const h = harness();
  const { actions, video, audio, quality } = await openEditions(h);
  audio.change("en");
  h.reply({ url: mediaBase + "/720-zh" });
  await tick();
  assert.deepEqual(h.media, [mediaBase + "/1080-zh"]);
  assert.equal(audio.value, "zh");
  video.currentTime = 30;
  quality.change(720);
  h.reply({ url: mediaBase + "/720-zh", captions: {} });
  await tick();
  video.error = {};
  video.emit("error");
  video.currentTime = 0;
  video.emit("loadedmetadata");
  assert.equal(video.src, mediaBase + "/1080-zh");
  assert.equal(video.currentTime, 30);
  assert.equal(quality.value, "1080");
  assert.equal(h.calls.length, 4, "rollback did not request a parallel variant");
  assert.match(actions.children.at(-1).textContent, /已恢复/);
});

test("mobile full screen uses iOS video API or returns cleanly from expanded fallback", async () => {
  const h = harness();
  const { player, video, full } = await openEditions(h);
  video.webkitSupportsFullscreen = true;
  video.webkitEnterFullscreen = () => { video.webkitDisplayingFullscreen = true; video.emit("webkitbeginfullscreen"); };
  video.webkitExitFullscreen = () => { video.webkitDisplayingFullscreen = false; video.emit("webkitendfullscreen"); };
  full.click();
  await tick();
  assert.equal(video.webkitDisplayingFullscreen, true);
  assert.equal(full.textContent, "退出全屏");
  full.click();
  await tick();
  assert.equal(video.webkitDisplayingFullscreen, false);
  video.webkitSupportsFullscreen = false;
  full.click();
  await tick();
  assert.equal(full.textContent, "退出放大");
  assert(player.classList.contains("player-expanded"));
  h.docEvents.get("keydown")({ key: "Escape" });
  await tick();
  assert.equal(full.textContent, "全屏");
  assert(!player.classList.contains("player-expanded"));
});

test("standard fullscreen keeps the option bar, and mobile autoplay blocking leaves a clear native control", async () => {
  const h = harness(false, true);
  const { player, video, full, actions } = await openEditions(h);
  assert.equal(video.attrs.playsinline, "");
  assert.equal(video.controls, true);
  assert.match(actions.children.at(-1).textContent, /点击播放器中的播放按钮/);
  h.document.fullscreenEnabled = true;
  player.requestFullscreen = async () => { h.document.fullscreenElement = player; h.docEvents.get("fullscreenchange")(); };
  h.document.exitFullscreen = async () => { h.document.fullscreenElement = null; h.docEvents.get("fullscreenchange")(); };
  full.click();
  await tick();
  assert.equal(h.document.fullscreenElement, player);
  assert.equal(full.textContent, "退出全屏");
  assert.equal(full.container.container, player);
  full.click();
  await tick();
  assert.equal(h.document.fullscreenElement, null);
  assert.equal(full.textContent, "全屏");
});
