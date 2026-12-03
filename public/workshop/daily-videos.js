"use strict";

(() => {
  const channel = "labdesk-workshop-videos";
  const origin = window.location.origin;
  const direct = window.parent === window;
  const partner = direct && window.opener ? window.opener : window.parent;
  const titleStatus = document.getElementById("status");
  const catalog = document.getElementById("catalog");
  const modal = document.getElementById("video-modal");
  const modalTitle = document.getElementById("video-modal-title");
  const modalClose = document.querySelector(".video-modal-close");
  const stage = document.getElementById("video-stage");
  const modalActions = document.getElementById("video-actions");
  const modalRefs = document.getElementById("video-refs");
  const modalStatus = node("span", undefined, "entry-status");
  modalStatus.setAttribute("role", "status");
  const likeRow = document.getElementById("video-like-row");
  const commentCount = document.getElementById("video-comment-count");
  const commentForm = document.getElementById("comment-form");
  const commentName = document.getElementById("comment-name");
  const commentText = document.getElementById("comment-text");
  const commentList = document.getElementById("video-comment-list");
  const relatedList = document.getElementById("video-related");
  const suggestionList = document.getElementById("video-suggestions");
  let allEntries = [];
  const idPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const doiPattern = /^https:\/\/doi\.org\/10\.[0-9]{4,9}\/[^\s<>\\?#]+$/;
  const languages = { zh: "中文", en: "English" };
  const allowedLanguage = (value) => value === "zh" || value === "en";
  const mediaPrefix = "/api/workshop/videos/media/";
  const pending = new Map();
  // A reopened frame must not accept a delayed reply to the prior frame's request.
  let sequence = (window.crypto?.getRandomValues(new Uint32Array(1))[0] || 0) * 1048576;
  let active = null;

  function send(action, id, extra) {
    return new Promise((resolve, reject) => {
      const requestId = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error("工作台暂未响应，请返回创意工坊后重试。"));
      }, 10000);
      pending.set(requestId, { resolve, reject, timer });
      const request = { channel, requestId, action, id };
      if (extra && typeof extra === "object") Object.assign(request, extra);
      if (partner !== window.parent) request.tab = true;
      partner.postMessage(request, origin);
    });
  }

  window.addEventListener("message", (event) => {
    const reply = event.data;
    if (event.origin !== origin || (event.source !== window.parent && event.source !== window.opener) || !reply || reply.channel !== channel) return;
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

  function action(text, fn) {
    const button = node("button", text);
    button.type = "button";
    button.addEventListener("click", fn);
    return button;
  }

  function selectControl(bar, name, change) {
    const label = node("label", undefined, "player-option");
    const select = node("select");
    select.setAttribute("aria-label", name);
    select.addEventListener("change", () => change(select.value));
    label.append(node("span", name), select);
    bar.append(label);
    return select;
  }

  function choices(select, values, selected, disabled = false) {
    select.replaceChildren(...values.map(([value, label]) => {
      const option = node("option", label);
      option.value = String(value);
      return option;
    }));
    select.value = String(selected);
    select.disabled = disabled || values.length < 2;
  }

  function pickVariants(entries) {
    const unique = new Map();
    if (Array.isArray(entries)) entries.forEach((item) => {
      if (item && Number.isInteger(item.quality) && item.quality >= 144 && item.quality <= 4320 && allowedLanguage(item.audio)) {
        unique.set(`${item.quality}-${item.audio}`, { quality: item.quality, audio: item.audio });
      }
    });
    return [...unique.values()].sort((a, b) => b.quality - a.quality || Number(b.audio === "zh") - Number(a.audio === "zh"));
  }

  function selectVariant(variants, quality, audio) {
    return variants.find((v) => v.quality === quality && v.audio === audio) ||
      variants.find((v) => quality !== null && v.quality === quality) ||
      variants.find((v) => audio !== null && v.audio === audio) || variants[0] || null;
  }

  function parseTimestamp(time) {
    const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(time);
    return match ? Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000 : NaN;
  }

  function captionCues(vtt) {
    if (typeof vtt !== "string" || vtt.length > 256 * 1024 || !/^\uFEFF?WEBVTT(?:[ \t]|\r?\n|$)/.test(vtt)) return [];
    const cues = [];
    for (const block of vtt.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n+/).slice(1, 2001)) {
      const rows = block.split("\n");
      if (/^(?:NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/.test(rows[0])) continue;
      const index = rows[0].includes("-->") ? 0 : 1;
      const match = /^([^\s]+)\s+-->\s+([^\s]+)(?:\s|$)/.exec(rows[index] || "");
      if (!match) continue;
      const start = parseTimestamp(match[1]);
      const end = parseTimestamp(match[2]);
      const text = rows.slice(index + 1).join("\n").trim();
      if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      // Native cue text supports the WebVTT markup subset. Treat authored text as text.
      cues.push([start, end, text.replace(/[&<>]/g, (symbol) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[symbol])]);
    }
    return cues;
  }

  function setCaptionMode(current) {
    for (const [language, track] of current.tracks) {
      track.mode = current.enabledCaptions.includes(language) && current.captionLang === language ? "showing" : "disabled";
    }
    if (current.captions) current.captions.value = current.enabledCaptions.includes(current.captionLang) ? current.captionLang : "off";
  }

  function applyCaptions(current, captions) {
    current.enabledCaptions = [];
    for (const track of current.tracks.values()) {
      track.mode = "hidden";
      for (const cue of Array.from(track.cues || [])) track.removeCue(cue);
      track.mode = "disabled";
    }
    if (!current.variant || !current.captions) return;
    const Cue = window.VTTCue || window.WebKitVTTCue;
    for (const language of current.subtitleLanguages) {
      const cues = captionCues(captions?.[language]);
      if (!cues.length || !Cue || typeof current.video.addTextTrack !== "function") continue;
      try {
        const track = current.tracks.get(language) || current.video.addTextTrack("subtitles", languages[language], language);
        current.tracks.set(language, track);
        track.mode = "hidden";
        for (const cue of cues) track.addCue(new Cue(...cue));
        current.enabledCaptions.push(language);
      } catch (_) { /* Unsupported native text tracks must not prevent video playback. */ }
    }
    const options = current.enabledCaptions.length ? [["off", "关闭"], ...current.enabledCaptions.map((key) => [key, languages[key]])] :
      [["off", current.subtitleLanguages.length ? "当前不可用" : "未发布"]];
    choices(current.captions, options, current.enabledCaptions.includes(current.captionLang) ? current.captionLang : "off");
    setCaptionMode(current);
  }

  function syncFullscreen(current) {
    const filled = current.player.classList.contains("player-expanded");
    const fullscreen = document.fullscreenElement === current.player || document.webkitFullscreenElement === current.player;
    current.fullscreen.textContent = filled ? "退出放大" : fullscreen || current.video.webkitDisplayingFullscreen ? "退出全屏" : "全屏";
  }

  async function toggleFullscreen(current) {
    const { player, video } = current;
    try {
      if (player.classList.contains("player-expanded")) {
        player.classList.remove("player-expanded");
        return;
      }
      const nativeElement = document.fullscreenElement || document.webkitFullscreenElement;
      if (nativeElement === player) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) await exit.call(document);
        return;
      }
      if (video.webkitDisplayingFullscreen && typeof video.webkitExitFullscreen === "function") {
        video.webkitExitFullscreen();
        return;
      }
      const request = player.requestFullscreen || player.webkitRequestFullscreen;
      if (request && document.fullscreenEnabled !== false) {
        try { await request.call(player); return; } catch (_) { /* Use the iPhone media API or viewport fallback. */ }
      }
      if (typeof video.webkitEnterFullscreen === "function" && video.webkitSupportsFullscreen !== false) {
        try { video.webkitEnterFullscreen(); return; } catch (_) { /* Not yet ready for native video fullscreen. */ }
      }
      player.classList.add("player-expanded");
    } finally {
      if (active === current) syncFullscreen(current);
    }
  }

  function stopPlayback() {
    if (!active) return;
    const current = active;
    active = null;
    clearTimeout(current.deadline);
    if (current.player) {
      const fullscreen = document.fullscreenElement || document.webkitFullscreenElement;
      if (fullscreen === current.player) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        try { if (exit) Promise.resolve(exit.call(document)).catch(() => {}); } catch (_) { /* already exiting */ }
      }
      if (current.video.webkitDisplayingFullscreen) {
        try { current.video.webkitExitFullscreen?.(); } catch (_) { /* already exiting */ }
      }
      current.video.pause();
      current.video.removeAttribute("src");
      current.video.load();
      current.player.remove();
    }
    if (current.stop) current.stop.remove();
    if (current.button && "disabled" in current.button) current.button.disabled = false;
    current.status.textContent = "";
    if (current.status === modalStatus) closeModal();
  }

  function attemptPlay(current) {
    const { video, media } = current;
    const attempt = video.play();
    if (attempt && typeof attempt.catch === "function") attempt.catch(() => {
      if (active === current && current.media === media && !video.error && !current.swapping) {
        current.status.textContent = "点击播放器中的播放按钮继续。";
      }
    });
  }

  function updateVariantControls(current) {
    const busy = !!current.changing;
    if (!current.variant) {
      choices(current.quality, [["original", "原片"]], "original");
      choices(current.audio, [["original", "中文（原片）"]], "original");
      choices(current.captions, [["original", "原片内嵌中文"]], "original");
      return;
    }
    const qualities = [...new Set(current.variants.map(({ quality }) => quality))];
    const audios = ["zh", "en"].filter((key) => current.variants.some((variant) => variant.audio === key));
    choices(current.quality, qualities.map((quality) => [quality, `${quality}p`]), current.variant.quality, busy);
    choices(current.audio, audios.map((audio) => [audio, languages[audio]]), current.variant.audio, busy);
  }

  function checkedMedia(entry, variant, reply) {
    const base = mediaPrefix + entry.id;
    const expected = variant ? `${base}/${variant.quality}-${variant.audio}` : base;
    if (!reply || reply.url !== expected) throw new Error("无效的播放地址。");
    return { url: reply.url, captions: reply.captions };
  }

  function completeSwap(current) {
    if (!current.swapping) return;
    const { time, resume, restored } = current.swapping;
    current.swapping = null;
    clearTimeout(current.deadline);
    current.changing = false;
    current.video.playbackRate = current.rate;
    const duration = current.video.duration;
    try { if (time > 0) current.video.currentTime = Number.isFinite(duration) ? Math.min(time, duration) : time; } catch (_) { /* not seekable */ }
    updateVariantControls(current);
    current.status.textContent = restored ? "切换失败，已恢复先前版本。" : "";
    if (resume) attemptPlay(current);
  }

  function setSource(current, url) {
    // Removing the old resource before installing the new one avoids overlapping Range streams.
    current.video.pause();
    current.video.removeAttribute("src");
    current.video.load();
    current.video.src = url;
  }

  function failSource(current) {
    if (active !== current) return;
    if (current.swapping && !current.swapping.restored) {
      clearTimeout(current.deadline);
      const { previous, time, resume } = current.swapping;
      current.swapping = { time, resume, restored: true };
      current.variant = previous.variant;
      current.media = previous.media;
      updateVariantControls(current);
      applyCaptions(current, current.media.captions);
      current.status.textContent = "切换失败，正在恢复先前版本…";
      setSource(current, current.media.url);
      current.deadline = setTimeout(() => failSource(current), 12000);
      return;
    }
    const { status } = current;
    stopPlayback();
    status.textContent = "视频暂时无法播放；可能播放名额已满、连接中断或权限过期，请重新打开播放器。";
  }

  async function switchVariant(current, variant) {
    if (!variant || current.changing || variant === current.variant) return;
    current.changing = true;
    updateVariantControls(current);
    current.status.textContent = "正在获取该版本…";
    try {
      const media = checkedMedia(current.entry, variant, await send("play", current.entry.id, variant));
      if (active !== current) return;
      const video = current.video;
      current.swapping = {
        previous: { variant: current.variant, media: current.media },
        time: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        resume: !video.paused && !video.ended,
      };
      current.variant = variant;
      current.media = media;
      updateVariantControls(current);
      applyCaptions(current, media.captions);
      current.status.textContent = "正在切换版本…";
      video.preload = "metadata";
      setSource(current, media.url);
      current.deadline = setTimeout(() => failSource(current), 12000);
    } catch (problem) {
      if (active !== current) return;
      if (current.swapping) { failSource(current); return; }
      current.changing = false;
      updateVariantControls(current);
      current.status.textContent = problem.message || "暂时无法切换，仍为先前版本。";
    }
  }

  function mountPlayer(current, stageEl, actionsEl) {
    const video = node("video");
    const player = node("div", undefined, "player");
    const options = node("div", undefined, "player-options");
    const stop = action("关闭播放器", () => { stopPlayback(); current.button.focus(); });
    const fullscreen = action("全屏", () => {
      toggleFullscreen(current).catch(() => { current.status.textContent = "此设备暂不能切换全屏。"; });
    });
    video.setAttribute("aria-label", current.entry.title);
    video.setAttribute("playsinline", "");
    video.controls = true;
    video.preload = "none";
    Object.assign(current, { stop, video, player, fullscreen });
    current.quality = selectControl(options, "清晰度", (quality) => {
      switchVariant(current, selectVariant(current.variants, Number(quality), current.variant?.audio || null));
    });
    const speed = selectControl(options, "倍速", (value) => {
      current.rate = Number(value);
      current.video.playbackRate = current.rate;
    });
    choices(speed, [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => [rate, `${rate}×`]), 1);
    current.captions = selectControl(options, "字幕", (language) => {
      current.captionLang = language;
      setCaptionMode(current);
    });
    current.audio = selectControl(options, "语音", (language) => {
      const choices = current.variants.filter((variant) => variant.audio === language);
      switchVariant(current, selectVariant(choices, current.variant?.quality || null, language));
    });
    options.append(fullscreen);
    player.append(video, options);
    actionsEl.append(stop);
    stageEl.append(player);
    updateVariantControls(current);
    applyCaptions(current, current.media.captions);
    video.addEventListener("error", () => { if (video.error) failSource(current); });
    video.addEventListener("loadedmetadata", () => { if (active === current) completeSwap(current); });
    video.addEventListener("playing", () => {
      if (active === current && !current.status.textContent.startsWith("切换失败")) current.status.textContent = "";
    });
    video.addEventListener("webkitbeginfullscreen", () => syncFullscreen(current));
    video.addEventListener("webkitendfullscreen", () => syncFullscreen(current));
    video.addEventListener("ratechange", () => {
      if (active !== current || current.changing) return;
      current.rate = video.playbackRate;
      if ([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].includes(current.rate)) speed.value = String(current.rate);
    });
    video.src = current.media.url;
    current.status.textContent = "";
    attemptPlay(current);
  }

  async function play(entry, trigger, viewsEl) {
    stopPlayback();
    openModal(entry);
    const variants = pickVariants(entry.variants);
    const variant = selectVariant(variants, 1080, "zh");
    const subtitleLanguages = Array.isArray(entry.subtitles) ? [...new Set(entry.subtitles.filter(allowedLanguage))] : [];
    const current = { entry, button: trigger, status: modalStatus, variant, variants, rate: 1, tracks: new Map(), captionLang: "off", subtitleLanguages, viewsEl };
    active = current;
    modalStatus.textContent = "正在取得播放权限…";
    try {
      current.media = checkedMedia(entry, variant, await send("play", entry.id, variant));
      if (active === current) {
        mountPlayer(current, stage, modalActions);
        if (viewsEl) {
          entry.views = (Number(entry.views) || 0) + 1;
          viewsEl.textContent = viewsLabel(entry.views);
        }
      }
    } catch (problem) {
      if (active !== current) return;
      stopPlayback();
      modalStatus.textContent = problem.message || "暂时无法播放。";
    }
  }

  function durationLabel(entry) {
    const seconds = Number(entry.durationSeconds);
    if (!Number.isInteger(seconds) || seconds <= 0) return "";
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  function viewsLabel(value) {
    const views = Number(value) || 0;
    return views > 0 ? `${views.toLocaleString("zh-CN")} 次播放` : "暂无播放";
  }

  const posterCache = new Map();
  const posterQueue = [];
  let posterRunning = 0;

  function applyCover(cover, url) {
    const probe = new Image();
    probe.onload = () => {
      cover.style.backgroundImage = `url("${url}")`;
      cover.parentElement?.classList.add("has-poster", "has-cover");
    };
    probe.src = url;
  }

  function pumpPosters() {
    while (posterRunning < 3 && posterQueue.length) {
      const job = posterQueue.shift();
      posterRunning += 1;
      send("cover", job.entry.id).then((payload) => {
        if (!payload || !payload.blob) return;
        const url = URL.createObjectURL(payload.blob);
        applyCover(job.cover, url);
        posterCache.set(job.entry.id, url);
      }).catch(() => {}).finally(() => { posterRunning -= 1; pumpPosters(); });
    }
  }

  function loadPoster(entry, cover) {
    const cached = posterCache.get(entry.id);
    if (cached) {
      applyCover(cover, cached);
      return;
    }
    posterQueue.push({ entry, cover });
    pumpPosters();
  }

  const posterObserver = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => {
      for (const record of entries) {
        if (!record.isIntersecting) continue;
        posterObserver.unobserve(record.target);
        if (record.target.dataset.posterLoaded === "1") continue;
        record.target.dataset.posterLoaded = "1";
        const cover = record.target.querySelector(".cover-img");
        const entry = record.target.__entry;
        if (cover && entry) loadPoster(entry, cover);
      }
    }, { rootMargin: "300px" })
    : null;

  function card(entry) {
    const article = node("article", undefined, "video-card");
    article.tabIndex = 0;
    article.setAttribute("role", "button");
    article.__entry = entry;
    article.dataset.videoId = entry.id;
    const thumb = node("div", undefined, "thumb");
    const art = node("div", undefined, "cover-art");
    const label = node("span", "LABDESK · 表征科普", "cover-label");
    const coverTitle = node("strong", entry.title, "cover-title");
    const footer = node("span", `${entry.author} · ${entry.reportDate}`, "cover-footer");
    art.append(label, coverTitle, footer);
    thumb.append(art);
    const duration = durationLabel(entry);
    if (duration) thumb.append(node("span", duration, "duration"));
    const views = node("p", viewsLabel(entry.views), "video-views");
    article.append(thumb, node("h2", entry.title), node("p", `${entry.author} · ${entry.reportDate}`, "video-meta"), views);
    const start = () => {
      if (!direct) {
        (window.top || window).open(window.location.origin + window.location.pathname + "#" + encodeURIComponent(entry.id), "_blank");
        return;
      }
      play(entry, article, views);
    };
    article.addEventListener("click", start);
    article.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        start();
      }
    });
    return { article, cover: art };
  }

  function openModal(entry) {
    modalTitle.textContent = entry.title;
    stage.replaceChildren();
    modalActions.replaceChildren(modalStatus);
    modalRefs.replaceChildren();
    const links = Array.isArray(entry.references) ? entry.references.filter((item) =>
      item && typeof item.label === "string" && typeof item.url === "string" && doiPattern.test(item.url)) : [];
    links.slice(0, 4).forEach(({ label, url }) => {
      const link = node("a", label);
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      modalRefs.append(link);
    });
    renderLikes(entry);
    renderRelated(entry);
    loadComments(entry);
    loadSuggestions(entry);
    commentText.value = "";
    modal.hidden = false;
    modalClose.focus({ preventScroll: true });
  }

  function renderLikes(entry) {
    likeRow.replaceChildren();
    const chosen = localStorage.getItem("labdesk.videoLiked." + entry.id);
    const like = action(`赞 ${Number(entry.likes) || 0}`, () => react(entry, "like"));
    const dislike = action(`踩 ${Number(entry.dislikes) || 0}`, () => react(entry, "dislike"));
    like.className = "video-react" + (chosen === "like" ? " is-active" : "");
    dislike.className = "video-react" + (chosen === "dislike" ? " is-active" : "");
    like.disabled = Boolean(chosen);
    dislike.disabled = Boolean(chosen);
    likeRow.append(like, dislike, node("span", `${entry.author} · ${entry.reportDate} · ${viewsLabel(entry.views)}`, "video-modal-meta"));
  }

  async function react(entry, reaction) {
    try {
      const payload = await send("react", entry.id, { reaction });
      entry.likes = payload.likes;
      entry.dislikes = payload.dislikes;
      localStorage.setItem("labdesk.videoLiked." + entry.id, reaction);
      renderLikes(entry);
    } catch (problem) {
      modalStatus.textContent = problem.message || "点赞失败，请稍后重试。";
    }
  }

  function commentRow(comment) {
    const row = node("article", undefined, "comment");
    const head = node("div", undefined, "comment-head");
    head.append(node("strong", comment.name || "组内成员"), node("span", String(comment.at || "").replace("T", " ").slice(0, 16)));
    row.append(head, node("p", comment.text || ""));
    return row;
  }

  async function loadComments(entry) {
    commentList.replaceChildren(node("p", "正在读取评论…", "comment-empty"));
    try {
      const payload = await send("comments", entry.id);
      const rows = Array.isArray(payload.comments) ? payload.comments : [];
      commentCount.textContent = rows.length ? `（${rows.length}）` : "";
      commentList.replaceChildren(...(rows.length
        ? rows.slice().reverse().map(commentRow)
        : [node("p", "还没有评论，来写第一条。", "comment-empty")]));
    } catch (problem) {
      commentList.replaceChildren(node("p", problem.message || "评论暂时读不出来。", "comment-empty"));
    }
  }

  function renderRelated(entry) {
    relatedList.replaceChildren();
    const others = allEntries.filter((item) => item.id !== entry.id).slice(0, 12);
    if (!others.length) {
      relatedList.append(node("p", "暂无其他视频。", "comment-empty"));
      return;
    }
    others.forEach((item) => {
      const button = node("button", undefined, "related-item");
      button.type = "button";
      const cover = node("div", undefined, "related-thumb");
      const cached = posterCache.get(item.id);
      if (cached) cover.style.backgroundImage = `url("${cached}")`;
      else send("cover", item.id).then((payload) => {
        if (!payload || !payload.blob) return;
        const url = URL.createObjectURL(payload.blob);
        posterCache.set(item.id, url);
        applyCover(cover, url);
      }).catch(() => {});
      const info = node("div", undefined, "related-info");
      info.append(node("strong", item.title), node("span", `${item.author} · ${item.reportDate}`), node("span", viewsLabel(item.views)));
      button.append(cover, info);
      button.addEventListener("click", () => {
        if (direct) {
          history.replaceState(null, "", "#" + encodeURIComponent(item.id));
          modalTitle.textContent = item.title;
        }
        play(item, button, null);
      });
      relatedList.append(button);
    });
  }

  async function loadSuggestions(entry) {
    suggestionList.replaceChildren(node("p", "正在读取…", "comment-empty"));
    try {
      const payload = await send("suggestions", entry.id);
      const items = Array.isArray(payload.items) ? payload.items : [];
      if (!items.length) {
        suggestionsListEmpty();
        return;
      }
      const meta = node("p", `每周自动生成 · ${String(payload.generatedAt || "").slice(0, 10)} · 基于 ${payload.commentCount || 0} 条评论`, "suggestion-meta");
      suggestionList.replaceChildren(meta, ...items.map((item) => {
        const row = node("article", undefined, "suggestion");
        row.append(node("strong", item.point || ""));
        row.append(node("p", item.suggestion || ""));
        if (item.evidence) row.append(node("span", "依据：" + item.evidence, "suggestion-evidence"));
        return row;
      }));
    } catch (problem) {
      suggestionList.replaceChildren(node("p", problem.message || "建议暂时读不出来。", "comment-empty"));
    }
  }

  function suggestionsListEmpty() {
    suggestionList.replaceChildren(node("p", "还没有建议。积累几条评论后，系统每周自动整理一次，这里会出现修改清单。", "comment-empty"));
  }

  commentForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = commentText.value.trim();
    if (!text || !active) return;
    const button = commentForm.querySelector("button[type=submit]");
    if (button) button.disabled = true;
    try {
      await send("comment", active.entry.id, { text, name: commentName.value.trim() });
      commentText.value = "";
      await loadComments(active.entry);
    } catch (problem) {
      modalStatus.textContent = problem.message || "评论发送失败，请稍后重试。";
    } finally {
      if (button) button.disabled = false;
    }
  });

  function closeModal() {
    if (modal.hidden) return;
    modal.hidden = true;
    stage.replaceChildren();
    modalActions.replaceChildren(modalStatus);
  }

  modalClose.addEventListener("click", () => {
    if (document.body.classList.contains("watch-mode")) {
      window.location.href = window.location.pathname;
      return;
    }
    const focus = active?.button;
    stopPlayback();
    focus?.focus?.({ preventScroll: true });
  });
  for (const closer of document.querySelectorAll("[data-close-player]")) {
    if (closer !== modalClose) closer.addEventListener("click", () => stopPlayback());
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modal.hidden) stopPlayback();
  });

  document.addEventListener("fullscreenchange", () => { if (active?.player) syncFullscreen(active); });
  document.addEventListener("webkitfullscreenchange", () => { if (active?.player) syncFullscreen(active); });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && active?.player?.classList.contains("player-expanded")) toggleFullscreen(active).catch(() => {});
  });
  window.addEventListener("pagehide", stopPlayback);
  if (direct && !window.opener) {
    titleStatus.textContent = "请先登录 Labdesk，然后从「Harness 平台 → 创意工坊」打开本页。";
    return;
  }
  send("catalog").then(({ enabled, items, dailyMatch }) => {
    if (!enabled) {
      titleStatus.textContent = "表征科普视频暂未开放。";
      return;
    }
    const entries = Array.isArray(items) ? items.filter((entry) => entry && typeof entry.id === "string" && idPattern.test(entry.id)) : [];
    allEntries = entries;
    if (!entries.length) {
      titleStatus.textContent = "暂无已发布的表征科普视频。";
      return;
    }
    const fragment = document.createDocumentFragment();
    const matchBar = document.getElementById("daily-match");
    const linkedId = /^\d{4}-\d{2}-\d{2}$/.test(dailyMatch?.reportDate) ? dailyMatch.videoId : null;
    for (const entry of entries) {
      const { article } = card(entry);
      fragment.append(article);
      if (matchBar && entry.id === linkedId && matchBar.hidden) {
        const jump = action(`今日对应（${dailyMatch.reportDate}） · ${entry.title}`, () => {
          article.scrollIntoView({ block: "center" });
          article.focus({ preventScroll: true });
        });
        matchBar.append(jump);
        matchBar.hidden = false;
      }
    }
    catalog.append(fragment);
    titleStatus.textContent = `共 ${entries.length} 条表征科普视频`;
    const hashId = decodeURIComponent((window.location.hash || "").replace(/^#/, ""));
    const target = direct ? entries.find((item) => item.id === hashId) : null;
    if (target) document.body.classList.add("watch-mode");
    if (target) {
      const element = catalog.querySelector(`[data-video-id="${target.id}"]`);
      element?.scrollIntoView({ block: "center" });
      play(target, element, element?.querySelector(".video-views") || null);
    }
  }).catch((problem) => { titleStatus.textContent = problem.message || "暂时无法读取表征科普视频目录。"; });
})();
