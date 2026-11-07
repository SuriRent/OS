// Hidden admin entrance: press and hold in the middle of the screen for 5 seconds.
// Runs inside the web page (passive listeners), so it never blocks the webapp's own buttons/menus.
// While holding, a small ring under the finger fills up (shown after a short delay, so normal
// taps by customers show nothing).

export const ADMIN_HOLD_MSG = "__surirent_admin_hold";
export const ADMIN_HOLD_MS = 5000;
const RING_DELAY_MS = 600;

export const ADMIN_HOLD_JS = `
(function(){
  if (window.__srAdminHold) return; window.__srAdminHold = true;
  var HOLD = ${ADMIN_HOLD_MS}, DELAY = ${RING_DELAY_MS}, R = 26, C = 2 * Math.PI * R;
  var timer = null, raf = null, ring = null, arc = null, start = 0, sx = 0, sy = 0;

  function makeRing(x, y){
    var ns = "http://www.w3.org/2000/svg";
    ring = document.createElementNS(ns, "svg");
    ring.setAttribute("width", "72"); ring.setAttribute("height", "72");
    ring.setAttribute("viewBox", "0 0 72 72");
    ring.style.cssText = "position:fixed;left:" + (x - 36) + "px;top:" + (y - 96) + "px;z-index:2147483647;pointer-events:none;";
    var bg = document.createElementNS(ns, "circle");
    bg.setAttribute("cx", "36"); bg.setAttribute("cy", "36"); bg.setAttribute("r", String(R));
    bg.setAttribute("fill", "rgba(11,18,32,0.75)"); bg.setAttribute("stroke", "rgba(255,255,255,0.25)"); bg.setAttribute("stroke-width", "6");
    arc = document.createElementNS(ns, "circle");
    arc.setAttribute("cx", "36"); arc.setAttribute("cy", "36"); arc.setAttribute("r", String(R));
    arc.setAttribute("fill", "none"); arc.setAttribute("stroke", "#F26B1D"); arc.setAttribute("stroke-width", "6");
    arc.setAttribute("stroke-linecap", "round"); arc.setAttribute("transform", "rotate(-90 36 36)");
    arc.setAttribute("stroke-dasharray", String(C)); arc.setAttribute("stroke-dashoffset", String(C));
    ring.appendChild(bg); ring.appendChild(arc);
    (document.body || document.documentElement).appendChild(ring);
  }
  function tick(){
    var p = Math.min(1, (Date.now() - start) / HOLD);
    if (!ring && Date.now() - start >= DELAY) makeRing(sx, sy);
    if (arc) arc.setAttribute("stroke-dashoffset", String(C * (1 - p)));
    if (p < 1) raf = requestAnimationFrame(tick);
  }
  function cancel(){
    if (timer) { clearTimeout(timer); timer = null; }
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    if (ring && ring.parentNode) ring.parentNode.removeChild(ring);
    ring = null; arc = null;
  }
  function inCenter(x, y){
    var w = window.innerWidth, h = window.innerHeight;
    return x > w * 0.3 && x < w * 0.7 && y > h * 0.3 && y < h * 0.7;
  }
  document.addEventListener("touchstart", function(e){
    cancel();
    if (e.touches.length !== 1) return;
    var t = e.touches[0];
    if (!inCenter(t.clientX, t.clientY)) return;
    sx = t.clientX; sy = t.clientY; start = Date.now();
    raf = requestAnimationFrame(tick);
    timer = setTimeout(function(){
      timer = null;
      cancel();
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({ type: "${ADMIN_HOLD_MSG}" }));
    }, HOLD);
  }, { passive: true, capture: true });
  document.addEventListener("touchmove", function(e){
    var t = e.touches[0];
    if (!t || Math.abs(t.clientX - sx) > 30 || Math.abs(t.clientY - sy) > 30) cancel();
  }, { passive: true, capture: true });
  document.addEventListener("touchend", cancel, { passive: true, capture: true });
  document.addEventListener("touchcancel", cancel, { passive: true, capture: true });
})();
true;
`;
