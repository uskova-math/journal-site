(() => {
  "use strict";

  function createField(input) {
    input.inputMode = "text";
    input.autocomplete = "off";
    input.autocapitalize = "none";
    input.setAttribute("autocorrect", "off");
    input.spellcheck = false;
    input.maxLength = 120;
    input.required = true;
    const label = document.createElement("label");
    label.append("Ваш ответ", input);
    return label;
  }

  window.HelenMathAnswer = {createField};
})();
