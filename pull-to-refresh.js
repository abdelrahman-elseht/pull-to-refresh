/* Pull to refresh without the hand: the gesture, resistance, release curve and crease geometry
   of the HandPullRefresh source (21st.dev bundle). A release past the threshold starts the refresh
   and the return to the top in the same frame. Owns the pull state, the root's data-phase,
   --hpr-gap and --hpr-tension, and the crease SVG. Does not own page content, which it never
   touches, or the demo (index.html). */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var GRAB = 72; // grab-point size from the source; sets the crease inner radius and pinch size
  // Each crease: [angle in degrees, outer length as a share of the radius, bend]
  var CREASES = [
    [14, 0.96, 0.1], [43, 0.8, -0.08], [68, 0.58, 0.07], [101, 0.52, -0.06], [129, 0.78, 0.09],
    [158, 1, -0.1], [193, 0.9, 0.08], [222, 0.7, -0.07], [318, 0.72, 0.07], [345, 0.88, -0.09]
  ];
  var INTERACTIVE = "a, button, input, textarea, select, [role='slider'], [contenteditable='true']";

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function wait(ms) { return new Promise(function (done) { setTimeout(done, ms); }); }
  function resist(distance, maxPull) {
    return maxPull * (1 - Math.exp(-Math.max(0, distance) / (maxPull * 1.1)));
  }

  function creaseCurves(radius) {
    var inner = GRAB * 0.42;
    return CREASES.map(function (c) {
      var a = c[0] * Math.PI / 180;
      var cos = Math.cos(a);
      var sin = Math.sin(a);
      var outer = inner + (radius - inner) * c[1];
      var mid = (inner + outer) / 2;
      var bend = (outer - inner) * c[2];
      var pt = function (u, v) {
        return (cos * u - sin * v).toFixed(1) + ' ' + (sin * u + cos * v).toFixed(1);
      };
      return {
        shade: 'M' + pt(inner, 0) + 'Q' + pt(mid, bend) + ' ' + pt(outer, 0),
        shine: 'M' + pt(inner, 4) + 'Q' + pt(mid, bend + 4) + ' ' + pt(outer, 4)
      };
    });
  }

  function svgEl(name, attrs) {
    var el = document.createElementNS(SVG_NS, name);
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }

  // Builds the pinch glow and the two crease layers (dark shade, light shine) inside the origin.
  // Returns a function that re-lays the creases for a given container width.
  function buildCreases(origin) {
    var svg = svgEl('svg', { 'class': 'hpr-creases' });
    var pinch = svgEl('circle', {
      'class': 'hpr-pinch hpr-ink', r: GRAB * 0.95, fill: 'currentColor', 'fill-opacity': '0.07'
    });
    pinch.style.filter = 'blur(12px)';

    var shadeGroup = svgEl('g', { 'class': 'hpr-ink', stroke: 'currentColor', 'stroke-opacity': '0.13', 'stroke-width': '4.5' });
    shadeGroup.style.filter = 'blur(2.2px)';
    var shineGroup = svgEl('g', { 'class': 'hpr-paper', stroke: 'currentColor', 'stroke-opacity': '0.85', 'stroke-width': '3' });
    shineGroup.style.filter = 'blur(1.4px)';

    function addLines(group) {
      return CREASES.map(function (_, i) {
        var p = svgEl('path', { 'class': 'hpr-crease', pathLength: '1' });
        p.style.setProperty('--k', String(i * 0.025));
        group.appendChild(p);
        return p;
      });
    }
    var shadeLines = addLines(shadeGroup);
    var shineLines = addLines(shineGroup);

    svg.appendChild(pinch);
    svg.appendChild(shadeGroup);
    svg.appendChild(shineGroup);
    origin.appendChild(svg);

    return function layout(width) {
      var F = clamp(width * 0.5, 130, 300);
      svg.setAttribute('width', 2 * F);
      svg.setAttribute('height', 2 * F);
      svg.setAttribute('viewBox', [-F, -F, 2 * F, 2 * F].join(' '));
      creaseCurves(F).forEach(function (c, i) {
        shadeLines[i].setAttribute('d', c.shade);
        shineLines[i].setAttribute('d', c.shine);
      });
    };
  }

  function create(root, options) {
    var opts = options || {};
    var threshold = opts.threshold == null ? 88 : opts.threshold;
    var maxPull = opts.maxPull == null ? 230 : opts.maxPull;
    var onRefresh = opts.onRefresh;

    var controller = new AbortController();
    var signal = controller.signal;
    var state = { phase: 'idle', gap: 0, busy: false, mounted: true, detent: false, detentTimer: 0 };

    var scroll = root.querySelector('.hpr-scroll');
    var origin = root.querySelector('.hpr-origin');
    var layoutCreases = buildCreases(origin);

    function free() { return state.phase === 'idle' || state.phase === 'pull'; }

    function setPhase(phase) {
      state.phase = phase;
      root.dataset.phase = phase;
    }

    function setGap(gap) {
      state.gap = gap;
      root.style.setProperty('--hpr-gap', gap.toFixed(1) + 'px');
    }

    function setTension(t) {
      root.style.setProperty('--hpr-tension', clamp(t, 0, 1).toFixed(3));
    }

    // Starts the refresh and the return to the top in the same frame. Nothing waits for onRefresh.
    // Past the notch the page gives a little, then springs back onto it and holds there.
    function enterDetent() {
      state.detent = true;
      root.dataset.detent = '';
      setTension(1);
      setGap(threshold + 9);
      state.detentTimer = setTimeout(function () { setGap(threshold); }, 180);
    }

    function clearDetent() {
      clearTimeout(state.detentTimer);
      state.detent = false;
      delete root.dataset.detent;
    }

    function startRefresh() {
      clearDetent();
      var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      scroll.scrollTo({ top: 0 });
      state.busy = true;
      root.setAttribute('aria-busy', 'true');
      setPhase('yank');
      setGap(0);

      var work = Promise.resolve()
        .then(function () { return onRefresh ? onRefresh() : null; })
        .catch(function () { /* the page returns either way */ })
        .then(function () {
          state.busy = false;
          root.setAttribute('aria-busy', 'false');
        });

      wait(reduce ? 150 : 500).then(function () {
        if (!state.mounted || state.phase !== 'yank') return;
        setPhase('idle');
        setTension(0);
      });
      return work;
    }

    function pullTo(distance) {
      var raw = resist(distance, maxPull);
      if (state.phase !== 'pull') setPhase('pull');
      if (raw < threshold) {
        clearDetent();
        setGap(raw);
        setTension(raw / threshold);
        return;
      }
      if (!state.detent) enterDetent();
    }

    function release() {
      if (state.phase !== 'pull') return;
      clearDetent();
      if (state.gap >= threshold) {
        startRefresh();
        return;
      }
      setPhase('idle');
      setGap(0);
      setTension(0);
    }

    // Touch
    var touchStartY = 0;
    var touchActive = false;
    var touchEngaged = false;
    scroll.addEventListener('touchstart', function (e) {
      touchActive = free() && scroll.scrollTop <= 0;
      touchEngaged = false;
      touchStartY = e.touches[0].clientY;
    }, { passive: true, signal: signal });
    scroll.addEventListener('touchmove', function (e) {
      if (!touchActive) return;
      var dy = e.touches[0].clientY - touchStartY;
      if (!touchEngaged) {
        if (dy < -4 || scroll.scrollTop > 0) touchActive = false;
        if (!touchActive || dy <= 4) return;
        touchEngaged = true;
      }
      if (e.cancelable) e.preventDefault();
      pullTo(dy - 4);
    }, { passive: false, signal: signal });
    function endTouch() {
      if (touchEngaged) release();
      touchActive = false;
      touchEngaged = false;
    }
    scroll.addEventListener('touchend', endTouch, { signal: signal });
    scroll.addEventListener('touchcancel', endTouch, { signal: signal });

    // Mouse
    if (opts.mouseDrag !== false) {
      var mouseStartY = 0;
      var mouseEngaged = false;
      var onMouseMove = function (e) {
        var dy = e.clientY - mouseStartY;
        if (!mouseEngaged) {
          if (dy <= 5) return;
          mouseEngaged = true;
        }
        e.preventDefault();
        pullTo(dy - 5);
      };
      var onMouseUp = function () {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        if (mouseEngaged) release();
        mouseEngaged = false;
      };
      scroll.addEventListener('mousedown', function (e) {
        if (e.button !== 0 || !free() || scroll.scrollTop > 0) return;
        if (e.target.closest && e.target.closest(INTERACTIVE)) return;
        mouseStartY = e.clientY;
        mouseEngaged = false;
        window.addEventListener('mousemove', onMouseMove, { signal: signal });
        window.addEventListener('mouseup', onMouseUp, { signal: signal });
      }, { signal: signal });
    }

    // Wheel
    var wheelPull = 0;
    var wheelTimer = 0;
    if (opts.wheel !== false) {
      scroll.addEventListener('wheel', function (e) {
        if (scroll.scrollTop > 0) return;
        if (!free()) {
          if (e.deltaY < 0) e.preventDefault();
          return;
        }
        if (e.deltaY >= 0 && wheelPull <= 0) return;
        e.preventDefault();
        wheelPull = Math.min(420, Math.max(0, wheelPull - e.deltaY * 0.6));
        pullTo(wheelPull);
        clearTimeout(wheelTimer);
        wheelTimer = setTimeout(function () {
          wheelPull = 0;
          release();
        }, 180);
      }, { passive: false, signal: signal });
    }

    // Crease size follows the container width, as in the source (initial width 360).
    layoutCreases(360);
    var resizeObserver = new ResizeObserver(function (entries) {
      layoutCreases(entries[0].contentRect.width);
    });
    resizeObserver.observe(root);

    setPhase('idle');
    setGap(0);
    setTension(0);
    root.setAttribute('aria-busy', 'false');

    return {
      // Runs onRefresh with no drag: nothing moves, and the content is untouched.
      refresh: function () {
        if (!free()) return Promise.resolve();
        return startRefresh();
      },
      destroy: function () {
        state.mounted = false;
        controller.abort();
        clearTimeout(wheelTimer);
        clearTimeout(state.detentTimer);
        resizeObserver.disconnect();
      }
    };
  }

  window.PullToRefresh = { create: create };
})();
