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
  const filmOrigin = film => film === forward && specimen.use4k ? specimen.highOrigin : 0;
  surface.setAttribute('aria-valuenow', String(specimen.openingAngle)); 
  surface.setAttribute('aria-valuetext', specimen.openingAngle + ' degrees');
  let sheets, loading, position = openingPosition, drag = null;
  let activeFilm = forward, idleDirection = 1;
  let paintTicket, coastTicket, resumeToken = 0, stopWaiting = null;
  let lastFrame = -1;

  function resize() {
    const { width, height } = bg.getBoundingClientRect();
    const magnification = Math.max(width / 1920, height / 1200);
    canvas.style.width = (672 * magnification) + 'px';
    canvas.style.height = (544 * magnification) + 'px';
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
    if (!view.hidden && i === lastFrame) return;
    lastFrame = i;
    const j = i % perSheet;
    context.drawImage(sheets[Math.floor(i / perSheet)],
      w * (j % cols), h * Math.floor(j / cols), w, h, 0, 0, w, h);
    view.hidden = false;
    surface.setAttribute('aria-valuenow', String(i * 2));
    surface.setAttribute('aria-valuetext', (i * 2) + ' degrees');
  }
  function queuePaint() {
    if (!paintTicket) paintTicket = requestAnimationFrame(paint);
  }
  function stopMotion() {
    if (paintTicket) cancelAnimationFrame(paintTicket);
    if (coastTicket) cancelAnimationFrame(coastTicket);
    if (stopWaiting) stopWaiting();
    stopWaiting = null;
    paintTicket = coastTicket = 0;
    return ++resumeToken;
  }
  function prime(film) {
    if (!film.getAttribute('src')) {
      film.src = film === forward ? (specimen.use4k ? specimen.high : specimen.standard) : specimen.reverse;
    }
  }
  function takeControl() {
    stopMotion();
    if (view.hidden && activeFilm.classList.contains('on')) position = wrap(Math.round((activeFilm.currentTime * 15 + filmOrigin(activeFilm)) * idleDirection));
    films.forEach(film => film.pause());
    if (view.hidden) paint();
  }
  function startIdle(direction) {
    const token = stopMotion();
    if (reduced.matches || drag || document.hidden) return;
    const next = direction < 0 ? reverse : forward;
    const phase = wrap(direction * Math.round(position) - filmOrigin(next));
    const t = (phase * 2 + .25) / 30;
    prime(next);
    const stillValid = () => token === resumeToken && !drag && !reduced.matches && !document.hidden;
    const reveal = () => {
      if (!stillValid()) return;
      activeFilm = next;
      idleDirection = direction;
      films.forEach(film => {
        film.classList.add('fm-seamless');
        film.classList.toggle('on', film === next);
        if (film !== next) film.pause();
      });
      next.dispatchEvent(new Event('fm-stone-visible'));
      requestAnimationFrame(() => {
        if (stillValid()) view.hidden = true;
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
    if (!reduced.matches) { prime(forward); prime(reverse); }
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
  window.addEventListener('load', () => setTimeout(prepare, 350), { once: true });
})();
