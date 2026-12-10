(() => {
  "use strict";
  const sources = {fipi:"ЕГЭ · ФИПИ", advanced:"ЕГЭ · Продвинутые задания", oge:"ОГЭ · ФИПИ"};

  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function firstTry(tasks) {
    const known = tasks.filter(task => task.firstSolvedAttempt === 1 && !task.viewed).length;
    const uncertain = tasks.some(task => task.solved && task.firstSolvedAttempt == null && !task.viewed);
    return uncertain ? (known ? "Не меньше " + known : "Неизвестно") : String(known);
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
    for (const name of ["Номер", "Начато", "С первой попытки", "Решено"]) {
      const th = element("th", name);
      th.scope = "col";
      header.append(th);
    }
    const body = table.createTBody();
    function addRow(row, name, tried, first, solved) {
      const th = element("th", name);
      th.scope = "row";
      row.append(th, element("td", tried), element("td", first), element("td", solved));
    }
    const breakdown = document.createElement("details");
    breakdown.append(element("summary", "С какой попытки решена каждая задача"));
    for (const row of rows) {
      const position = row.number == null ? "Без номера" : "№ " + row.number;
      addRow(body.insertRow(), position, row.tried, firstTry(row.tasks), row.solved);
      breakdown.append(element("h4", position));
      const list = document.createElement("ul");
      for (const task of row.tasks) list.append(element("li", task.code + " — " + taskResult(task)));
      breakdown.append(list);
    }
    if (rows.length > 1) {
      const sum = key => rows.reduce((total,row) => total + row[key], 0);
      addRow(table.createTFoot().insertRow(), "Итого", sum("tried"), firstTry(rows.flatMap(row => row.tasks)), sum("solved"));
    }
    const section = document.createElement("div");
    section.append(table, breakdown);
    return section;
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
        const hint = element("p", "В «Решено» входят все задачи с верным ответом. В подробностях видно, был ли открыт ответ в кабинете. У части прежних решений попытка неизвестна.");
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
