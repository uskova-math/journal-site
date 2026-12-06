(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const bank = window.HelenMathFipiData;
  const fipi = bank.tasks.map(t => ({...t, key: "fipi:" + t.guid, source: "fipi"}));
  const selected = new Set();
  const pagers = [...document.querySelectorAll(".catalog-pages")];
  const embedded = window.parent !== window && new URLSearchParams(location.search).get("embedded") === "1";
  const plurals = new Intl.PluralRules("ru");
  let types = new Map(Object.entries(bank.prototypes));
  let ordered = fipi, pool = [], visible = [], pages = [], current = 0;
  let isTraining = false, draw = null, printing = false;
  let advancedCount = 0;
  let typesetText = null;
  let practice = null, filtered = [];

  function node(tag, text, cls) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (cls) element.className = cls;
    return element;
  }
  function quantity(n, one, few, many) {
    const form = plurals.select(n);
    return n.toLocaleString("ru-RU") + " " + (form === "one" ? one : form === "few" ? few : many);
  }
  const tasksLabel = n => quantity(n, "задание", "задания", "заданий");
  const variants = n => quantity(n, "вариант", "варианта", "вариантов");
  const codeLabel = t => (t.source === "fipi" ? "Код ФИПИ " : "Продвинутое · ") + t.id;
  const examTitle = n => n ? "№ " + n + " · " + bank.exam_positions[n] : "Без номера ЕГЭ";
  const matchesExam = (t, value) => !value || String(t.exam_number ?? "unknown") === value;
  const matchesSource = t => $("bank").value === "all" || t.source === $("bank").value;
  const matchesRole = t => t.source === "fipi" || !$("advanced-role").value || t.role === $("advanced-role").value;
  const sectionOf = code => code.split(".")[0];

  function groupBy(rows, field) {
    const groups = new Map();
    for (const row of rows) {
      const key = row[field];
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return groups;
  }
  function replaceOptions(select, label, pairs) {
    const previous = select.value;
    select.replaceChildren(new Option(label, ""));
    for (const [id, text] of pairs) select.add(new Option(text, id));
    if ([...select.options].some(o => o.value === previous)) select.value = previous;
  }
  function refreshTypes() {
    const scope = ordered.filter(t => matchesSource(t) && matchesRole(t) && matchesExam(t, $("exam").value));
    const previous = $("prototype").value;
    const select = $("prototype");
    select.replaceChildren(new Option("Все типы", ""));
    let parent = select;
    for (const [n, rows] of groupBy(scope, "exam_number")) {
      if (!$("exam").value) {
        parent = node("optgroup"); parent.label = examTitle(n); select.append(parent);
      }
      for (const [key, tasks] of groupBy(rows, "prototype_id")) {
        parent.append(new Option(types.get(key).title + " (" + tasks.length + ")", key));
      }
    }
    if ([...select.options].some(o => o.value === previous)) select.value = previous;
  }
  function refreshTopics() {
    const section = $("section").value;
    const topics = Object.entries(bank.topics).filter(([c]) => !section || sectionOf(c) === section);
    replaceOptions($("topic"), "Все темы", topics.map(([c, label]) => [c, c + " · " + label]));
  }
  function summary() {
    $("summary").textContent = "ЕГЭ-" + bank.exam_year + " · ФИПИ — " + tasksLabel(fipi.length) +
      (advancedCount ? " · Продвинутые — " + tasksLabel(advancedCount) : "");
  }
  function refreshPool() {
    const query = $("query").value.trim().toUpperCase();
    const exam = $("exam").value, proto = $("prototype").value;
    const topic = $("topic").value, section = $("section").value, kind = $("kind").value;
    filtered = ordered.filter(t => matchesSource(t) && matchesRole(t) && matchesExam(t, exam) &&
      (!proto || t.prototype_id === proto) && t.id.toUpperCase().includes(query) &&
      (!topic || t.topic_codes.includes(topic)) && (!kind || t.answer_type === kind) &&
      (!section || t.topic_codes.some(c => sectionOf(c) === section)));
    updatePracticePool();
    draw = null;
    showRows();
  }
  function updatePracticePool() {
    if (!practice) {
      pool = filtered;
      return;
    }
    const checkable = filtered.filter(t => practice.keys.has(t.key));
    const visible = isTraining ? checkable : filtered;
    if (!practice.savesProgress) {
      pool = visible;
      return;
    }
    const state = $("practice-state").value;
    const solved = checkable.filter(t => practice.solved.has(t.key));
    pool = visible.filter(t => state === "all" || practice.solved.has(t.key) === (state === "solved"));
    $("practice-progress").textContent = "Решено с автопроверкой: " + solved.length + " из " + checkable.length;
    $("repeat-practice").hidden = !isTraining || state !== "unsolved" || !solved.length ||
      (pool.length > 0 && ($("strategy").value !== "sample" || pool.length >= $("amount").valueAsNumber));
    $("repeat-practice").textContent = pool.length ? "Добавить решённые" : "Повторить решённые";
  }
  function showRows() {
    visible = isTraining ? (draw || []) : pool;
    const compact = !isTraining && $("one").checked;
    pages = []; current = 0;
    let page = [], used = 0;
    for (const group of groupBy(visible, "prototype_id").values()) {
      const cost = compact ? 1 : group.length;
      if (used && used + cost > 10) {pages.push(page); page = []; used = 0;}
      page.push(group); used += cost;
    }
    if (page.length) pages.push(page);
    render();
  }
  function statement(t) {
    const body = node("div", null, "cardbody");
    if (t.source === "fipi") {
      body.innerHTML = t.statement_html;
    } else {
      const content = node("div", null, "statement");
      if (t.statement) {
        const paragraph = node("p", t.statement, "advanced-text");
        if (typesetText) typesetText(paragraph, t.statement);
        content.append(paragraph);
      }
      for (const media of t.images) {
        const img = node("img", null, "advanced-image");
        img.src = media.src; img.alt = media.alt;
        if (media.width && media.height) {img.width = media.width; img.height = media.height;}
        const fullSize = node("a", null, "advanced-image-link");
        fullSize.href = media.src;
        fullSize.target = "_blank";
        fullSize.rel = "noopener";
        fullSize.title = "Открыть условие крупно";
        fullSize.append(img);
        content.append(fullSize);
      }
      body.append(content);
    }
    return body;
  }
  function card(t) {
    const article = node("article"); article.dataset.taskId = t.key;
    const meta = node("div", null, "meta");
    const title = node("div", examTitle(t.exam_number), "id");
    title.append(node("div", [codeLabel(t),t.role_title,t.answer_type].filter(Boolean).join(" · "), "type code-line"));
    const choice = node("label", null, "choose"), box = node("input");
    box.type = "checkbox"; box.checked = selected.has(t.key);
    box.setAttribute("aria-label", "В подборку · " + codeLabel(t));
    box.onchange = () => {
      if (box.checked) selected.add(t.key); else selected.delete(t.key);
      syncActions();
    };
    choice.append(box, " В подборку"); meta.append(title, choice);
    article.append(meta, statement(t));
    if (practice && practice.keys.has(t.key)) article.append(answerForm(t));
    if (t.source === "fipi") {
      const details = node("details", null, "topic-details"), origin = node("p");
      if (t.exam_number_sources.length) {
        const ref = node("a", "Навигатор ФИПИ, ЕГЭ-2026");
        ref.href = t.exam_number_sources[0]; ref.target = "_blank"; ref.rel = "noopener";
        origin.append("Источник номера — ", ref);
      } else {
        origin.textContent = t.exam_number ? "Номер подобран по условию и модели ЕГЭ-" + bank.exam_year + "." : "Номер пока не определён.";
      }
      const tags = node("div", null, "tags");
      for (const c of t.topic_codes) tags.append(node("span", c + " " + bank.topics[c]));
      details.append(node("summary", "Источник номера и темы КЭС"), origin, tags);
      article.append(details);
    }
    return article;
  }
  function answerForm(task) {
    const form = node("form", null, "answer-form");
    const label = node("label", "Ваш ответ");
    const input = node("input");
    input.autocomplete = "off";
    input.inputMode = "decimal";
    input.maxLength = 120;
    input.required = true;
    label.append(input);
    const button = node("button", "Проверить", "primary");
    button.type = "submit";
    const status = node("p", null, "answer-status");
    status.setAttribute("role", "status");
    if (practice.savesProgress && practice.solved.has(task.key)) {
      status.textContent = "✓ Решено";
      status.classList.add("correct");
    }
    form.append(label, button, status);
    form.onsubmit = async event => {
      event.preventDefault();
      if (button.disabled || !input.value.trim()) return;
      button.disabled = true;
      try {
        const result = await practice.check(task.key, input.value);
        if (practice.savesProgress && result.solved) practice.solved.add(task.key);
        status.className = "answer-status " + (result.correct ? "correct" : "incorrect");
        status.textContent = result.correct
          ? (practice.savesProgress ? "✓ Верно. Результат сохранён." : "✓ Верно.")
          : "Ответ пока неверный. Попробуйте ещё раз.";
        updatePracticePool();
        $("draw").disabled = !pool.length;
      } catch {
        status.className = "answer-status incorrect";
        status.textContent = "Проверка временно недоступна. Попробуйте ещё раз.";
      } finally {
        button.disabled = false;
      }
    };
    return form;
  }
  function groupView(tasks) {
    const group = node("section", null, "proto"), key = tasks[0].prototype_id;
    group.dataset.prototype = key;
    const heading = node("h2", types.get(key).title);
    heading.append(node("small", variants(tasks.length)));
    group.append(heading, card(tasks[0]));
    let container = group;
    if (!isTraining && $("one").checked && tasks.length > 1) {
      container = node("details", null, "more-variants");
      container.append(node("summary", "Ещё " + variants(tasks.length - 1)));
      group.append(container);
    }
    for (const t of tasks.slice(1)) container.append(card(t));
    return group;
  }
  function syncActions() {
    $("clear").disabled = $("print").disabled = !selected.size;
    $("print").textContent = "Печать подборки (" + selected.size + ")";
    $("printDraw").hidden = !isTraining || !draw?.length;
  }
  function render() {
    $("list").replaceChildren(...(pages[current] || []).map(groupView));
    let count = "Найдено заданий — " + pool.length.toLocaleString("ru-RU");
    if (isTraining && draw) {
      count = "В тренировке — " + tasksLabel(draw.length);
      if (trainingUsesAmount() && $("amount").valueAsNumber > draw.length) {
        count += " · все доступные";
      }
    }
    $("count").textContent = count;
    if (!pool.length && !draw?.length) {
      const message = isTraining && practice && !$("repeat-practice").hidden ?
        "Все доступные задания решены. Можно начать повторение." :
        isTraining && practice ? "В этой подборке пока нет заданий с автопроверкой." :
        $("bank").value === "advanced" && !advancedCount ?
        "В этом каталоге пока нет продвинутых заданий. Выберите ФИПИ, чтобы начать тренировку." :
        "По этому запросу заданий нет. Измените номер, тип или фильтры.";
      $("list").append(node("p", message));
    } else if (isTraining && !draw) {
      $("list").append(node("p", "Выберите параметры и нажмите «Собрать тренировку»."));
    }
    $("draw").textContent = draw ? "Собрать заново" : "Собрать тренировку";
    $("draw").disabled = !pool.length;
    for (const pager of pagers) {
      pager.hidden = pages.length < 2;
      const select = pager.querySelector("[data-page]");
      if (select.options.length !== pages.length) {
        select.replaceChildren(...pages.map((_, i) => new Option(String(i + 1), i)));
      }
      select.value = String(current);
      pager.querySelector("[data-prev]").disabled = current === 0;
      pager.querySelector("[data-next]").disabled = current + 1 >= pages.length;
    }
    syncActions();
  }
  function makeDraw() {
    const mode = $("strategy").value;
    let picks;
    if (mode === "sample") {
      const n = Math.min($("amount").valueAsNumber, pool.length);
      const newTasks = practice?.savesProgress ? pool.filter(t => !practice.solved.has(t.key)) : pool;
      picks = sample(newTasks, n);
      if (practice?.savesProgress && picks.length < n) picks.push(...sample(pool.filter(t => practice.solved.has(t.key)), n - picks.length));
    } else {
      const groups = groupBy(pool, mode === "exam" ? "exam_number" : "prototype_id");
      picks = [];
      for (const [key, tasks] of groups) {
        if (key != null) picks.push(tasks[Math.floor(Math.random() * tasks.length)]);
      }
      if (mode === "prototype" && practice?.savesProgress === false) picks = sample(picks, $("amount").valueAsNumber);
    }
    const chosen = new Set(picks.map(t => t.key));
    draw = pool.filter(t => chosen.has(t.key));
    showRows();
  }
  function sample(rows, count) {
    const shuffled = rows.slice(), n = Math.min(count, shuffled.length);
    for (let i = 0; i < n; i++) {
      const j = i + Math.floor(Math.random() * (shuffled.length - i));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(0, n);
  }
  function setMode(training) {
    if (isTraining === training) return;
    isTraining = training;
    $("train").setAttribute("aria-pressed", String(training));
    $("browse").setAttribute("aria-pressed", String(!training));
    $("setup").hidden = !training; $("compactChoice").hidden = training;
    if (practice) {
      $("practice-state").value = training && practice.savesProgress ? "unsolved" : "all";
      refreshPool();
    } else showRows();
  }
  function printLayout(tasks) {
    const area = $("printArea");
    area.replaceChildren(node("h1", "ЕГЭ · Профильная математика", "print-title"));
    tasks.forEach((t, i) => {
      const row = node("article");
      row.append(node("p", (i + 1) + ".   ЕГЭ " + examTitle(t.exam_number) + " · " + codeLabel(t), "print-meta"), statement(t));
      area.append(row);
    });
  }
  async function printTasks(tasks) {
    if (printing || !tasks.length) return;
    printing = true;
    try {
      printLayout(tasks);
      await Promise.all([...$("printArea").querySelectorAll("img")].map(img => img.decode()));
      await document.fonts.ready;
      window.print();
    } catch {
      alert("Не удалось открыть рисунок для печати. Проверьте доступ к файлам задания.");
    } finally {printing = false;}
  }
  const marked = () => ordered.filter(t => selected.has(t.key));
  $("printDraw").onclick = () => printTasks(draw || []);
  $("print").onclick = () => printTasks(marked());
  window.addEventListener("beforeprint", () => {
    if (printing) return;
    const shown = [...$("list").querySelectorAll("article")].filter(a => !a.closest(".more-variants:not([open])"));
    const keys = new Set(shown.map(a => a.dataset.taskId));
    printLayout(isTraining && draw ? draw : selected.size ? marked() : ordered.filter(t => keys.has(t.key)));
  });
  window.addEventListener("afterprint", () => $("printArea").replaceChildren());
  $("clear").onclick = () => {selected.clear(); render();};
  function turn(index) {
    if (!Number.isInteger(index) || index < 0 || index >= pages.length) return;
    current = index;
    render();
    $("count").scrollIntoView({block:"start"});
  }
  for (const pager of pagers) {
    const select = pager.querySelector("[data-page]");
    select.onchange = () => turn(Number(select.value));
    pager.querySelector("[data-prev]").onclick = () => turn(current - 1);
    pager.querySelector("[data-next]").onclick = () => turn(current + 1);
  }
  $("one").onchange = showRows;
  $("browse").onclick = () => setMode(false);
  $("train").onclick = () => setMode(true);
  $("setup").onsubmit = event => {event.preventDefault(); if (pool.length) makeDraw();};
  function trainingUsesAmount() {
    const mode = $("strategy").value;
    return mode === "sample" || (mode === "prototype" && practice?.savesProgress === false);
  }
  function syncTrainingAmount() {
    $("amountField").hidden = $("amount").disabled = !trainingUsesAmount();
  }
  $("strategy").onchange = () => {
    syncTrainingAmount();
    draw = null; updatePracticePool(); showRows();
  };
  $("amount").oninput = () => {draw = null; updatePracticePool(); showRows();};
  $("practice-state").onchange = refreshPool;
  $("repeat-practice").onclick = () => {
    $("practice-state").value = "all";
    refreshPool();
    makeDraw();
  };
  $("section").onchange = () => {refreshTopics(); refreshPool();};
  $("prototype").onchange = $("topic").onchange = $("kind").onchange = $("query").oninput = refreshPool;
  $("advanced-role").onchange = () => {refreshTypes(); refreshPool();};
  $("bank").onchange = () => {
    const field = $("advanced-role-field");
    field.hidden = !advancedCount || $("bank").value === "fipi";
    if (field.hidden) $("advanced-role").value = "";
    refreshTypes();
    refreshPool();
  };
  function readExamLink() {
    const match = /^#ege-(\d+|unknown)$/.exec(location.hash);
    $("exam").value = match ? match[1] : "";
    refreshTypes(); refreshPool();
  }
  function selectExam(value, replace = false) {
    const hash = value ? "#ege-" + value : "";
    if (location.hash !== hash) {
      if (embedded || replace) history.replaceState(null, "", location.pathname + location.search + hash);
      else location.hash = hash;
    }
    readExamLink();
  }
  $("exam").onchange = () => {
    selectExam($("exam").value);
  };
  window.addEventListener("hashchange", () => {
    if (location.hash !== ($("exam").value ? "#ege-" + $("exam").value : "")) readExamLink();
  });

  // The host sends only the advanced exercises available to the current student.
  function setAdvancedTasks(rows, {typeset = null} = {}) {
    if (!Array.isArray(rows)) throw new TypeError("Ожидается массив заданий.");
    if (typeset !== null && typeof typeset !== "function") throw new TypeError("Ожидается функция вёрстки формул.");
    const nextTypes = new Map(Object.entries(bank.prototypes)), seen = new Set();
    const advanced = rows.map(row => {
      const id = typeof row?.id === "string" ? row.id.trim() : "";
      const n = row?.exam_number, key = row?.prototype_id;
      const message = "Проверьте карточку продвинутого задания " + id + ". ";
      if (!id || seen.has(id) || !Number.isInteger(n) || !bank.exam_positions[n]) {
        throw new TypeError(message + "Нужны уникальный id и номер ЕГЭ.");
      }
      seen.add(id);
      const title = row.prototype_title?.trim();
      if (!nextTypes.has(key)) {
        if (typeof key !== "string" || !/^hm\/[\w.-]+$/.test(key) || !title) {
          throw new TypeError(message + "Укажите тип из каталога или новый тип hm/ с названием.");
        }
        nextTypes.set(key, {exam_number:n, title});
      }
      const type = nextTypes.get(key);
      if (type.exam_number !== n || (title && title !== type.title)) {
        throw new TypeError(message + "Номер или название расходится со справочником типов.");
      }
      const text = (row.statement || "").trim();
      const images = (row.images || []).map(image => {
        if (!image || typeof image.src !== "string" || !image.src.trim()) throw new TypeError(message + "Нужен адрес рисунка.");
        const url = new URL(image.src, document.baseURI);
        const localFile = location.protocol === "file:" && url.protocol === "file:" &&
          !url.host && !/^(?:[\w+.-]+:|[\\/])/i.test(image.src);
        if (!localFile && !["https:", "http:"].includes(url.protocol)) throw new TypeError(message + "Недопустимый адрес рисунка.");
        return {src:url.href, alt:image.alt || "Рисунок к заданию",
          width:Number.isInteger(image.width) && image.width > 0 ? image.width : undefined,
          height:Number.isInteger(image.height) && image.height > 0 ? image.height : undefined};
      });
      if (!text && !images.length) throw new TypeError(message + "Добавьте условие или рисунок.");
      const codes = row.topic_codes || [];
      if (!Array.isArray(codes) || !codes.every(c => Object.hasOwn(bank.topics, c))) {
        throw new TypeError(message + "Неизвестный код КЭС.");
      }
      return {id, key:"advanced:" + id, source:"advanced", exam_number:n, prototype_id:key,
        statement:text, images, topic_codes:[...codes], answer_type:row.answer_type || "",
        role:row.role || "", role_title:row.role_title || ""};
    });
    const rank = new Map([...nextTypes.keys()].map((key,i) => [key,i]));
    const nextOrder = [...fipi, ...advanced].sort((a,b) =>
      (a.exam_number ?? 99) - (b.exam_number ?? 99) || rank.get(a.prototype_id) - rank.get(b.prototype_id));
    types = nextTypes; ordered = nextOrder; advancedCount = advanced.length; typesetText = typeset;
    for (const id of selected) if (id.startsWith("advanced:")) selected.delete(id);
    const kinds = [...new Set(ordered.map(t => t.answer_type).filter(Boolean))];
    replaceOptions($("kind"), "Любой тип ответа", kinds.map(k => [k,k]));
    refreshTypes(); summary(); refreshPool();
  }
  for (const n of Object.keys(bank.exam_positions).map(Number)) $("exam").add(new Option(examTitle(n),n));
  if (fipi.some(t => !t.exam_number)) $("exam").add(new Option("Без номера ЕГЭ","unknown"));
  for (const [code,label] of Object.entries(bank.sections)) {
    if (Object.keys(bank.topics).some(c => sectionOf(c) === code)) $("section").add(new Option(code + ". " + label,code));
  }
  refreshTopics(); setAdvancedTasks([]); readExamLink();
  function setPracticeProgress({keys, solved}, check, savesProgress) {
    practice = {keys:new Set(keys), solved:new Set(savesProgress ? solved : []), check, savesProgress};
    $("practice-state-field").hidden = !savesProgress;
    $("practice-progress").hidden = !savesProgress;
    $("practice-preview-note").hidden = keys.length > 0;
    $("practice-state").value = isTraining && savesProgress ? "unsolved" : "all";
    if (!savesProgress) {
      const strategies = $("strategy").options;
      for (const option of strategies) {
        if (option.value === "sample") option.text = "Могут встречаться похожие";
        if (option.value === "prototype") option.text = "Разные типы заданий";
      }
      $("compact-label").textContent = "По одной задаче каждого типа";
      syncTrainingAmount();
    }
    refreshPool();
    if (new URLSearchParams(location.search).get("mode") === "train") setMode(true);
  }
  window.HelenMathCatalog = Object.freeze({setAdvancedTasks, setPracticeProgress, setMode, selectExam});
})();
