/* =========================================================
   GameHost — изолированный запуск игр через iframe.
   Контракт:
     parent → game:   { type:'game:init', config } | { type:'game:exit' }
     game → parent:   { type:'game:ready' } | { type:'game:win' } |
                      { type:'game:lose' } | { type:'game:exit' }
   ========================================================= */
(function () {
  var overlay = null, frame = null;
  var GAMES_BASE = window.__GAMES_BASE__ || (function () {
    try {
      var cs = document.currentScript;
      if (cs && cs.src) return cs.src.replace(/[?#].*$/, "").replace(/[^/]*$/, "");
    } catch (e) {}
    return (location.protocol === "file:" || /\.github\.io$/i.test(location.hostname)) ? "games/" : "/api/games/";
  })();
  var currentResolve = null, currentId = null, configs = {};

  function ensureDom() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.id = 'gameHostOverlay';
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:1001;display:none;background:#000;';
    frame = document.createElement('iframe');
    frame.id = 'gameHostFrame'; frame.allowFullscreen = true;
    frame.setAttribute('allow', 'autoplay; fullscreen');
    frame.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;border:0;';
    overlay.appendChild(frame);
    document.body.appendChild(overlay);
  }

  function finish(result) {
    var r = currentResolve; currentResolve = null; currentId = null;
    if (overlay) overlay.style.display = 'none';
    if (frame) frame.src = 'about:blank';
    try {
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
    } catch (e) {}
    if (r) r(result);
  }

  window.addEventListener('message', function (e) {
    var msg = e.data || {};
    if (typeof msg.type !== 'string') return;
    if (msg.type.indexOf('game:') !== 0) return;
    if (!currentId) return;

    if (msg.type === 'game:ready') {
      frame && frame.contentWindow &&
        frame.contentWindow.postMessage(
          { type: 'game:init', config: configs[currentId] || {} }, '*'
        );
    } else if (msg.type === 'game:win') {
      finish('win');
    } else if (msg.type === 'game:lose') {
      finish('lose');
    } else if (msg.type === 'game:exit') {
      finish('exit');
    }
  });

  window.GameHost = {
    open: function (id, config) {
      ensureDom();
      configs[id] = config || {};
      return new Promise(function (resolve) {
        if (currentResolve) finish('reopen');
        currentResolve = resolve;
        currentId = id;
        overlay.style.display = 'block';
        frame.setAttribute('allowfullscreen', '');
        try {
          if (overlay.requestFullscreen) overlay.requestFullscreen().catch(function () {});
          else if (overlay.webkitRequestFullscreen) overlay.webkitRequestFullscreen();
        } catch (e) {}
        frame.src = GAMES_BASE + id + '/game.html?ts=' + Date.now();
      });
    },
    close: function () { finish('exit'); },
    get isOpen() { return !!currentId; },
  };
})();