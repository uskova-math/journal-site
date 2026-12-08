(() => {
  "use strict";

  function createMinusButton(input) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "answer-minus";
    button.textContent = "−";
    button.title = "Добавить или убрать минус";
    button.setAttribute("aria-label", button.title);
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", () => {
      input.focus({preventScroll:true});
      const negative = /^[-−]/.test(input.value);
      if (!negative && input.maxLength >= 0 && input.value.length >= input.maxLength) return;
      const start = input.selectionStart, end = input.selectionEnd;
      const shift = negative ? -1 : 1;
      input.setRangeText(negative ? "" : "-", 0, negative ? 1 : 0);
      input.setSelectionRange(Math.max(0, start + shift), Math.max(0, end + shift));
      input.dispatchEvent(new Event("input", {bubbles:true}));
    });
    return button;
  }

  function createField(input) {
    input.autocomplete = "off";
    input.maxLength = 120;
    input.required = true;
    const label = document.createElement("label");
    label.append("Ваш ответ", input);
    const field = document.createElement("div");
    field.className = "answer-entry";
    field.append(label, createMinusButton(input));
    return field;
  }

  window.HelenMathAnswer = {createField, createMinusButton};
})();
