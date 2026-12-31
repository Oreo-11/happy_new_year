/* =====================================================================
   CoverAnim v2 — прорисовка SVG-артов обложки на <canvas>
   ---------------------------------------------------------------------
   Почему: SVG + stroke-dashoffset заставляет Chrome каждый кадр
   перерисовывать весь слой и заново строить пунктирный штрих.
   На внутреннем экране Fold (618x720 @3x = 4 млн точек) это 8-20 fps:
   части обложки «мигают» и пропадают. Canvas с кэшем готовых контуров
   держит 60 fps на том же растре.
   API и разметка (data-stage / data-dir / data-stagger / data-wave /
   data-pair) — прежние.
   ===================================================================== */
(function (global) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var DRAW = { path: 1, line: 1, polyline: 1, polygon: 1, circle: 1, ellipse: 1, rect: 1 };

  var PRESETS = {
    intro: {
      totalMs: 12000, minStageMs: 800, gapRatio: 0.15,
      durBase: 700, durCeilRatio: 0.85,
      staggerMax: 360, waveSpanMax: 700
    },
    exit: { totalMs: 6000, eraseBase: 500, holdDefault: 200 },
    preview: {
      totalMs: 2400, minStageMs: 400, gapRatio: 0.10,
      durBase: 240, durCeilRatio: 0.90,
      staggerMax: 80, waveSpanMax: 240
    }
  };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function EASE(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
  function isDrawing(el) { return !!(el && el.nodeName && DRAW[el.nodeName.toLowerCase()]); }

  /* ---------------- разбор разметки ---------------- */

  function parseMarkup(markup, defBox, defPar) {
    var src = String(markup || '').trim();
    if (!src) return null;
    if (!/<\s*svg[\s>\/]/i.test(src)) {
      src = '<svg xmlns="' + NS + '" viewBox="' + defBox + '" preserveAspectRatio="' + defPar + '">' + src + '</svg>';
    }
    var doc;
    try { doc = new DOMParser().parseFromString(src, 'text/html'); } catch (e) { return null; }
    var svg = doc.querySelector('svg');
    if (!svg) return null;
    return {
      viewBox: svg.getAttribute('viewBox') || defBox,
      par: svg.getAttribute('preserveAspectRatio') || defPar,
      inner: svg.innerHTML
    };
  }

  function autoStage(root) {
    if (!root || root.querySelector('[data-stage]')) return 0;
    var kids = Array.prototype.slice.call(root.children).filter(function (el) {
      var t = el.nodeName.toLowerCase();
      return t === 'g' || isDrawing(el);
    });
    if (!kids.length) return 0;
    if (kids.length === 1 && kids[0].nodeName.toLowerCase() === 'g') {
      var ch = Array.prototype.slice.call(kids[0].children).filter(function (el) {
        return isDrawing(el) || el.nodeName.toLowerCase() === 'g';
      });
      if (ch.length >= 3) {
        var n = Math.min(5, ch.length);
        ch.forEach(function (el, k) { el.setAttribute('data-stage', String(Math.floor(k * n / ch.length) + 1)); });
        return n;
      }
    }
    kids.forEach(function (el, i) { el.setAttribute('data-stage', String(i + 1)); });
    return kids.length;
  }

  /* --- примитивы: дуга/отрезок по прогрессу, без пунктира --- */
  function geoOf(el) {
    var tag = el.nodeName.toLowerCase();
    if (tag === 'line') {
      return { t: 'line',
        x1: num(el.getAttribute('x1'), 0), y1: num(el.getAttribute('y1'), 0),
        x2: num(el.getAttribute('x2'), 0), y2: num(el.getAttribute('y2'), 0) };
    }
    if (tag === 'circle') {
      var r = num(el.getAttribute('r'), 0);
      if (!(r > 0)) return null;
      return { t: 'circle', cx: num(el.getAttribute('cx'), 0), cy: num(el.getAttribute('cy'), 0), r: r };
    }
    if (tag === 'ellipse') {
      var rx = num(el.getAttribute('rx'), 0), ry = num(el.getAttribute('ry'), 0);
      if (!(rx > 0) || !(ry > 0)) return null;
      return { t: 'ellipse', cx: num(el.getAttribute('cx'), 0), cy: num(el.getAttribute('cy'), 0), rx: rx, ry: ry };
    }
    return null;
  }
  function strokeGeo(c, g, k) {
    var TAU = Math.PI * 2;
    c.beginPath();
    if (g.t === 'line') {
      c.moveTo(g.x1, g.y1);
      c.lineTo(g.x1 + (g.x2 - g.x1) * k, g.y1 + (g.y2 - g.y1) * k);
    } else if (g.t === 'circle') {
      c.arc(g.cx, g.cy, g.r, 0, TAU * k);
    } else if (g.t === 'ellipse') {
      c.ellipse(g.cx, g.cy, g.rx, g.ry, 0, 0, TAU * k);
    }
    c.stroke();
  }
  /* ---------------- SVG-элемент -> Path2D ---------------- */

  function pathOf(el) {
    var tag = el.nodeName.toLowerCase();
    var p = new Path2D();
    if (tag === 'path') {
      var d = el.getAttribute('d') || '';
      if (!d.trim()) return null;
      try { return new Path2D(d); } catch (e) { return null; }
    }
    if (tag === 'line') {
      p.moveTo(num(el.getAttribute('x1'), 0), num(el.getAttribute('y1'), 0));
      p.lineTo(num(el.getAttribute('x2'), 0), num(el.getAttribute('y2'), 0));
      return p;
    }
    if (tag === 'circle') {
      var r = num(el.getAttribute('r'), 0);
      if (!(r > 0)) return null;
      p.arc(num(el.getAttribute('cx'), 0), num(el.getAttribute('cy'), 0), r, 0, Math.PI * 2);
      return p;
    }
    if (tag === 'ellipse') {
      var rx = num(el.getAttribute('rx'), 0), ry = num(el.getAttribute('ry'), 0);
      if (!(rx > 0) || !(ry > 0)) return null;
      p.ellipse(num(el.getAttribute('cx'), 0), num(el.getAttribute('cy'), 0), rx, ry, 0, 0, Math.PI * 2);
      return p;
    }
    if (tag === 'rect') {
      var rw = num(el.getAttribute('width'), 0), rh = num(el.getAttribute('height'), 0);
      if (!(rw > 0) || !(rh > 0)) return null;
      p.rect(num(el.getAttribute('x'), 0), num(el.getAttribute('y'), 0), rw, rh);
      return p;
    }
    if (tag === 'polyline' || tag === 'polygon') {
      var pts = String(el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
      if (pts.length < 4) return null;
      p.moveTo(pts[0], pts[1]);
      for (var i = 2; i + 1 < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
      if (tag === 'polygon') p.closePath();
      return p;
    }
    return null;
  }

  /* ================================ create ================================ */

  function create(layer, markup, opts) {
    /* до нажатия на кнопку старта не рисуем и не заводим таймеры */
    if (typeof document !== "undefined" &&
        document.documentElement.hasAttribute("data-tale-gate") &&
        document.body &&
        !document.body.hasAttribute("data-gate-open")) {
      try { if (layer) layer.innerHTML = ""; } catch (e) {}
      var noop = function () {};
      return {
        mount: noop,
        intro: function () { return Promise.resolve(); },
        preview: function () { return Promise.resolve(); },
        exit: function () { return Promise.resolve(); },
        stop: noop,
        reset: noop,
        destroy: noop,
        on: noop
      };
    }
    if (!layer) throw new Error('CoverAnim: layer required');

    var config = Object.assign({ viewBox: '0 0 200 200', par: 'xMidYMid meet', preset: 'intro' }, opts || {});
    var handlers = { stage: [], done: [], error: [] };
    var token = 0, current = 0;
    function emit(name, data) { (handlers[name] || []).forEach(function (fn) { try { fn(data); } catch (e) {} }); }
    function isAlive() { return current === token; }
    function revive() { current = ++token; }

    var items = [];
    var cvs = null, ctx = null, dCvs = null, dctx = null;
    var W = 0, H = 0, sx = 1, sy = 1, tx = 0, ty = 0;
    var raf = 0, mode = 'idle', endAt = 0, resolveRun = null, lastPaintAt = 0;
    var rzTimer = 0, ro = null;

    /* ---------------- сбор элементов ---------------- */

    function waveOf(el) {
      var node = el.parentElement;
      while (node && node !== layer) {
        if (node.getAttribute) {
          var w = node.getAttribute('data-wave');
          if (w != null) return parseFloat(w) || 0;
        }
        node = node.parentElement;
      }
      return 0;
    }
    function stageDir(n) {
      var g = layer.querySelector('[data-stage="' + n + '"]');
      return (g && g.getAttribute('data-dir')) || 'down';
    }
    function stageStagger(n) {
      var g = layer.querySelector('[data-stage="' + n + '"][data-stagger]');
      return g ? parseInt(g.getAttribute('data-stagger'), 10) : NaN;
    }

    function addItem(el, stage) {
      var path = pathOf(el);
      if (!path) return;
      var cs;
      try { cs = getComputedStyle(el); } catch (e) { return; }
      var stroke = (cs.stroke && cs.stroke !== 'none') ? cs.stroke : '';
      if (!stroke || stroke === 'currentColor') stroke = cs.color || '';
      var fill = (cs.fill && cs.fill !== 'none') ? cs.fill : '';
      if (fill === 'currentColor') fill = cs.color || '';
      var len = 0;
      try { len = el.getTotalLength ? el.getTotalLength() : 0; } catch (e) { len = 0; }
      var bb = null;
      try { bb = el.getBBox(); } catch (e) {}
      items.push({
        el: el,
        stage: String(stage),
        path: path,
        geo: geoOf(el),
        len: len,
        lw: num(cs.strokeWidth, 1),
        color: stroke,
        fill: fill,
        alpha: num(cs.opacity, 1),
        mode: (stroke && len > 0.5) ? 'draw' : 'fade',
        cap: cs.strokeLinecap || 'round',
        join: cs.strokeLinejoin || 'round',
        bbox: bb || { x: 0, y: 0, width: 0, height: 0 },
        wave: waveOf(el),
        wiped: 0, pts: null, cum: null, slen: 0, sampleFail: false,
        t0: 0, dur: 1, done: false, prog: 0, et0: 0, edur: 1
      });
    }

    function collect() {
      items = [];
      var groups = layer.querySelectorAll('[data-stage]');
      if (!groups.length) {
        var dr = layer.querySelectorAll('path,line,polyline,polygon,circle,ellipse,rect');
        for (var q = 0; q < dr.length; q++) dr[q].setAttribute('data-stage', '1');
        groups = layer.querySelectorAll('[data-stage]');
      }
      var seen = [];
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        var st = g.getAttribute('data-stage');
        var els = isDrawing(g) ? [g] :
          Array.prototype.slice.call(g.querySelectorAll('path,line,polyline,polygon,circle,ellipse,rect'));
        for (var k = 0; k < els.length; k++) {
          var el = els[k];
          if (seen.indexOf(el) >= 0) continue;
          seen.push(el);
          addItem(el, st);
        }
      }
    }

    /* ---------------- canvas ---------------- */
    function dbg() {}

    function makeCanvas() {
      var host = layer.parentElement;
      if (!host) return false;
      try {
        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      } catch (e) {}
      var r = layer.getBoundingClientRect();
      var hr = host.getBoundingClientRect();
      var wpx = Math.max(1, r.width), hpx = Math.max(1, r.height);
      var coarse = false;
      try { coarse = (global.matchMedia && global.matchMedia('(pointer: coarse)').matches) || (global.innerWidth || 999) <= 900; } catch (e) {}
      var maxDpr = coarse ? 1.5 : 2, maxPx = coarse ? 900000 : 1600000;
      var dpr = Math.min(maxDpr, global.devicePixelRatio || 1);
      while (dpr > 1 && wpx * hpx * dpr * dpr > maxPx) dpr -= 0.25;
      W = Math.max(1, Math.round(wpx * dpr));
      H = Math.max(1, Math.round(hpx * dpr));
      var zc = '';
      try { zc = getComputedStyle(layer).zIndex; } catch (e) {}
      zc = (zc && zc !== 'auto') ? zc : 3;
      var lx = (r.left - hr.left - (host.clientLeft || 0)) + 'px';
      var ly = (r.top - hr.top - (host.clientTop || 0)) + 'px';
      /* нижний канвас: готовые контуры пекутся сюда насовсем */
      if (!dCvs) {
        dCvs = document.createElement('canvas');
        dCvs.className = 'cover-anim-canvas';
        dCvs.style.position = 'absolute';
        dCvs.style.pointerEvents = 'none';
        dCvs.style.display = 'block';
        dCvs.style.zIndex = zc;
        host.appendChild(dCvs);
      }
      /* верхний канвас: только то, что рисуется прямо сейчас */
      if (!cvs) {
        cvs = document.createElement('canvas');
        cvs.className = 'cover-anim-canvas';
        cvs.style.position = 'absolute';
        cvs.style.pointerEvents = 'none';
        cvs.style.display = 'block';
        cvs.style.zIndex = zc;
        host.appendChild(cvs);
      } else if (dCvs.parentElement === cvs.parentElement &&
                 dCvs.nextElementSibling !== cvs) {
        cvs.parentElement.insertBefore(dCvs, cvs);
      }
      if (cvs.width !== W) cvs.width = W;
      if (cvs.height !== H) cvs.height = H;
      cvs.style.left = lx; cvs.style.top = ly;
      cvs.style.width = wpx + 'px'; cvs.style.height = hpx + 'px';
      ctx = cvs.getContext('2d');
      if (dCvs.width !== W) dCvs.width = W;
      if (dCvs.height !== H) dCvs.height = H;
      dCvs.style.left = lx; dCvs.style.top = ly;
      dCvs.style.width = wpx + 'px'; dCvs.style.height = hpx + 'px';
      dctx = dCvs.getContext('2d');
      return true;
    }

    function computeTransform() {
      var v = String(layer.getAttribute('viewBox') || config.viewBox || '0 0 600 800').trim().split(/[\s,]+/).map(Number);
      if (v.length !== 4 || !(v[2] > 0) || !(v[3] > 0)) v = [0, 0, 600, 800];
      var par = String(layer.getAttribute('preserveAspectRatio') || config.par || 'xMidYMid meet');
      var sxi = W / v[2], syi = H / v[3];
      if (/none/i.test(par)) { sx = sxi; sy = syi; }
      else {
        var s = /slice/i.test(par) ? Math.max(sxi, syi) : Math.min(sxi, syi);
        sx = sy = s;
      }
      var ax = /xMin/.test(par) ? 0 : (/xMax/.test(par) ? 1 : 0.5);
      var ay = /YMin/.test(par) ? 0 : (/YMax/.test(par) ? 1 : 0.5);
      tx = (W - v[2] * sx) * ax - v[0] * sx;
      ty = (H - v[3] * sy) * ay - v[1] * sy;
    }

    function removeCanvas() {
      if (cvs && cvs.parentElement) cvs.parentElement.removeChild(cvs);
      if (dCvs && dCvs.parentElement) dCvs.parentElement.removeChild(dCvs);
      cvs = null; ctx = null; dCvs = null; dctx = null;
      W = 0; H = 0;
    }

    function clearDone() {
      if (!dctx) return;
      dctx.setTransform(1, 0, 0, 1, 0, 0);
      dctx.globalAlpha = 1;
      dctx.clearRect(0, 0, W, H);
    }
    var mainDirty = false;
    var ctxDash = false;
    function clearMain() {
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, W, H);
      mainDirty = false;
    }

    /* ---------------- рисование ---------------- */

    /* --- срезы контура полилинией: вместо пунктира на каждом кадре --- */
    function ensureSample(it) {
      if (it.pts || it.sampleFail) return;
      var len = it.len;
      if (!(len > 0.5) || !it.el || !it.el.getPointAtLength) { it.sampleFail = true; return; }
      try {
        if (it.el.nodeName.toLowerCase() === 'path') {
          var d = it.el.getAttribute('d') || '';
          var mm = d.match(/[Mm]/g);
          if (mm && mm.length > 1) { it.sampleFail = true; return; }
        }
      } catch (e) {}
      var n = Math.max(10, Math.min(90, Math.ceil(len / 3.2)));
      var pts = [], cum = [], total = 0, prev = null, i, pt, q, dx, dy;
      try {
        for (i = 0; i <= n; i++) {
          pt = it.el.getPointAtLength(len * (i / n));
          q = [pt.x, pt.y];
          if (prev) {
            dx = q[0] - prev[0]; dy = q[1] - prev[1];
            total += Math.sqrt(dx * dx + dy * dy);
          }
          pts.push(q); cum.push(total); prev = q;
        }
      } catch (e) { it.sampleFail = true; return; }
      if (pts.length < 2 || !(total > 0.01)) { it.sampleFail = true; return; }
      it.pts = pts; it.cum = cum; it.slen = total;
    }
    function locatePt(s, pts, cum) {
      var n = pts.length;
      if (!(s > 0)) return pts[0];
      if (s >= cum[n - 1]) return pts[n - 1];
      var lo = 0, hi = n - 1;
      while (lo + 1 < hi) {
        var mid = (lo + hi) >> 1;
        if (cum[mid] <= s) lo = mid; else hi = mid;
      }
      var d = cum[hi] - cum[lo];
      var f = d > 1e-6 ? (s - cum[lo]) / d : 0;
      return [pts[lo][0] + (pts[hi][0] - pts[lo][0]) * f,
              pts[lo][1] + (pts[hi][1] - pts[lo][1]) * f];
    }
    function strokeSlice(c, it, k0, k1) {
      var pts = it.pts, cum = it.cum;
      if (!pts || pts.length < 2) return false;
      var s0 = k0 * it.slen, s1 = k1 * it.slen;
      if (!(s1 > s0)) return true;
      var a = locatePt(s0, pts, cum);
      var b = locatePt(s1, pts, cum);
      c.beginPath();
      c.moveTo(a[0], a[1]);
      for (var i = 1; i < pts.length - 1; i++) {
        if (cum[i] > s0 && cum[i] < s1) c.lineTo(pts[i][0], pts[i][1]);
      }
      c.lineTo(b[0], b[1]);
      c.stroke();
      return true;
    }
    function strokeGeoSlice(c, g, k0, k1) {
      var TAU = Math.PI * 2;
      if (!(k1 > k0)) return;
      c.beginPath();
      if (g.t === 'line') {
        c.moveTo(g.x1 + (g.x2 - g.x1) * k0, g.y1 + (g.y2 - g.y1) * k0);
        c.lineTo(g.x1 + (g.x2 - g.x1) * k1, g.y1 + (g.y2 - g.y1) * k1);
      } else if (g.t === 'circle') {
        c.arc(g.cx, g.cy, g.r, TAU * k0, TAU * k1);
      } else if (g.t === 'ellipse') {
        c.ellipse(g.cx, g.cy, g.rx, g.ry, 0, TAU * k0, TAU * k1);
      }
      c.stroke();
    }

    function paintPartial(it, p) {
      var k = EASE(clamp(p, 0, 1));
      ctx.globalAlpha = clamp(it.alpha * (it.mode === 'draw' ? 1 : k), 0, 1);
      if (it.fill) { ctx.fillStyle = it.fill; ctx.fill(it.path); }
      if (it.color) {
        ctx.strokeStyle = it.color;
        ctx.lineWidth = Math.max(0.01, it.lw);
        ctx.lineCap = it.cap;
        ctx.lineJoin = it.join;
        if (it.mode === 'draw' && !it.geo) {
          ensureSample(it);
          if (it.pts && strokeSlice(ctx, it, 0, k)) {
            if (ctxDash) { ctx.setLineDash([]); ctx.lineDashOffset = 0; ctxDash = false; }
          } else {
            ctx.setLineDash([it.len, it.len]);
            ctx.lineDashOffset = it.len * (1 - k);
            ctxDash = true;
            ctx.stroke(it.path);
          }
        } else {
          if (ctxDash) { ctx.setLineDash([]); ctx.lineDashOffset = 0; ctxDash = false; }
          if (it.mode === 'draw') strokeGeo(ctx, it.geo, k);
          else ctx.stroke(it.path);
        }
      }
    }

    function paintFull(it) {
      ctx.globalAlpha = clamp(it.alpha, 0, 1);
      if (it.fill) { ctx.fillStyle = it.fill; ctx.fill(it.path); }
      if (it.color) {
        ctx.strokeStyle = it.color;
        ctx.lineWidth = Math.max(0.01, it.lw);
        ctx.lineCap = it.cap;
        ctx.lineJoin = it.join;
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
        ctx.stroke(it.path);
      }
      ctx.globalAlpha = 1;
    }
    function bakeItem(it) {
      if (!dctx) return;
      dctx.setTransform(sx, 0, 0, sy, tx, ty);
      dctx.globalAlpha = clamp(it.alpha, 0, 1);
      if (it.fill) { dctx.fillStyle = it.fill; dctx.fill(it.path); }
      if (it.color) {
        dctx.strokeStyle = it.color;
        dctx.lineWidth = Math.max(0.01, it.lw);
        dctx.lineCap = it.cap;
        dctx.lineJoin = it.join;
        dctx.stroke(it.path);
      }
      dctx.globalAlpha = 1;
      dctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    function sortItems(arr, dir) {
      var a = arr.slice();
      function bb(it) { return it.bbox || { x: 0, y: 0, width: 0, height: 0 }; }
      if (dir === 'dom') return a;
      if (dir === 'reverse') return a.reverse();
      if (dir === 'up') return a.sort(function (x, y) { return bb(y).y - bb(x).y; });
      if (dir === 'left') return a.sort(function (x, y) { return bb(x).x - bb(y).x; });
      if (dir === 'right') return a.sort(function (x, y) { return bb(y).x - bb(x).x; });
      if (dir === 'center') {
        var xs = a.map(function (it) { var b = bb(it); return b.x + b.width / 2; });
        var mid = (Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2;
        return a.sort(function (x, y) {
          var bx = bb(x), by = bb(y);
          return Math.abs((bx.x + bx.width / 2) - mid) - Math.abs((by.x + by.width / 2) - mid);
        });
      }
      return a.sort(function (x, y) { return bb(x).y - bb(y).y; });
    }

    function planIntro(cfg) {
      var stages = [];
      var i, q;
      for (i = 0; i < items.length; i++) if (stages.indexOf(items[i].stage) < 0) stages.push(items[i].stage);
      stages.sort(function (a, b) { return num(a, 0) - num(b, 0); });
      var baseT = performance.now();
      if (!stages.length) return { total: 0, baseT: baseT };
      var total = Math.max(num(cfg.minStageMs, 0) * stages.length, num(cfg.totalMs, 0));
      var step = Math.floor(total / stages.length);
      for (var si = 0; si < stages.length; si++) {
        var n = stages[si];
        var stageStart = si * step;
        var els = [];
        for (q = 0; q < items.length; q++) if (items[q].stage === n) els.push(items[q]);
        if (!els.length) continue;
        var sorted = sortItems(els, stageDir(n));
        var manual = stageStagger(n);
        var nn = sorted.length;
        var stagger = (!isNaN(manual) && manual > 0) ? manual :
          (nn > 1 ? Math.min(num(cfg.staggerMax, 360), (step * num(cfg.gapRatio, 0.15)) / (nn - 1)) : 0);
        var perPath = Math.round(step * num(cfg.durCeilRatio, 0.85));
        var stageEnd = baseT + stageStart + step;
        var pairs = {};
        for (var k = 0; k < sorted.length; k++) {
          var it = sorted[k];
          var start = stageStart + (it.wave || 0) + k * stagger;
          var pair = it.el.getAttribute && it.el.getAttribute('data-pair');
          if (pair) { if (pairs[pair] != null) start = pairs[pair]; else pairs[pair] = start; }
          var left = Math.max(200, stageEnd - (baseT + start));
          it.t0 = baseT + start;
          it.dur = Math.max(200, Math.min(perPath, Math.round(left * 0.95)));
          it.done = false;
          it.prog = 0;
          it.wiped = 0;
        }
      }
      return { total: total, baseT: baseT };
    }

    /* ---------------- кадры ---------------- */

    function paintIntro(now) {
      if (mainDirty) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, W, H);
        mainDirty = false;
      }
      var hasActive = false;
      ctx.setTransform(sx, 0, 0, sy, tx, ty);
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.done) continue;
        var p = (now - it.t0) / it.dur;
        if (p <= 0) continue;
        if (p >= 1) { bakeItem(it); it.done = true; it.prog = 1; continue; }
        it.prog = p;
        paintPartial(it, p);
        hasActive = true;
      }
      if (hasActive) mainDirty = true;
      if (ctxDash) { ctx.setLineDash([]); ctx.lineDashOffset = 0; ctxDash = false; }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
    }

    function frameIntro(now) {
      raf = 0;
      if (!isAlive() || !ctx) { finishRun(); return; }
      if (now < endAt && now - lastPaintAt < 28) {
        raf = requestAnimationFrame(frameIntro);
        return;
      }
      lastPaintAt = now;
      try { paintIntro(now); } catch (e) {
        /* кадр не нарисовался — не оставляем обложку пустой */
        for (var i = 0; i < items.length; i++) {
          if (items[i].done) continue;
          try { bakeItem(items[i]); } catch (e2) {}
          items[i].done = true; items[i].prog = 1;
        }
        finishRun(); return;
      }
      if (now >= endAt) {
        for (var j = 0; j < items.length; j++) {
          if (!items[j].done) {
            try { bakeItem(items[j]); } catch (e3) {}
            items[j].done = true; items[j].prog = 1;
          }
        }
        if (mainDirty) clearMain();
        finishRun(); return;
      }
      raf = requestAnimationFrame(frameIntro);
    }

    /* один раз на старте exit: перекинуть запёкшееся в живой слой */
    function flattenBake() {
      if (!ctx || !dctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(dCvs, 0, 0);
      dctx.setTransform(1, 0, 0, 1, 0, 0);
      dctx.globalAlpha = 1;
      dctx.clearRect(0, 0, W, H);
    }
    function paintExit(now) {
      ctx.setTransform(sx, 0, 0, sy, tx, ty);
      ctx.globalCompositeOperation = 'destination-out';
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var t = now - it.et0;
        if (t <= 0) continue;
        var p = t / it.edur;
        var k = p >= 1 ? 1 : EASE(clamp(p, 0, 1));
        if (k <= it.wiped) continue;
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#000';
        ctx.lineWidth = Math.max(0.01, it.lw) + 0.5;
        ctx.lineCap = it.cap;
        ctx.lineJoin = it.join;
        var k0 = it.wiped;
        if (it.geo) {
          ctx.setLineDash([]);
          ctx.lineDashOffset = 0;
          strokeGeoSlice(ctx, it.geo, k0, k);
        } else {
          ensureSample(it);
          if (it.pts && strokeSlice(ctx, it, k0, k)) {
            ctx.setLineDash([]);
            ctx.lineDashOffset = 0;
          } else {
            ctx.setLineDash([it.len, it.len]);
            ctx.lineDashOffset = -it.len * k;
            ctx.stroke(it.path);
          }
        }
        it.wiped = k;
      }
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      ctx.globalCompositeOperation = 'source-over';
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
    }

    function frameExit(now) {
      raf = 0;
      if (!isAlive() || !ctx) { finishRun(); return; }
      if (now < endAt && now - lastPaintAt < 28) {
        raf = requestAnimationFrame(frameExit);
        return;
      }
      lastPaintAt = now;
      paintExit(now);
      if (now >= endAt) { clearMain(); removeCanvas(); finishRun(); return; }
      raf = requestAnimationFrame(frameExit);
    }

    function finishRun() {
      var r = resolveRun;
      resolveRun = null;
      var m = mode;
      mode = 'idle';
      if (m === 'intro' && cvs) { try { cvs.style.display = 'none'; } catch (e) {} }
      if (r) { try { r(); } catch (e) {} }
      emit('done', { kind: m });
    }

    function stopLoop() {
      if (raf) { try { cancelAnimationFrame(raf); } catch (e) {} raf = 0; }
    }

    /* ---------------- resize (складка/поворот) ---------------- */

    function scheduleResize() {
      if (rzTimer) clearTimeout(rzTimer);
      rzTimer = setTimeout(function () { rzTimer = 0; handleResize(); }, 140);
    }

    function handleResize() {
      if (!cvs) return;
      var oldW = W, oldH = H;
      var rr = layer.getBoundingClientRect();
      var host = layer.parentElement;
      if (!host) return;
      if (rr.width < 1 || rr.height < 1) return;
      var hr = host.getBoundingClientRect();
      var wpx = Math.max(1, rr.width), hpx = Math.max(1, rr.height);
      var coarse = false;
      try { coarse = (global.matchMedia && global.matchMedia('(pointer: coarse)').matches) || (global.innerWidth || 999) <= 900; } catch (e) {}
      var maxDpr = coarse ? 1.5 : 2, maxPx = coarse ? 900000 : 1600000;
      var dpr = Math.min(maxDpr, global.devicePixelRatio || 1);
      while (dpr > 1 && wpx * hpx * dpr * dpr > maxPx) dpr -= 0.25;
      var nW = Math.max(1, Math.round(wpx * dpr));
      var nH = Math.max(1, Math.round(hpx * dpr));
      var pw = parseFloat(cvs.style.width) || 0, ph = parseFloat(cvs.style.height) || 0;
      dbg('resize', oldW + 'x' + oldH + ' -> ' + nW + 'x' + nH + ' mode=' + mode);
      if ((nW === oldW && nH === oldH) || (pw > 0 && ph > 0 && Math.abs(wpx - pw) < 2 && Math.abs(hpx - ph) < 2)) {
        var lx2 = (rr.left - hr.left - (host.clientLeft || 0)) + 'px';
        var ly2 = (rr.top - hr.top - (host.clientTop || 0)) + 'px';
        [cvs, dCvs].forEach(function (c) {
          if (!c) return;
          c.style.left = lx2; c.style.top = ly2;
          c.style.width = wpx + 'px'; c.style.height = hpx + 'px';
        });
        return;
      }
      makeCanvas();
      computeTransform();
      if (dctx) { dctx.setTransform(1, 0, 0, 1, 0, 0); dctx.clearRect(0, 0, W, H); }
      var now = performance.now();
      var i, it;
      for (i = 0; i < items.length; i++) {
        it = items[i];
        if (mode === 'exit') {
          if (it.wiped >= 1) continue;
        } else if (!it.done) continue;
        bakeItem(it);
      }
      if (ctx) {
        if (mode === 'intro') {
          paintIntro(now);
        } else if (mode === 'exit') {
          flattenBake();
          /* стёртое до смены размера — стираем заново */
          ctx.setTransform(sx, 0, 0, sy, tx, ty);
          ctx.globalCompositeOperation = 'destination-out';
          for (i = 0; i < items.length; i++) {
            var w = items[i].wiped;
            if (!(w > 0) || w >= 1) continue;
            ctx.globalAlpha = 1;
            ctx.strokeStyle = '#000';
            ctx.lineWidth = Math.max(0.01, items[i].lw) + 0.5;
            ctx.lineCap = items[i].cap;
            ctx.lineJoin = items[i].join;
            if (items[i].geo) {
              ctx.setLineDash([]);
              ctx.lineDashOffset = 0;
              strokeGeoSlice(ctx, items[i].geo, 0, w);
            } else {
              ensureSample(items[i]);
              if (items[i].pts && strokeSlice(ctx, items[i], 0, w)) {
                ctx.setLineDash([]);
                ctx.lineDashOffset = 0;
              } else {
                ctx.setLineDash([items[i].len, items[i].len]);
                ctx.lineDashOffset = -items[i].len * w;
                ctx.stroke(items[i].path);
              }
            }
          }
          ctx.setLineDash([]);
          ctx.lineDashOffset = 0;
          ctx.globalCompositeOperation = 'source-over';
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalAlpha = 1;
          paintExit(now);
        } else {
          clearMain();
          if (cvs) cvs.style.display = 'none';
        }
      }
    }
    function watchResize() {
      if (ro) return;
      if (global.ResizeObserver) {
        try {
          ro = new ResizeObserver(function () { scheduleResize(); });
          ro.observe(layer);
          return;
        } catch (e) { ro = null; }
      }
      global.addEventListener('resize', scheduleResize);
    }

    /* ---------------- API ---------------- */

    function mount() {
      dbg('mount', String(layer.id || ''));
      var parsed = parseMarkup(markup, config.viewBox, config.par);
      if (!parsed) {
        try { layer.innerHTML = String(markup || ''); } catch (e) {}
        emit('error', { error: 'parse' });
        return api;
      }
      layer.setAttribute('viewBox', parsed.viewBox);
      layer.setAttribute('preserveAspectRatio', parsed.par);
      layer.innerHTML = parsed.inner;
      try { autoStage(layer); } catch (e) {}
      collect();
      layer.style.visibility = 'hidden';
      layer.style.opacity = '0';
      makeCanvas();
      computeTransform();
      watchResize();
      if (ctx) clearMain();
      if (cvs) { try { cvs.style.display = 'none'; } catch (e) {} }
      return api;
    }

    function intro(over) {
      dbg('intro', 'items=' + items.length);
      revive();
      stopLoop();
      if (resolveRun) { var old = resolveRun; resolveRun = null; try { old(); } catch (e) {} }
      if (!cvs) makeCanvas();
      if (!ctx || !items.length) return Promise.resolve();
      lastPaintAt = 0;
      if (cvs) cvs.style.display = 'block';
      watchResize();
      mainDirty = false;
      computeTransform();
      clearDone();
      var cfg = Object.assign({}, PRESETS[config.preset] || PRESETS.intro, over || {});
      var plan = planIntro(cfg);
      mode = 'intro';
      endAt = plan.baseT + plan.total + 60;
      return new Promise(function (resolve) {
        resolveRun = resolve;
        raf = requestAnimationFrame(frameIntro);
      });
    }

    function exit(over) {
      dbg('exit');
      revive();
      stopLoop();
      if (!cvs || !ctx || !items.length) return Promise.resolve();
      lastPaintAt = 0;
      var cfg = Object.assign({}, PRESETS.exit || {}, over || {});
      var totalReq = num(cfg.totalMs, 0);
      var erase = Math.max(80, num(cfg.eraseBase, 600));
      if (totalReq > 0 && erase > totalReq * 0.65) erase = Math.max(180, Math.round(totalReq * 0.55));
      var n = items.length, i;
      var stepMs = 12;
      if (totalReq > 0 && n > 1 && (n - 1) * stepMs + erase + 40 > totalReq) {
        stepMs = Math.max(1.5, (totalReq - erase - 40) / (n - 1));
      }
      var baseT = performance.now();
      for (i = 0; i < n; i++) { items[i].et0 = baseT + i * stepMs; items[i].edur = erase; items[i].wiped = 0; }
      for (i = 0; i < n; i++) { if (!items[i].done) { bakeItem(items[i]); items[i].done = true; } }
      flattenBake();
      if (cvs) cvs.style.display = 'block';
      mode = 'exit';
      endAt = baseT + (n - 1) * stepMs + erase + 80;
      return new Promise(function (resolve) {
        resolveRun = resolve;
        raf = requestAnimationFrame(frameExit);
      });
    }

    function stop() {
      dbg('stop');
      token++;
      stopLoop();
      if (rzTimer) { clearTimeout(rzTimer); rzTimer = 0; }
      if (ro) { try { ro.disconnect(); } catch (e) {} ro = null; }
      try { global.removeEventListener('resize', scheduleResize); } catch (e) {}
      removeCanvas();
      try { layer.style.removeProperty('visibility'); layer.style.removeProperty('opacity'); } catch (e) {}
      if (resolveRun) { var r = resolveRun; resolveRun = null; try { r(); } catch (e) {} }
      mode = 'idle';
      return Promise.resolve();
    }

    function reset() {
      dbg('reset');
      stopLoop();
      if (dctx) clearDone();
      for (var i = 0; i < items.length; i++) { items[i].done = false; items[i].prog = 0; items[i].wiped = 0; }
      if (ctx) clearMain();
      mode = 'idle';
      return api;
    }

    function destroy() {
      dbg('destroy');
      stopLoop();
      removeCanvas();
      try { layer.innerHTML = ''; } catch (e) {}
      return api;
    }

    function on(name, fn) {
      if (!handlers[name]) handlers[name] = [];
      handlers[name].push(fn);
      return api;
    }

    var api = { mount: mount, intro: intro, exit: exit, stop: stop, reset: reset, destroy: destroy, on: on };
    return api;
  }

  /* ---------------- validate / hud ---------------- */

  function validate(markup) {
    var problems = [];
    var parsed = parseMarkup(markup, '0 0 200 200', 'xMidYMid meet');
    if (!parsed) { problems.push({ level: 'err', msg: 'не разобрать разметку' }); return problems; }
    problems.push({ level: 'ok', msg: 'viewBox ' + parsed.viewBox });
    var tmp = document.createElement('div');
    tmp.innerHTML = '<svg>' + parsed.inner + '</svg>';
    var svg = tmp.querySelector('svg');
    var seen = {};
    if (svg) {
      var els = svg.querySelectorAll('[data-stage]');
      for (var i = 0; i < els.length; i++) seen[els[i].getAttribute('data-stage')] = 1;
    }
    var n = Object.keys(seen).length;
    if (!n) problems.push({ level: 'warn', msg: 'нет data-stage' });
    else problems.push({ level: 'ok', msg: 'стадий: ' + n });
    return problems;
  }

  function hud(layer, problems) {
    var host = layer.parentElement || document.body;
    var box = document.createElement('div');
    box.style.cssText =
      'position:absolute;top:8px;left:8px;z-index:99999;max-width:340px;padding:8px 10px;' +
      'background:rgba(15,15,30,.88);color:#e8e8ff;font:12px/1.5 ui-monospace,monospace;' +
      'border-radius:8px;pointer-events:none;white-space:pre-wrap;box-shadow:0 4px 20px rgba(0,0,0,.4)';
    box.textContent = problems.map(function (p) {
      var icon = p.level === 'err' ? '✗ ' : p.level === 'warn' ? '⚠ ' : p.level === 'ok' ? '✓ ' : 'ℹ ';
      return icon + p.msg;
    }).join('\n');
    host.appendChild(box);
    setTimeout(function () { box.remove(); }, 14000);
  }

  global.CoverAnim = { create: create, validate: validate, hud: hud, PRESETS: PRESETS };
})(window);
