// Hidden admin entrance: press and hold in the middle of the screen for 5 seconds.
// Runs inside the web page (passive listeners), so it never blocks the webapp's own buttons/menus.

export const ADMIN_HOLD_MSG = "__surirent_admin_hold";
export const ADMIN_HOLD_MS = 5000;

export const ADMIN_HOLD_JS = `
(function(){
  if (window.__srAdminHold) return; window.__srAdminHold = true;
  var timer = null, sx = 0, sy = 0;
  function cancel(){ if (timer) { clearTimeout(timer); timer = null; } }
  function inCenter(x, y){
    var w = window.innerWidth, h = window.innerHeight;
    return x > w * 0.3 && x < w * 0.7 && y > h * 0.3 && y < h * 0.7;
  }
  document.addEventListener("touchstart", function(e){
    cancel();
    if (e.touches.length !== 1) return;
    var t = e.touches[0];
    if (!inCenter(t.clientX, t.clientY)) return;
    sx = t.clientX; sy = t.clientY;
    timer = setTimeout(function(){
      timer = null;
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({ type: "${ADMIN_HOLD_MSG}" }));
    }, ${ADMIN_HOLD_MS});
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
