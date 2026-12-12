(() => {
  'use strict';

  const root = document.documentElement;
  const bg = document.querySelector('.bg');
  const forward = document.getElementById('stone-forward');
  const reverse = document.getElementById('stone-reverse');
  const films = [forward, reverse];
  const view = bg.querySelector('.fm-turntable-view');
  const canvas = view.querySelector('canvas');
  const surface = document.getElementById('stone-turntable');
  const context = canvas.getContext('2d', { alpha: false });
  if (!context || !('PointerEvent' in window)) return;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const count = 180, perSheet = 12, cols = 4;
  const w = canvas.width, h = canvas.height;
  const wrap = n => ((n % count) + count) % count;
  const specimen = window.fmSpecimen;
  const openingPosition = specimen.openingAngle / 2;
  const filmOrigin = film => film === forward
    ? (specimen.use4k ? specimen.highOrigin : 0)
    : (film.classList.contains('fm-reverse-crop') ? wrap(-specimen.highOrigin) : 0);
  surface.setAttribute('aria-valuenow', String(specimen.openingAngle)); 
  surface.setAttribute('aria-valuetext', specimen.openingAngle + ' degrees');
  let sheets, loading, position = openingPosition, drag = null;
  let activeFilm = forward, idleDirection = 1;
  let paintTicket, coastTicket, resumeToken = 0, stopWaiting = null;
  let lastFrame = -1, lastSharp = false, pendingIdleFilm = null;
  const largeW = 1344, largeH = 1088;
  const sharpCache = new Map(), sharpPending = new Set();
  const headerLength = (count + 1) * 4;
  let pack, offsets, downloading, sharpUnavailable = false, latest = null, activeDecodes = 0;
  const allowsExtraData = () => {
    const conn = navigator.connection;
    const slow = conn && (['slow-2g','2g','3g'].includes(conn.effectiveType) ||
      (Number.isFinite(conn.downlink) && conn.downlink > 0 && conn.downlink < 1.6));
    return !slow && !conn?.saveData && !matchMedia('(prefers-reduced-data: reduce)').matches;
  };
  const wantsSharp = () => specimen.id === 'graphite' && specimen.use4k && allowsExtraData() &&
    typeof createImageBitmap === 'function' && !sharpUnavailable;
  function fetchSharp() {
    if (!wantsSharp() || downloading) return;
    downloading = fetch('graphite-sharp-frames.bin', { priority: 'low' })
      .then(response => {
        if (!response.ok) throw new Error('Sharp preview is unavailable');
        return response.blob();
      }).then(async blob => {
        const header = new DataView(await blob.slice(0, headerLength).arrayBuffer());
        offsets = Array.from({ length: count + 1 }, (_, i) => header.getUint32(i * 4, true));
        if (offsets[0] !== 0 || offsets[count] !== blob.size - headerLength ||
            offsets.some((n, i) => i > 0 && n <= offsets[i - 1])) throw new Error('Invalid frame pack');
        pack = blob;
        if (!view.hidden) queuePaint();
      }).catch(() => { sharpUnavailable = true; });
  }
  function fillSharpCache() {
    if (!pack || latest === null || !wantsSharp() || activeDecodes >= 2) return;
    // Decode the latest requested angle first. Keep the nearby angles ready
    // without retaining full-size sprites for the whole rotation.
    for (const delta of [0, 1, -1, 2, -2]) {
      const i = wrap(latest + delta);
      if (activeDecodes >= 2) return;
      if (sharpPending.has(i) || sharpCache.has(i)) continue;
      sharpPending.add(i);
      activeDecodes++;
      const blob = pack.slice(headerLength + offsets[i], headerLength + offsets[i + 1], 'image/webp');
      createImageBitmap(blob).then(bitmap => {
        if (bitmap.width !== largeW || bitmap.height !== largeH) {
          bitmap.close();
          throw new Error('Unexpected frame dimensions');
        }
        sharpCache.set(i, bitmap);
        if (sharpCache.size > 22) {
          const key = sharpCache.keys().next().value;
          sharpCache.get(key).close();
          sharpCache.delete(key);
        }
        if (!view.hidden && i === wrap(Math.round(position))) queuePaint();
      }).catch(() => {
        sharpUnavailable = true;
        if (!view.hidden) queuePaint();
      }).finally(() => {
        activeDecodes--;
        sharpPending.delete(i);
        if (!view.hidden) fillSharpCache();
      });
    }
  }
  function setPaintSize(sharp) {
    const width = sharp ? largeW : w, height = sharp ? largeH : h;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }
  function finishPaint(i, sharp) {
    lastFrame = i;
    lastSharp = sharp;
    view.hidden = false;
    surface.setAttribute('aria-valuenow', String(i * 2));
    surface.setAttribute('aria-valuetext', (i * 2) + ' degrees');
  }

  function resize() {
    const { width, height } = bg.getBoundingClientRect();
    const magnification = Math.max(width / 1920, height / 1200);
    canvas.style.width = (672 * magnification) + 'px';
    canvas.style.height = (544 * magnification) + 'px';
    bg.style.setProperty('--fm-reverse-width', canvas.style.width);
    bg.style.setProperty('--fm-reverse-height', canvas.style.height);
    surface.style.width = Math.min(width - 24, 672 * magnification) + 'px';
    surface.style.height = Math.min(height * .65, 544 * magnification) + 'px';
  }
  function prepare() {
    if (loading) return loading;
    loading = Promise.all(Array.from({length: Math.ceil(count / perSheet)}, (_, i) => {
      const image = new Image();
      return new Promise((resolve, reject) => {
        image.decoding = 'async';
        image.onload = () => { image.decode ? image.decode().then(() => resolve(image), reject) : resolve(image); };
        image.onerror = reject;
        image.src = specimen.sheets + 'angles-' + String(i).padStart(2, '0') + '.webp';
      });
    })).then(images => {
      sheets = images;
      resize();
      surface.hidden = false;
    }).catch(() => {}); // The approved film remains usable if image assets are absent.
    return loading;
  }

  function paint() {
    paintTicket = 0;
    if (!sheets) return;
    const i = wrap(Math.round(position));
    if (wantsSharp() && pack) {
      latest = i;
      const bitmap = sharpCache.get(i);
      if (bitmap) {
        sharpCache.delete(i);
        sharpCache.set(i, bitmap);
        if (view.hidden || i !== lastFrame || !lastSharp) {
          setPaintSize(true);
          context.drawImage(bitmap, 0, 0);
          finishPaint(i, true);
        }
      } else if (view.hidden || !lastSharp) {
        // Avoid losing interaction while a cold first frame is decoding.
        paintStandard(i);
      }
      fillSharpCache();
      return;
    }
    if (!view.hidden && i === lastFrame && (wantsSharp() || !lastSharp)) return;
    paintStandard(i);
  }
  function paintStandard(i) {
    setPaintSize(false);
    const j = i % perSheet;
    context.drawImage(sheets[Math.floor(i / perSheet)],
      w * (j % cols), h * Math.floor(j / cols), w, h, 0, 0, w, h);
    finishPaint(i, false);
  }
  function queuePaint() {
    if (!paintTicket) paintTicket = requestAnimationFrame(paint);
  }
  function stopMotion() {
    if (paintTicket) cancelAnimationFrame(paintTicket);
    if (coastTicket) cancelAnimationFrame(coastTicket);
    if (stopWaiting) stopWaiting();
    stopWaiting = null;
    pendingIdleFilm = null;
    paintTicket = coastTicket = 0;
    return ++resumeToken;
  }
  let sharpReverse = null, reverseFailed = false;
  function prime(film) {
    if (!film.getAttribute('src')) {
      film.src = film === forward ? (specimen.use4k ? specimen.high : specimen.standard) : specimen.reverse;
    }
  }
  function warmSharpReverse() {
    if (sharpReverse || reverseFailed || !pack || !wantsSharp()) return;
    const film = document.createElement('video');
    film.muted = true;
    film.playsInline = true;
    film.loop = true;
    film.preload = 'auto';
    film.classList.add('fm-reverse-crop');
    film.id = 'stone-sharp-reverse';
    film.addEventListener('error', () => {
      reverseFailed = true;
      const wasInUse = activeFilm === film || pendingIdleFilm === film;
      const i = films.indexOf(film);
      if (i >= 0) films.splice(i, 1);
      film.remove();
      sharpReverse = null;
      if (wasInUse && !drag && !reduced.matches) startIdle(-1);
    }, { once: true });
    bg.insertBefore(film, view);
    sharpReverse = film;
    films.push(film);
    film.src = 'graphite-sharp-reverse.mp4';
  }
  function sharpReverseAt(position) {
    if (!sharpReverse || sharpReverse.readyState < 2 || !wantsSharp()) return false;
    const phase = wrap(-Math.round(position) - filmOrigin(sharpReverse));
    const t = (phase * 2 + .25) / 30;
    // Never wait for the larger reverse clip. The original is preloaded
    // as before and takes over promptly if the sharp position isn't ready.
    const b = sharpReverse.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= t && b.end(i) >= Math.min(t + .35, 12)) return true;
    }
    return false;
  }
  // On the light study, a video decoder and an RGB atlas can display the
  // same pale matte differently. Match the drag layer to the actual film
  // on this browser. The small sampling canvas is used only at hand-off.
  let shardCalibration;
  function matchShardDrag(film) {
    if (specimen.id !== 'crystal' || !sheets || !film.videoWidth || film.readyState < 2) return;
    try {
      if (!shardCalibration) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('width', '0');
        svg.setAttribute('height', '0');
        svg.setAttribute('aria-hidden', 'true');
        svg.style.position = 'absolute';
        const defs = document.createElementNS(ns, 'defs');
        const filter = document.createElementNS(ns, 'filter');
        filter.setAttribute('id', 'fm-shard-drag-colour');
        filter.setAttribute('color-interpolation-filters', 'sRGB');
        const transfer = document.createElementNS(ns, 'feComponentTransfer');
        const channels = ['R', 'G', 'B'].map(letter => {
          const node = document.createElementNS(ns, 'feFunc' + letter);
          node.setAttribute('type', 'linear');
          transfer.appendChild(node);
          return node;
        });
        filter.appendChild(transfer);
        defs.appendChild(filter);
        svg.appendChild(defs);
        document.body.appendChild(svg);
        const sampler = document.createElement('canvas');
        sampler.width = 112;
        sampler.height = 91;
        shardCalibration = { sampler, channels, ctx: sampler.getContext('2d', { willReadFrequently: true }) };
      }
      const { sampler, channels, ctx } = shardCalibration;
      if (!ctx) return;
      const sw = sampler.width, sh = sampler.height;
      const ratio = film.videoWidth / 1920;
      const cw = 672 * ratio, ch = 544 * ratio;
      ctx.drawImage(film, (film.videoWidth - cw) / 2, (film.videoHeight - ch) / 2, cw, ch, 0, 0, sw, sh);
      const videoPixels = ctx.getImageData(0, 0, sw, sh).data;
      const i = wrap(Math.round(position)), j = i % perSheet;
      ctx.drawImage(sheets[Math.floor(i / perSheet)], w * (j % cols), h * Math.floor(j / cols), w, h, 0, 0, sw, sh);
      const atlasPixels = ctx.getImageData(0, 0, sw, sh).data;
      // The far left six columns are outside the shard at every angle.
      function matte(pixels, channel) {
        const samples = [];
        for (let y = 3; y < sh - 3; y += 3) {
          for (let x = 2; x < 7; x += 2) samples.push(pixels[(y * sw + x) * 4 + channel]);
        }
        samples.sort((a, b) => a - b);
        return samples[Math.floor(samples.length / 2)];
      }
      const colour = [];
      for (let k = 0; k < 3; k++) {
        const a = matte(atlasPixels, k), b = matte(videoPixels, k);
        if (b < 180 || a < 180) return;
        colour.push(b);
        let cov = 0, v = 0;
        for (let j = 0; j < atlasPixels.length; j += 16) {
          const x = a - atlasPixels[j + k], y = b - videoPixels[j + k];
          if (x < 25 || y < 18 || Math.abs(x - y) > 27) continue;
          cov += x * y;
          v += x * x;
        }
        const slope = v ? Math.min(1.13, Math.max(.83, cov / v)) : 1;
        channels[k].setAttribute('slope', slope.toFixed(5));
        channels[k].setAttribute('intercept', ((b - slope * a) / 255).toFixed(5));
      }
      view.style.backgroundColor = 'rgb(' + colour.join(',') + ')';
      canvas.style.filter = 'url(#fm-shard-drag-colour)';
    } catch (_) { /* The original playback stays available without calibration. */ }
  }
  function takeControl() {
    stopMotion();
    if (view.hidden && activeFilm.classList.contains('on')) position = wrap(Math.round((activeFilm.currentTime * 15 + filmOrigin(activeFilm)) * idleDirection));
    if (view.hidden) matchShardDrag(activeFilm);
    films.forEach(film => film.pause());
    if (view.hidden) {
      // Grab the sharp frame that is already playing, even on a cold cache.
      if (wantsSharp() && activeFilm.classList.contains('on') && activeFilm.readyState >= 2 &&
          (activeFilm.videoWidth === 3840 || activeFilm.classList.contains('fm-reverse-crop'))) {
        setPaintSize(true);
        context.drawImage(activeFilm, (activeFilm.videoWidth - largeW) / 2,
          (activeFilm.videoHeight - largeH) / 2, largeW, largeH, 0, 0, largeW, largeH);
        finishPaint(wrap(Math.round(position)), true);
      }
      paint();
    }
  }
  function startIdle(direction) {
    const token = stopMotion();
    if (reduced.matches || drag || document.hidden) return;
    const next = direction < 0 ? (sharpReverseAt(position) ? sharpReverse : reverse) : forward;
    prime(next);
    pendingIdleFilm = next;
    const phase = wrap(direction * Math.round(position) - filmOrigin(next));
    const t = (phase * 2 + .25) / 30;
    const stillValid = () => token === resumeToken && !drag && !reduced.matches && !document.hidden;
    const reveal = () => {
      if (!stillValid()) return;
      activeFilm = next;
      pendingIdleFilm = null;
      idleDirection = direction;
      films.forEach(film => {
        film.classList.add('fm-seamless');
        film.classList.toggle('on', film === next);
        if (film !== next) film.pause();
      });
      next.dispatchEvent(new Event('fm-stone-visible'));
      requestAnimationFrame(() => {
        if (stillValid()) {
          if (paintTicket) cancelAnimationFrame(paintTicket);
          paintTicket = 0;
          view.hidden = true;
        }
      });
    };
    const launch = () => {
      if (!stillValid()) return;
      // WebKit may advance the video before its play promise resolves after
      // a scrub. Swap out the drag frame once the new video frame is usable.
      let timer, finished = false;
      const done = () => {
        if (finished || !stillValid()) return;
        finished = true;
        clearTimeout(timer);
        stopWaiting = null;
        reveal();
      };
      const check = () => {
        if (!stillValid() || finished) return;
        const elapsed = (next.currentTime - t + 12) % 12;
        if (next.readyState >= 2 && !next.paused && !next.seeking &&
            elapsed >= .012 && elapsed < .6) return done();
        timer = setTimeout(check, 30);
      };
      next.play().then(done).catch(() => {});
      timer = setTimeout(check, 30);
      stopWaiting = () => { finished = true; clearTimeout(timer); };
    };
    const once = (event, fn) => {
      const listener = () => { stopWaiting = null; if (stillValid()) fn(); };
      next.addEventListener(event, listener, { once: true });
      stopWaiting = () => next.removeEventListener(event, listener);
    };
    if (next === forward && view.hidden && !activeFilm.classList.contains('on')) {
      // Start the hero without waiting for a preload-only seek. On iOS, the
      // seek can wait for actual playback to request the first frame.
      // Setting currentTime before metadata queues the approved opening angle.
      next.currentTime = t;
      next.play().then(() => {
        if (!stillValid()) return;
        if (!next.seeking && Math.abs(next.currentTime - t) < .12) return reveal();
        // Some WebKit builds start at zero despite the queued time. Never
        // uncover the film until the correct opening face has been reached.
        once('seeked', reveal);
        next.currentTime = t;
      }).catch(() => {});
      return;
    }
    const align = () => {
      if (!stillValid()) return;
      if (Math.abs(next.currentTime - t) <= .010 && !next.seeking) return launch();
      once('seeked', launch);
      next.currentTime = t;
    };
    if (next.readyState >= 1) align();
    else once('loadedmetadata', align);
  }
  function coast(releaseSpeed, preferredDirection = idleDirection) {
    stopMotion();
    paint();
    if (reduced.matches || document.hidden) return;
    const direction = Math.abs(releaseSpeed) > .5 ? Math.sign(releaseSpeed) : preferredDirection;
    const v0 = Math.min(175, Math.abs(releaseSpeed));
    const idle = 15;  // 180 angles per 12-second rotation.
    const decay = 3.6;
    const difference = v0 - idle;
    const duration = Math.max(.28, Math.log(Math.max(1, Math.abs(difference) / 3)) / decay);
    const start = performance.now();
    const startPosition = position;
    const update = (now) => {
      coastTicket = 0;
      if (reduced.matches || drag || document.hidden) return;
      const t = Math.min(duration, Math.max(0, (now - start) / 1000));
      // Integrate exponential drag so it behaves the same on 60 and 120 Hz screens.
      position = startPosition + direction * (idle * t + difference * (-Math.expm1(-decay * t)) / decay);
      paint();
      if (t < duration) coastTicket = requestAnimationFrame(update);
      else startIdle(direction);
    };
    coastTicket = requestAnimationFrame(update);
  }

  surface.addEventListener('pointerdown', (event) => {
    if (!sheets || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    takeControl();
    if (!reduced.matches) {
      prime(forward); prime(reverse);
      warmSharpReverse();
    }
    const sweep = Math.max(230, 1.35 * surface.clientWidth);
    drag = { id: event.pointerId, x: event.clientX, start: position,
      perPixel: count / sweep, samples: [{ x: event.clientX, time: event.timeStamp }] };
    surface.setPointerCapture(event.pointerId);
    root.classList.add('fm-stone-dragging');
  });
  function track(event) {
    position = drag.start + (event.clientX - drag.x) * drag.perPixel;
    const samples = drag.samples;
    const last = samples[samples.length - 1];
    if (last.x !== event.clientX) samples.push({ x: event.clientX, time: event.timeStamp });
    while (samples.length > 2 && samples[1].time < event.timeStamp - 100) samples.shift();
    queuePaint();
  }
  surface.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    track(event);
  });
  function finish(event) {
    if (!drag || drag.id !== event.pointerId) return;
    let speed = 0, direction = idleDirection;
    if (event.type === 'pointerup') {
      const first = drag.samples[0];
      const last = drag.samples[drag.samples.length - 1];
      const age = Math.max(0, event.timeStamp - last.time);
      if (last !== first) direction = Math.sign(last.x - first.x) || idleDirection;
      if (last !== first && age < 100) {
        speed = (last.x - first.x) * drag.perPixel * 1000 /
          Math.max(24, last.time - first.time) * Math.exp(-age / 70);
      }
    }
    drag = null;
    root.classList.remove('fm-stone-dragging');
    coast(speed, direction);
  }
  surface.addEventListener('pointerup', finish);
  surface.addEventListener('pointercancel', finish);
  surface.addEventListener('lostpointercapture', finish);

  surface.addEventListener('keydown', (event) => {
    if (!sheets) return;
    const offsets = { ArrowLeft: -3, ArrowDown: -3, ArrowRight: 3, ArrowUp: 3, PageDown: -15, PageUp: 15 };
    if (!(event.key in offsets) && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    if (drag) return;
    takeControl();
    position = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : position + offsets[event.key];
    queuePaint();
    // Leave the selected angle still while the keyboard has focus.
  });
  surface.addEventListener('blur', () => {
    if (!view.hidden && !drag && !coastTicket && !stopWaiting) coast(0);
  });

  reduced.addEventListener('change', () => {
    if (reduced.matches) {
      stopMotion();
      films.forEach(film => film.pause());
    } else if (!drag && !view.hidden) {
      coast(0);
    } else if (!drag && activeFilm.classList.contains('on')) {
      activeFilm.play().catch(() => {});
    } else if (!drag) {
      startIdle(idleDirection);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopMotion();
    else if (!reduced.matches && !drag && document.activeElement !== surface) {
      if (!view.hidden) coast(0);
      else if (!activeFilm.classList.contains('on')) startIdle(idleDirection);
      else if (activeFilm.paused) activeFilm.play().catch(() => {});
    }
  });
  // Keep the existing lightweight fallback if the large file fails to load.
  forward.addEventListener('error', () => {
    if (!specimen.use4k) return;
    specimen.use4k = false;
    root.dataset.videoQuality = 'standard';
    forward.src = specimen.standard;
    if (!drag && !reduced.matches) startIdle(idleDirection);
  });
  window.addEventListener('resize', resize, { passive: true });
  resize();
  // Load after the hero gets a head start. Local previews need no server.
  if (!reduced.matches) {
    forward.addEventListener('fm-stone-visible', prepare, { once: true });
    startIdle(1);
  }
  if (wantsSharp() && !reduced.matches) {
    forward.addEventListener('fm-stone-visible', () => {
      const readyToFetch = () => {
        if (!wantsSharp() || downloading) {
          forward.removeEventListener('timeupdate', readyToFetch);
          return;
        }
        const b = forward.buffered;
        const t = forward.currentTime;
        for (let i = 0; i < b.length; i++) {
          if (b.start(i) <= t && b.end(i) >= t + 2) {
            forward.removeEventListener('timeupdate', readyToFetch);
            fetchSharp();
            return;
          }
        }
      };
      setTimeout(() => {
        forward.addEventListener('timeupdate', readyToFetch);
        readyToFetch();
      }, 650);
    }, { once: true });
  } else if (wantsSharp()) {
    window.addEventListener('load', () => setTimeout(fetchSharp, 650), { once: true });
  }
  window.addEventListener('load', () => setTimeout(prepare, 350), { once: true });
})();
