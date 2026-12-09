(() => {
  "use strict";
  const sources = {fipi:"ЕГЭ · ФИПИ", advanced:"ЕГЭ · Продвинутые задания", oge:"ОГЭ · ФИПИ"};

  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function sourceTable(title, rows) {
    const table = document.createElement("table");
    table.createCaption().textContent = title;
    const header = table.createTHead().insertRow();
    for (const name of ["Номер", "Начато", "Решено", "Попыток"]) {
      const th = element("th", name);
      th.scope = "col";
      header.append(th);
    }
    const body = table.createTBody();
    function addRow(row, name, tried, solved, attempts) {
      const th = element("th", name);
      th.scope = "row";
      row.append(th, element("td", tried), element("td", solved), element("td", attempts));
    }
    for (const row of rows) {
      addRow(body.insertRow(), row.number == null ? "Без номера" : "№ " + row.number, row.tried, row.solved, row.attempts);
    }
    if (rows.length > 1) {
      const sum = key => rows.reduce((total,row) => total + row[key], 0);
      addRow(table.createTFoot().insertRow(), "Итого", sum("tried"), sum("solved"), sum("attempts"));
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
        const hint = element("p", "Задача считается решённой после первого верного ответа. Каждая проверка ответа считается попыткой.");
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
