// Matches the Android status bar to the top colour of the loaded web page,
// so it blends with both the kiosk (orange) and the beheer (light) screens.

export const STATUSBAR_MSG = "__surirent_statusbar";

// Injected into the WebView: samples the background just below the top edge
// and reports it whenever it changes (SPA navigation included).
export const STATUSBAR_HOOK_JS = `
(function(){
  if (window.__srStatusBarHook) return; window.__srStatusBarHook = true;
  var last = "";
  function colorOf(el){
    while (el && el.nodeType === 1) {
      var s = getComputedStyle(el);
      var c = s.backgroundColor;
      if (c && c !== "transparent" && !/rgba\\([^)]*,\\s*0\\)$/.test(c)) return c;
      var m = (s.backgroundImage || "").match(/rgba?\\([^)]*\\)|#[0-9a-fA-F]{3,8}/);
      if (m) return m[0];
      el = el.parentElement;
    }
    return "rgb(255, 255, 255)";
  }
  function check(){
    try {
      var el = document.elementFromPoint(Math.round(window.innerWidth / 2), 2) || document.body;
      var c = colorOf(el);
      if (c !== last && window.ReactNativeWebView) {
        last = c;
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: "${STATUSBAR_MSG}", color: c }));
      }
    } catch (e) {}
  }
  setInterval(check, 600);
  check();
})();
true;
`;

export function parseStatusBarMessage(data: string): string | null {
  if (!data.includes(STATUSBAR_MSG)) return null;
  try {
    const msg = JSON.parse(data);
    return msg?.type === STATUSBAR_MSG && typeof msg.color === "string" ? msg.color : null;
  } catch {
    return null;
  }
}

// true when the colour is light → use dark icons.
export function isLightColor(color: string): boolean {
  let r = 255, g = 255, b = 255;
  const rgb = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (rgb) {
    [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  } else if (color.startsWith("#")) {
    let h = color.slice(1);
    if (h.length === 3) h = h.split("").map((x) => x + x).join("");
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  return 0.299 * r + 0.587 * g + 0.114 * b > 160;
}
