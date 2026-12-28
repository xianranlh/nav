/* One search control for the homepage, dialogs and dynamically mounted panels. */
(function () {
  "use strict";
  const selector = ".nav-search[data-search-field]";
  const mounted = new WeakSet();

  function sync(input) {
    const field = input?.closest(selector);
    const clear = field?.querySelector(".nav-search__clear");
    if (!clear) return;
    clear.hidden = !input.value;
    clear.disabled = input.disabled || input.readOnly;
  }

  function mount(scope = document) {
    const fields = [...scope.querySelectorAll(selector)];
    if (scope.matches?.(selector)) fields.unshift(scope);
    for (const field of fields) {
      const input = field.querySelector("input");
      if (!input) continue;
      if (mounted.has(field)) { sync(input); continue; }
      mounted.add(field);
      input.classList.add("nav-search__input");
      const icon = document.createElement("span");
      icon.className = "nav-search__icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = AstralIcons.markup("search");
      field.prepend(icon);

      let clear = field.querySelector(".nav-search__clear");
      if (!clear) {
        clear = document.createElement("button");
        clear.type = "button";
        clear.className = "nav-search__clear";
        clear.setAttribute("aria-label", "清除搜索内容");
        clear.innerHTML = AstralIcons.markup("close");
        input.after(clear);
      }
      if (input.id) clear.setAttribute("aria-controls", input.id);
      clear.addEventListener("click", () => {
        if (input.disabled || input.readOnly) return;
        input.value = "";
        sync(input);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus({ preventScroll: true });
      });
      for (const event of ["input", "change", "focus"]) input.addEventListener(event, () => sync(input));
      new MutationObserver(() => sync(input)).observe(input, { attributes: true, attributeFilter: ["disabled", "readonly"] });
      input.form?.addEventListener("reset", () => requestAnimationFrame(() => sync(input)));
      sync(input);
    }
  }

  window.NavSearch = { mount, sync };
  mount();
})();
