(() => {
  "use strict";
  const sources = {fipi:"ЕГЭ · ФИПИ", advanced:"ЕГЭ · Продвинутые задания", oge:"ОГЭ · ФИПИ"};

  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function firstTry(tasks) {
    const solved = tasks.filter(task => task.solved);
    if (!solved.length) return "—";
    const known = tasks.filter(task => task.firstSolvedAttempt === 1 && !task.viewed).length;
    const uncertain = tasks.some(task => task.solved && task.firstSolvedAttempt == null && !task.viewed);
    if (uncertain && !known) return "Неизвестно";
    return (uncertain ? "Не меньше " : "") + known + " из " + solved.length;
  }
  function taskResult(task) {
    if (task.viewed) {
      if (!task.solved) return "Ответ просмотрен";
      return "Верно после просмотра ответа" + (task.firstSolvedAttempt ? " · с " + task.firstSolvedAttempt + "-й попытки" : "");
    }
    if (!task.solved) return "Пока не решено";
    if (task.firstSolvedAttempt === 1) return "С первой попытки";
    if (task.firstSolvedAttempt) return "С " + task.firstSolvedAttempt + "-й попытки";
    return "Решено · попытка неизвестна";
  }
  function sourceTable(title, rows) {
    const table = document.createElement("table");
    table.createCaption().textContent = title;
    const header = table.createTHead().insertRow();
    for (const name of ["Номер", "Решено из начатых", "С первой попытки из решённых"]) {
      const th = element("th", name);
      th.scope = "col";
      header.append(th);
    }
    const body = table.createTBody();
    function addRow(row, label, tried, solved, tasks) {
      const th = document.createElement("th");
      th.scope = "row";
      th.append(label);
      row.append(th, element("td", solved + " из " + tried), element("td", firstTry(tasks)));
    }
    for (const row of rows) {
      const position = row.number == null ? "Без номера" : "№ " + row.number;
      const toggle = element("button", position);
      toggle.type = "button";
      toggle.setAttribute("aria-label", "Задачи " + position);
      toggle.setAttribute("aria-expanded", "false");
      addRow(body.insertRow(), toggle, row.tried, row.solved, row.tasks);
      const details = body.insertRow();
      details.hidden = true;
      const cell = details.insertCell();
      cell.colSpan = 3;
      cell.className = "practice-task-list";
      const priority = task => !task.solved ? 0 : task.viewed ? 1 : task.firstSolvedAttempt === 1 ? 3 : 2;
      toggle.onclick = () => {
        if (!cell.hasChildNodes()) {
          const list = document.createElement("ul");
          for (const task of [...row.tasks].sort((a,b) => priority(a) - priority(b))) {
            const item = document.createElement("li");
            item.append(element("strong", task.description || task.code), element("span", taskResult(task)));
            if (task.description) item.append(element("small", task.code));
            list.append(item);
          }
          cell.append(list);
        }
        details.hidden = !details.hidden;
        toggle.setAttribute("aria-expanded", String(!details.hidden));
      };
    }
    if (rows.length > 1) {
      const sum = key => rows.reduce((total,row) => total + row[key], 0);
      addRow(table.createTFoot().insertRow(), "Итого", sum("tried"), sum("solved"), rows.flatMap(row => row.tasks));
    }
    return table;
  }

  class PracticeStats extends HTMLElement {
    connectedCallback() {
      this.load();
    }
    disconnectedCallback() {
      this.request?.abort();
    }
    async load() {
      this.request?.abort();
      const request = this.request = new AbortController();
      this.textContent = "Загружаем результаты…";
      try {
        const response = await fetch(this.dataset.url, {signal:request.signal, credentials:"same-origin"});
        if (!response.ok) throw new Error();
        const rows = await response.json();
        if (request.signal.aborted) return;
        if (!rows.length) {
          this.textContent = "Пока нет проверенных ответов в личном кабинете.";
          return;
        }
        const tables = [];
        for (const [source, title] of Object.entries(sources)) {
          const subset = rows.filter(row => row.source === source);
          if (subset.length) tables.push(sourceTable(title, subset));
        }
        const tried = rows.reduce((total,row) => total + row.tried, 0);
        const solved = rows.reduce((total,row) => total + row.solved, 0);
        const summary = element("p", "За всё время начато — " + tried + ", решено — " + solved + ".");
        const unknown = rows.some(row => row.tasks.some(t => t.solved && t.firstSolvedAttempt == null && !t.viewed));
        const hint = element("p", "Нажмите на номер, чтобы увидеть задачи и результаты." +
          (unknown ? " Для части прежних решений номер попытки не сохранился." : ""));
        hint.className = "hint";
        this.replaceChildren(summary, ...tables, hint);
      } catch {
        if (request.signal.aborted) return;
        const retry = element("button", "Повторить");
        retry.type = "button";
        retry.className = "btn ghost";
        retry.onclick = () => this.load();
        this.replaceChildren("Не удалось загрузить результаты. ", retry);
      }
    }
  }
  customElements.define("practice-stats", PracticeStats);
})();
