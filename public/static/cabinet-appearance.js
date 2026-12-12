(() => {
  const key = document.currentScript.dataset.storage;
  const system = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  function read() {
    try { return JSON.parse(localStorage.getItem(key)) || {}; }
    catch { return {}; }
  }
  let settings = read();
  const colorChoice = () => ["light", "dark"].includes(settings.color) ? settings.color : "system";
  function apply() {
    const color = colorChoice();
    root.dataset.cabinetColor = color === "system" ? (system.matches ? "dark" : "light") : color;
    root.dataset.cabinetSeason = settings.festive === true ? "new-year" : "";
    document.dispatchEvent(new Event("cabinet-appearance"));
  }
  apply();
  system.addEventListener("change", apply);
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) { settings = read(); apply(); }
  });
  document.addEventListener("DOMContentLoaded", () => {
    const dialog = document.querySelector("#appearance");
    const color = dialog.querySelector("#appearance-color");
    const festive = dialog.querySelector("#appearance-festive");
    document.addEventListener("click", event => {
      if (!event.target.closest(".appearance-open")) return;
      color.value = colorChoice();
      festive.checked = settings.festive === true;
      dialog.showModal();
    });
    dialog.addEventListener("change", () => {
      settings = { color: color.value, festive: festive.checked };
      apply();
      try { localStorage.setItem(key, JSON.stringify(settings)); }
      catch {}
    });
  });
})();
