// 首帧前应用主题，避免亮暗闪烁，并同步更新 iOS 状态栏 theme-color
(() => {
  try {
    const t = localStorage.getItem("pilot.theme") || "system";
    const dark =
      t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const tc = document.querySelector('meta[name="theme-color"]');
    if (tc) tc.setAttribute("content", dark ? "#0f0d14" : "#f6f2ea");
  } catch (_e) {}
})();
