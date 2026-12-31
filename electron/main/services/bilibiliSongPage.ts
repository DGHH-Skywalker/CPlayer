/** 仅用于当前队列项的页面控制，不含 Node 或应用管理权限 */
export interface BilibiliSongPage {
  token: string;
  url: string;
  autoPlay: boolean;
  volume?: number;
  speed?: number;
}

/**
 * 在站点首个脚本前锁定单视频播放，捕获结束、循环设置和播放器重建
 * @param song - 当前网页队列项，普通浏览时为空
 * @returns 主世界脚本
 */
export const biliSongBootstrap = (song: BilibiliSongPage | null): string => String.raw`(() => {
  if (window !== top || location.protocol !== 'https:' || location.hostname !== 'www.bilibili.com') return;
  const song = ${JSON.stringify(song)};
  if (!song) return;
  const expected = new URL(song.url);
  const path = url => { const parts = url.pathname.split('/').filter(Boolean); if (parts[0] === 'en') parts.shift(); return parts.join('/'); };
  if (path(location) !== path(expected) || (new URLSearchParams(location.search).get('p') || '1') !== (expected.searchParams.get('p') || '1')) return;
  let finished = false, pausedByUser = !song.autoPlay;
  let activeVideo = null, last = null, lastTime = 0;
  let seekId = "", pendingSeek = null;
  let volume = song.volume ?? 1, speed = song.speed ?? 1;
  let inputUntil = 0;
  let untouched = true;
  for (const name of ['pointerdown', 'pointerup', 'keydown', 'wheel']) {
    window.addEventListener(name, event => {
      if (!event.isTrusted) return;
      untouched = false;
      inputUntil = performance.now() + 1000;
    }, {capture:true, passive:true});
  }
  const userInput = () => performance.now() < inputUntil;
  const applyParameters = video => {
    if(video.volume!==volume)video.volume=volume;
    if(video.playbackRate!==speed)video.playbackRate=speed;
    const protection=window.__carbonvDynamics?.status?.();
    if(!finished && video.muted && !(protection?.enabled && protection.error))video.muted=false;
  };
  const originalPlay = HTMLMediaElement.prototype.play;
  // 队列页首次播放时，站点有时会主动暂停并弹出可关闭的登录引导。
  // 一旦用户操作过网页，后续登录对话框都交由用户处理。
  const dismissStartupGuide = () => {
    if (!untouched || pausedByUser || finished) return;
    const close = document.querySelector('body > .bili-mini-mask > .bili-mini-content-wp > .bili-mini-close-icon');
    if (!close || !close.getClientRects().length) return;
    const mask = close.closest('.bili-mini-mask');
    const video = activeVideo || document.querySelector('video');
    if (!video || video.ended || !video.paused) return;
    untouched = false;
    close.click();
    setTimeout(() => {
      if (finished || pausedByUser || userInput() || mask.isConnected || !video.isConnected ||
          !video.paused || video.ended || (activeVideo && video !== activeVideo)) return;
      originalPlay.call(video).catch(() => emit('paused', video));
    }, 350);
  };
  const loop = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'loop');
  const ranges = value => { const result=[];try{for(let i=0;i<Math.min(value?.length||0,16);i++)result.push([value.start(i)*1000,value.end(i)*1000]);}catch{}return result; };
  const emit = (state, video, phase, reason, parameters) => {
    const position = Number.isFinite(video?.currentTime) ? video.currentTime : last?.position || 0;
    const duration = Number.isFinite(video?.duration) ? video.duration : last?.duration || 0;
    try { carbonvMedia(JSON.stringify({ song: { token: song.token, state, position: position * 1000, duration: duration * 1000, seekId, seekPhase:phase || (pendingSeek!==null ? "seeking" : undefined), paused:!!video?.paused, buffering:!!video?.seeking || (!video?.paused && video?.readyState<3), buffered:ranges(video?.buffered),seekable:ranges(video?.seekable),reason,...parameters } })); } catch {}
  };
  const pauseAll = mute => {
    const media = new Set(document.querySelectorAll('video,audio'));
    if (activeVideo) media.add(activeVideo);
    media.forEach(v => { if (mute) v.muted = true; v.pause(); });
  };
  const nearEnd = () => last && last.duration > 0 && last.position > 0 && last.duration - last.position <= 0.25;
  const finish = video => {
    if (finished) return;
    finished = true;
    pausedByUser = true;
    pauseAll(true);
    emit('ended', video || activeVideo);
  };
  const changedAtEnd = video => nearEnd() && (video !== activeVideo || (last.source && video.currentSrc && video.currentSrc !== last.source));
  const remember = video => {
    activeVideo = video;
    if (Number.isFinite(video.duration) && video.duration > 0) last = { position: video.currentTime, duration: video.duration, source: video.currentSrc };
  };
  const unlockLoop = video => { if (video.hasAttribute('loop')) video.removeAttribute('loop'); };
  if (loop?.set) Object.defineProperty(HTMLMediaElement.prototype, 'loop', {
    ...loop, set(value) { loop.set.call(this, this instanceof HTMLVideoElement ? false : value); }
  });
  HTMLMediaElement.prototype.play = function(...args) {
    applyParameters(this);
    if (this instanceof HTMLVideoElement && changedAtEnd(this)) finish(activeVideo);
    if (!finished && pausedByUser && userInput() && this instanceof HTMLVideoElement) {
      emit('paused', this, undefined, 'page-play');
      return Promise.resolve();
    }
    if (finished || pausedByUser) return Promise.reject(new DOMException('哔哩Song 已暂停或结束', 'AbortError'));
    return originalPlay.apply(this, args);
  };
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method];
    history[method] = function(data, unused, url) {
      if (url) {
        const target = new URL(url, location.href);
        if (finished || path(target) !== path(expected) || (target.searchParams.get('p') || '1') !== (expected.searchParams.get('p') || '1')) return;
      }
      return original.apply(this, arguments);
    };
  }
  // window 捕获先于站点的 document、元素监听器，不能仅靠 document 的 ended
  window.addEventListener('ended', event => {
    if (!(event.target instanceof HTMLVideoElement)) return;
    event.stopImmediatePropagation();
    finish(event.target);
  }, true);
  window.addEventListener('play', event => {
    if (!(event.target instanceof HTMLMediaElement)) return;
    if (event.target instanceof HTMLVideoElement && changedAtEnd(event.target)) finish(activeVideo);
    if (finished || pausedByUser) {
      event.stopImmediatePropagation();
      event.target.pause();
      if (!finished && userInput() && event.target instanceof HTMLVideoElement) emit('paused', event.target, undefined, 'page-play');
    }
  }, true);
  const seekVideo = video => {
    if(!video || pendingSeek===null || video.readyState===0)return;
    last=null;
    const target=Math.max(0,Math.min(Number.isFinite(video.duration)?video.duration:pendingSeek,pendingSeek));
    try{video.currentTime=target;emit(video.paused?'paused':'playing',video,'seeking');if(!video.seeking&&Math.abs(video.currentTime-target)<0.1){pendingSeek=null;emit(video.paused?'paused':'playing',video,'seeked');}}
    catch{pendingSeek=null;emit(video.paused?'paused':'playing',video,'failed');}
  };
  window.__carbonvSongControl = (command, position, token, requestId) => {
    if (token !== song.token) return;
    const video = activeVideo?.isConnected ? activeVideo : document.querySelector('video');
    if(command === 'volume' && Number.isFinite(position)){volume=Math.max(0,Math.min(1,position));if(video)applyParameters(video);return;}
    if(command === 'speed' && Number.isFinite(position)){speed=Math.max(.25,Math.min(4,position));if(video)applyParameters(video);return;}
    if (command === 'stop') { finished = true; pausedByUser = true; pauseAll(true); observer.disconnect(); return; }
    if (finished) return;
    if (command === 'pause') { untouched = false; inputUntil = 0; pausedByUser = true; pauseAll(false); emit('paused', video); }
    if (command === 'play') { pausedByUser = false; dismissStartupGuide(); if (video) originalPlay.call(video).catch(() => emit('paused', video)); }
    if(command==='inspect'){if(requestId!==seekId)return;const failed=!!video?.seeking;pendingSeek=null;emit(video?.paused?'paused':'playing',video,failed?'failed':'seeked');}
    if (command === 'seek' && Number.isFinite(position)) { seekId=requestId || '';pendingSeek=Math.max(0,position/1000);if(video)pausedByUser=video.paused;last=null;seekVideo(video); }
  };
  for (const name of ['playing', 'pause', 'loadedmetadata', 'timeupdate', 'emptied', 'error','seeking','seeked','waiting','canplay']) window.addEventListener(name, event => {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement) || !video.isConnected || finished) return;
    unlockLoop(video);
    if ((name === 'emptied' && video === activeVideo && nearEnd()) || video.ended) { event.stopImmediatePropagation(); finish(video); return; }
    if (name === 'playing' && !video.paused) {
      if (changedAtEnd(video)) { event.stopImmediatePropagation(); finish(activeVideo); return; }
      remember(video); emit('playing', video);
    }
    if (name === 'pause' && video.paused && (!activeVideo || video === activeVideo)) {
      const manual = userInput() && !pausedByUser && !video.seeking && pendingSeek === null;
      if (manual) { pausedByUser = true; inputUntil = 0; }
      emit('paused', video, undefined, manual ? 'page-pause' : undefined);
      dismissStartupGuide();
    }
    if (name === 'error' && video.error) emit('error', video);
    if (name === 'loadedmetadata') {
      applyParameters(video);
      if(pendingSeek!==null){seekVideo(video);return;}
      if (!pausedByUser) { emit('loading', video,undefined,'metadata'); originalPlay.call(video).catch(() => { if (video.paused) emit('paused', video); }); }
      else emit('paused', video,undefined,'metadata');
    }
    if(name==='seeking')emit(video.paused?'paused':'loading',video,'seeking');
    if(name==='seeked' && !video.seeking){pendingSeek=null;remember(video);emit(video.paused?'paused':'playing',video,'seeked');}
    if(name==='waiting')emit(video.paused?'paused':'loading',video);
    if(name==='canplay')emit(video.paused?'paused':'playing',video);
    if (name === 'timeupdate') {
      remember(video);
      if (performance.now() - lastTime > 250) { lastTime = performance.now(); emit(video.paused ? 'paused' : 'playing', video); }
    }
  }, true);
  for(const name of ['volumechange','ratechange'])window.addEventListener(name,event=>{
    const video=event.target;
    if (!(video instanceof HTMLVideoElement) || !video.isConnected || finished) return;
    if (userInput() && (!activeVideo || video === activeVideo) && !window.__carbonvDynamics?.status?.()?.error) {
      if (name === 'volumechange' && (video.volume !== volume || video.muted)) {
        volume = video.muted ? 0 : video.volume;
        emit(video.paused?'paused':'playing', video, undefined, 'page-parameters', {volume});
      } else if (name === 'ratechange' && video.playbackRate !== speed) {
        speed = Math.min(2, Math.max(.5, video.playbackRate));
        emit(video.paused?'paused':'playing', video, undefined, 'page-parameters', {speed});
      }
    }
    applyParameters(video);
  },true);
  const inspect = node => {
    if (node instanceof HTMLVideoElement) unlockLoop(node);
    else if (node instanceof Element) node.querySelectorAll('video').forEach(unlockLoop);
  };
  const observer = new MutationObserver(records => {
    if (finished) { observer.disconnect(); return; }
    if (activeVideo && !activeVideo.isConnected && nearEnd()) { finish(activeVideo); return; }
    for (const record of records) {
      if (untouched && (record.target === document.body || record.target.classList?.contains('bili-mini-mask')))
        dismissStartupGuide();
      if (record.type === 'attributes' && record.target instanceof HTMLVideoElement) unlockLoop(record.target);
      for (const node of record.addedNodes) inspect(node);
      for (const node of record.removedNodes) {
        const removed = node instanceof HTMLVideoElement ? [node] : node instanceof Element ? [...node.querySelectorAll('video')] : [];
        for (const video of removed) { video.pause(); if (video === activeVideo) { activeVideo = null; last = null; } }
      }
    }
  });
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['loop'] });
  window.addEventListener('pagehide', () => { finished = true; pauseAll(true); observer.disconnect(); }, {once:true});
})();`;
