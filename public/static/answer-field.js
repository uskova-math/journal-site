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

  function createForm(key, practice, refresh) {
    const form = document.createElement("form");
    form.className = "answer-form";
    const input = document.createElement("input");
    const check = document.createElement("button");
    check.type = "submit";
    check.className = "primary";
    check.textContent = "Проверить";
    const reveal = document.createElement("button");
    reveal.type = "button";
    reveal.textContent = "Посмотреть ответ";
    const status = document.createElement("p");
    status.className = "answer-status";
    status.setAttribute("role", "status");
    const answer = document.createElement("p");
    answer.className = "answer-status answer-key";
    answer.setAttribute("role", "status");
    answer.hidden = true;
    function syncReveal() {
      reveal.hidden = !practice.reveal || !answer.hidden || (practice.savesProgress && !practice.revealable.has(key));
    }
    if (practice.solved.has(key)) status.textContent = "✓ Решено";
    syncReveal();
    form.append(createField(input), check, reveal, status, answer);
    form.onsubmit = async event => {
      event.preventDefault();
      if (check.disabled || !input.value.trim()) return;
      check.disabled = reveal.disabled = true;
      try {
        const result = await practice.check(key, input.value);
        if (practice.savesProgress) {
          if (result.solved) practice.solved.add(key);
          if (result.canReveal) practice.revealable.add(key);
          else practice.revealable.delete(key);
        }
        status.className = "answer-status " + (result.correct ? "correct" : "incorrect");
        if (result.correct) {
          status.textContent = result.viewed ? "✓ Верно после просмотра ответа." :
            practice.savesProgress ? "✓ Верно. Результат сохранён." : "✓ Верно.";
        } else {
          status.textContent = "Ответ пока неверный. Попробуйте ещё раз.";
          if (practice.savesProgress && !result.solved && !result.canReveal) status.textContent += " После трёх ошибок можно посмотреть ответ.";
        }
        syncReveal();
        refresh();
      } catch {
        status.className = "answer-status incorrect";
        status.textContent = "Проверка временно недоступна. Попробуйте ещё раз.";
      } finally {
        status.hidden = false;
        check.disabled = reveal.disabled = false;
      }
    };
    reveal.onclick = async () => {
      if (reveal.disabled) return;
      check.disabled = reveal.disabled = true;
      try {
        const result = await practice.reveal(key);
        const value = result.answer;
        answer.textContent = "Правильный ответ: " + (/^-?\d+\.\d+$/.test(value) ? value.replace(".", ",") : value);
        answer.hidden = false;
        status.hidden = true;
        syncReveal();
      } catch {
        status.hidden = false;
        status.textContent = "Не удалось показать ответ. Обновите страницу и попробуйте ещё раз.";
      } finally {
        check.disabled = reveal.disabled = false;
      }
    };
    return form;
  }
  window.HelenMathAnswer = {createForm};
})();
