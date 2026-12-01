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

function harness(direct = false) {
  const events = new Map(), calls = [], media = [];
  class Element {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.listeners = new Map();
      this.attrs = {};
    }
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
    click() { this.listeners.get("click")?.(); }
    focus() { this.focused = true; }
    remove() { this.container.children = this.container.children.filter((el) => el !== this); }
    setAttribute(key, value) { this.attrs[key] = value; }
    removeAttribute(key) { delete this.attrs[key]; }
    get src() { return this.attrs.src; }
    set src(value) { this.attrs.src = value; media.push(value); }
    pause() { this.paused = true; }
    load() { this.released = !this.src; }
    play() { return Promise.resolve(); }
  }
  const status = new Element("p"), catalog = new Element("div");
  const win = {
    location: { origin },
    addEventListener(name, cb) { events.set(name, cb); },
  };
  const parent = { postMessage(message, targetOrigin) { calls.push({ message, targetOrigin }); } };
  win.parent = direct ? win : parent;
  vm.runInNewContext(script, {
    window: win,
    document: {
      getElementById: (id) => id === "status" ? status : catalog,
      createElement: (tag) => new Element(tag),
      createDocumentFragment: () => new Element("fragment"),
    },
    setTimeout, clearTimeout,
  });
  function reply(payload, overrides = {}) {
    const requestId = calls.at(-1).message.requestId;
    events.get("message")({ origin, source: parent, data: { channel, requestId, payload }, ...overrides });
  }
  return { status, catalog, calls, media, events, reply };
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
  const video = article.children.at(-1);
  assert.equal(video.tagName, "video");
  assert.equal(video.controls, true);
  assert.equal(video.preload, "none");
  assert.deepEqual(media, [url]);
  actions.children[1].click();
  assert.equal(video.paused, true);
  assert.equal(video.released, true);
  assert.equal(play.focused, true);
  assert(!article.children.includes(video));
});

test("a disabled catalog does not expose any playback control", async () => {
  const { catalog, media, reply, status } = harness();
  reply({ enabled: false, items: [item] });
  await tick();
  assert.equal(catalog.children.length, 0);
  assert.equal(media.length, 0);
  assert.match(status.textContent, /暂未开放/);
});
