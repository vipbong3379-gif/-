/* ==========================================================================
   매트릭 (Metric) — 얼굴 없는 빛의 구체
   Canvas 2D. 상태: idle / listening / thinking / speaking
   정적 모드(모션 민감)에서는 한 프레임만 그립니다.
   ========================================================================== */
(function (root) {
  'use strict';

  var COLORS = {
    core: '#FFE3B0',
    amber: '#F59E0B',
    deep: '#D97706',
    ember: '#9A4E08',
    ring: '255, 246, 232'
  };

  function create(canvas, options) {
    options = options || {};
    var ctx = canvas.getContext('2d');
    var dpr = Math.max(1, Math.min(2.5, window.devicePixelRatio || 1));
    var width = 0;
    var height = 0;
    var raf = null;
    var running = false;
    var state = 'idle';
    var staticMode = !!options.staticMode;
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var start = performance.now();
    var energy = 0;
    var lastEnergyAt = 0;
    var listenStart = 0;
    var stateChangedAt = performance.now();
    var destroyed = false;

    function resize() {
      var rect = canvas.getBoundingClientRect();
      var size = Math.max(80, Math.min(rect.width || 260, rect.height || 260));
      dpr = Math.max(1, Math.min(2.5, window.devicePixelRatio || 1));
      width = size;
      height = size;
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (staticMode || reduced) render(performance.now(), true);
    }

    function easeInOut(t) { return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t; }

    // 캔버스 가장자리보다 안쪽에서 빛이 완전히 0이 되도록 하는 한계 반지름입니다.
    // (이게 없으면 빛이 사각형 캔버스 경계에서 잘려 흐린 사각 테두리가 보입니다.)
    function edgeRadius() {
      return Math.max(1, Math.min(width, height) / 2 - 1);
    }

    function drawGlow(cx, cy, r, alpha) {
      var outer = Math.min(r * 2.7, edgeRadius());
      var g = ctx.createRadialGradient(cx, cy, Math.min(r * 0.2, outer * 0.5), cx, cy, outer);
      g.addColorStop(0, 'rgba(245, 158, 11, ' + (0.20 * alpha) + ')');
      g.addColorStop(0.45, 'rgba(217, 119, 6, ' + (0.09 * alpha) + ')');
      g.addColorStop(0.75, 'rgba(217, 119, 6, ' + (0.03 * alpha) + ')');
      g.addColorStop(1, 'rgba(217, 119, 6, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, outer, 0, Math.PI * 2);
      ctx.fill();
    }

    function drawSphere(cx, cy, r, t, pulse) {
      // 바깥 테두리의 어두운 림
      var rim = ctx.createRadialGradient(cx, cy, r * 0.72, cx, cy, r * 1.02);
      rim.addColorStop(0, 'rgba(0,0,0,0)');
      rim.addColorStop(1, 'rgba(62, 32, 6, 0.55)');
      ctx.fillStyle = rim;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.02, 0, Math.PI * 2);
      ctx.fill();

      // 본체: 위쪽이 밝고 아래쪽이 깊은 앰버
      var body = ctx.createRadialGradient(cx - r * 0.22, cy - r * 0.28, r * 0.08, cx, cy, r);
      body.addColorStop(0, COLORS.core);
      body.addColorStop(0.32, '#FBBF4A');
      body.addColorStop(0.68, COLORS.amber);
      body.addColorStop(0.9, COLORS.deep);
      body.addColorStop(1, '#8A4206');
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      // 중심의 따뜻한 심지
      var heartR = r * (0.46 + 0.04 * pulse);
      var heart = ctx.createRadialGradient(cx - r * 0.06, cy - r * 0.1, 0, cx, cy, heartR);
      heart.addColorStop(0, 'rgba(255, 244, 214, 0.92)');
      heart.addColorStop(0.35, 'rgba(255, 214, 138, 0.55)');
      heart.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = heart;
      ctx.beginPath();
      ctx.arc(cx, cy, heartR, 0, Math.PI * 2);
      ctx.fill();

      // 표면의 느린 흐름 (유리·물 느낌)
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.98, 0, Math.PI * 2);
      ctx.clip();
      var swirlX = cx + Math.cos(t * 0.36) * r * 0.42;
      var swirlY = cy + Math.sin(t * 0.29 + 1.1) * r * 0.38;
      var swirl = ctx.createRadialGradient(swirlX, swirlY, 0, swirlX, swirlY, r * 0.85);
      swirl.addColorStop(0, 'rgba(255, 236, 196, 0.20)');
      swirl.addColorStop(0.6, 'rgba(255, 200, 120, 0.05)');
      swirl.addColorStop(1, 'rgba(255, 200, 120, 0)');
      ctx.fillStyle = swirl;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      ctx.restore();

      // 얇은 하이라이트
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(255, 252, 240, 0.22)';
      ctx.lineWidth = Math.max(0.8, r * 0.012);
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.94, -2.5, -1.15);
      ctx.stroke();

      ctx.globalCompositeOperation = 'source-over';
    }

    function drawRing(cx, cy, radius, alpha, lineWidth) {
      if (alpha <= 0.002) return;
      // 캔버스 경계에 닿기 전에 서서히 사라지게 해서 선이 뚜둑 끊기지 않게 합니다.
      var maxR = edgeRadius();
      var fade = (maxR - radius) / (maxR * 0.22);
      if (fade <= 0) return;
      alpha *= Math.min(1, fade);
      if (alpha <= 0.002) return;
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(' + COLORS.ring + ', ' + alpha + ')';
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';
    }

    function render(now, force) {
      if (!width) return;
      var t = (now - start) / 1000;
      var cx = width / 2;
      var cy = height / 2;
      var base = Math.min(width, height) * 0.30;

      var pulse = Math.sin((t / 3.6) * Math.PI * 2);
      var breath = 1 + 0.035 * pulse;
      var r = base * breath;
      var glowAlpha = 1;
      var ringSets = [];
      var i;

      if (state === 'thinking') {
        var since = (now - stateChangedAt) / 1000;
        r = base * (0.90 + 0.02 * Math.sin(t * 2.1));
        glowAlpha = 0.85;
        for (i = 0; i < 2; i++) {
          var rr = r * (1.16 + i * 0.10);
          ringSets.push({ radius: rr, alpha: 0.16 - i * 0.04, width: 1 });
        }
        ringSets.push({ radius: r * (1.06 + 0.03 * Math.sin(t * 1.4)), alpha: 0.10 + 0.05 * Math.max(0, Math.sin(since * 1.2)), width: 1 });
      } else if (state === 'listening') {
        r = base * (1.0 + 0.02 * Math.sin(t * 2.4));
        glowAlpha = 1.1;
        for (i = 0; i < 3; i++) {
          var p = ((t * 0.32 + i / 3) % 1);
          var e = easeInOut(p);
          ringSets.push({
            radius: r * (1.12 + e * 1.05),
            alpha: 0.26 * (1 - p),
            width: 1.2
          });
        }
        ringSets.push({ radius: r * 1.18, alpha: 0.22, width: 1 });
      } else if (state === 'speaking') {
        energy = Math.max(0, energy * 0.92);
        var idleWave = 0.5 + 0.5 * Math.sin(t * 7.5);
        var live = (now - lastEnergyAt < 400) ? energy : 0.25 + 0.2 * idleWave;
        r = base * (1 + 0.012 * Math.sin(t * 8.2) + 0.035 * live);
        glowAlpha = 1 + 0.35 * live;
        for (i = 0; i < 3; i++) {
          var wob = 0.012 * Math.sin(t * (5 + i * 1.7) + i) + 0.02 * live * Math.sin(t * (7 + i * 2.3) + i * 2);
          ringSets.push({
            radius: r * (1.22 + i * 0.14 + wob),
            alpha: 0.18 + 0.10 * live - i * 0.03,
            width: 1.1 + (i === 0 ? 0.4 : 0)
          });
        }
      } else {
        // idle
        r = base * breath;
        glowAlpha = 0.9 + 0.1 * pulse;
        for (i = 0; i < 3; i++) {
          var drift = 0.014 * Math.sin(t * 0.55 + i * 1.9);
          ringSets.push({
            radius: r * (1.24 + i * 0.13 + drift),
            alpha: 0.14 - i * 0.03 + 0.03 * Math.max(0, pulse),
            width: 1
          });
        }
      }

      ctx.clearRect(0, 0, width, height);
      drawGlow(cx, cy, r, glowAlpha);

      if (state === 'listening') {
        // 아래로 퍼지는 빛의 반사 (캔버스 안에서 완전히 사라지게)
        var floorY = cy + r * 1.15;
        var floorR = Math.min(r * 1.15, height - 2 - floorY);
        if (floorR > 8) {
          var floor = ctx.createRadialGradient(cx, floorY, 0, cx, floorY, floorR);
          floor.addColorStop(0, 'rgba(245, 158, 11, 0.10)');
          floor.addColorStop(1, 'rgba(245, 158, 11, 0)');
          ctx.fillStyle = floor;
          ctx.beginPath();
          ctx.arc(cx, floorY, floorR, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      for (i = 0; i < ringSets.length; i++) {
        drawRing(cx, cy, ringSets[i].radius, ringSets[i].alpha, ringSets[i].width);
      }
      drawSphere(cx, cy, r, t, pulse);

      if (force) {
        // 정적 모드의 단일 프레임은 여기서 끝납니다.
      }
    }

    function loop(now) {
      if (destroyed) return;
      render(now, false);
      raf = window.requestAnimationFrame(loop);
    }

    function startLoop() {
      if (running || destroyed) return;
      running = true;
      start = performance.now();
      raf = window.requestAnimationFrame(loop);
    }

    function stopLoop() {
      running = false;
      if (raf) window.cancelAnimationFrame(raf);
      raf = null;
    }

    function refreshMotion() {
      if (staticMode || reduced) {
        stopLoop();
        render(performance.now(), true);
      } else if (!document.hidden) {
        startLoop();
      }
    }

    function setState(next) {
      if (next === state) return;
      state = next;
      stateChangedAt = performance.now();
      if (next === 'listening') listenStart = performance.now();
      if (next === 'speaking') {
        energy = 0.4;
        lastEnergyAt = performance.now();
      }
      if (staticMode || reduced) render(performance.now(), true);
    }

    function setLevel(level) {
      energy = Math.max(0, Math.min(1, level));
      lastEnergyAt = performance.now();
    }

    function setStaticMode(on) {
      staticMode = !!on;
      refreshMotion();
    }

    function handleVisibility() {
      if (document.hidden) stopLoop();
      else refreshMotion();
    }

    var ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(function () { resize(); });
      ro.observe(canvas);
    } else {
      window.addEventListener('resize', resize);
    }
    document.addEventListener('visibilitychange', handleVisibility);

    resize();
    refreshMotion();
    render(performance.now(), true);

    return {
      setState: setState,
      setLevel: setLevel,
      setStaticMode: setStaticMode,
      resize: resize,
      destroy: function () {
        destroyed = true;
        stopLoop();
        if (ro) ro.disconnect();
        else window.removeEventListener('resize', resize);
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }

  root.MetricOrb = { create: create };
})(typeof window !== 'undefined' ? window : this);
