"use strict";

(() => {
  const channel = "labdesk-workshop-videos";
  const origin = window.location.origin;
  const direct = window.parent === window;
  const titleStatus = document.getElementById("status");
  const catalog = document.getElementById("catalog");
  const idPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const doiPattern = /^https:\/\/doi\.org\/10\.[0-9]{4,9}\/[^\s<>\\?#]+$/;
  const pending = new Map();
  let sequence = 0;
  let active = null;

  function send(action, id) {
    return new Promise((resolve, reject) => {
      const requestId = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error("工作台暂未响应，请返回创意工坊后重试。"));
      }, 10000);
      pending.set(requestId, { resolve, reject, timer });
      window.parent.postMessage({ channel, requestId, action, id }, origin);
    });
  }

  window.addEventListener("message", (event) => {
    const reply = event.data;
    if (event.origin !== origin || event.source !== window.parent || !reply || reply.channel !== channel) return;
    const waiter = pending.get(reply.requestId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pending.delete(reply.requestId);
    if (reply.error) waiter.reject(new Error(reply.error));
    else waiter.resolve(reply.payload);
  });

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function stopPlayback() {
    if (!active) return;
    const current = active;
    active = null;
    if (current.video) {
      current.video.pause();
      current.video.removeAttribute("src");
      current.video.load();
      current.video.remove();
    }
    if (current.stop) current.stop.remove();
    current.button.disabled = false;
    current.status.textContent = "";
  }

  async function play(entry, article, actions, button, status) {
    stopPlayback();
    const current = { button, status };
    active = current;
    button.disabled = true;
    status.textContent = "正在取得播放权限…";
    try {
      const { url } = await send("play", entry.id);
      if (active !== current) return;
      if (url !== `/api/workshop/videos/media/${entry.id}`) throw new Error("无效的播放地址。");
      const video = node("video");
      const stop = node("button", "关闭播放器");
      stop.type = "button";
      video.setAttribute("aria-label", entry.title);
      video.setAttribute("playsinline", "");
      video.controls = true;
      video.preload = "none";
      current.stop = stop;
      current.video = video;
      actions.insertBefore(stop, status);
      article.append(video);
      stop.addEventListener("click", () => { stopPlayback(); button.focus(); });
      video.addEventListener("error", () => {
        if (active !== current || !video.error) return;
        stopPlayback();
        status.textContent = "视频暂时无法播放。可能播放名额已满、连接中断或权限过期，请稍后重试。";
      });
      video.src = url;
      status.textContent = "";
      // Some mobile wrappers require a separate tap on the native play control.
      const attempt = video.play();
      if (attempt && typeof attempt.catch === "function") attempt.catch(() => {
        if (active === current && !video.error) status.textContent = "点击播放器中的播放按钮继续。";
      });
      video.addEventListener("playing", () => { if (active === current) status.textContent = ""; });
    } catch (problem) {
      if (active !== current) return;
      stopPlayback();
      status.textContent = problem.message || "暂时无法播放。";
    }
  }

  function card(entry) {
    const article = node("article");
    article.append(node("h2", entry.title));
    const duration = Number.isInteger(entry.durationSeconds) && entry.durationSeconds > 0
      ? ` · ${Math.floor(entry.durationSeconds / 60)}:${String(entry.durationSeconds % 60).padStart(2, "0")}` : "";
    article.append(node("p", `${entry.reportDate} · ${entry.author}${duration}`, "entry-meta"));
    if (entry.description) article.append(node("p", entry.description, "entry-description"));
    const references = Array.isArray(entry.references) ? entry.references.filter((item) =>
      item && typeof item.label === "string" && typeof item.url === "string" && doiPattern.test(item.url)) : [];
    if (references.length) {
      const details = node("details", undefined, "refs");
      const list = node("ul");
      references.forEach(({ label, url }) => {
        const item = node("li");
        const link = node("a", label);
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        item.append(link);
        list.append(item);
      });
      details.append(node("summary", "原文链接"), list);
      article.append(details);
    }
    const actions = node("div", undefined, "entry-actions");
    const button = node("button", "播放 1080p");
    button.type = "button";
    const status = node("span", undefined, "entry-status");
    status.setAttribute("role", "status");
    button.addEventListener("click", () => play(entry, article, actions, button, status));
    actions.append(button, status);
    article.append(actions);
    return article;
  }

  window.addEventListener("pagehide", stopPlayback);
  if (direct) {
    titleStatus.textContent = "请先登录 Labdesk，然后从「Harness 平台 → 创意工坊」打开本页。";
    return;
  }
  send("catalog").then(({ enabled, items }) => {
    if (!enabled) {
      titleStatus.textContent = "日报视频暂未开放。";
      return;
    }
    const entries = Array.isArray(items) ? items.filter((entry) => entry && idPattern.test(entry.id)) : [];
    if (!entries.length) {
      titleStatus.textContent = "暂无已发布的日报视频。";
      return;
    }
    const fragment = document.createDocumentFragment();
    entries.forEach((entry) => fragment.append(card(entry)));
    catalog.append(fragment);
    titleStatus.textContent = `共 ${entries.length} 条日报视频`;
  }).catch((problem) => { titleStatus.textContent = problem.message || "暂时无法读取日报视频目录。"; });
})();
