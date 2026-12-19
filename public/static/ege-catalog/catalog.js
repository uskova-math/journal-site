(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const bank = window.HelenMathFipiData;
  const fipi = bank.tasks.map(t => ({...t, key:"fipi:" + t.guid, source:"fipi", theme:bank.prototypes[t.prototype_id]?.title || bank.exam_positions[t.exam_number]}));
  const selected = new Set();
  const pagers = [...document.querySelectorAll(".catalog-pages")];
  const embedded = window.parent !== window && new URLSearchParams(location.search).get("embedded") === "1";
  const unified = embedded && /^\/s\/[\w-]{10,64}\/practice\/?$/.test(location.pathname);
  const examNumbers = Object.keys(bank.exam_positions).map(Number);
  const partButtons = [...$("exam-parts").querySelectorAll("button")];
  const plurals = new Intl.PluralRules("ru");
  let ordered = fipi, pool = [], listed = [], pages = [], current = 0;
  let isTraining = false, draw = null;
  let advancedCount = 0;
  let typesetText = null;
  let practice = null, filtered = [];
  let part = "all";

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
  const codeLabel = t => (t.source === "fipi" ? "Код ФИПИ " : "Продвинутое · ") + t.id;
  const examTitle = n => n ? "№ " + n + " · " + bank.exam_positions[n] : "Без номера ЕГЭ";
  const matchesExam = (t, value) => !value || String(t.exam_number ?? "unknown") === value;
  const matchesSource = t => $("bank").value === "all" || t.source === $("bank").value;
  const matchesRole = t => t.source === "fipi" || !$("advanced-role").value || t.role === $("advanced-role").value;
  const sectionOf = code => code.split(".")[0];
  const matchesPart = n => part === "all" || (n != null && (part === "first" ? n <= 12 : n >= 13));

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
  function refreshThemes() {
    const scope = ordered.filter(t => matchesPart(t.exam_number) && matchesSource(t) && matchesRole(t) && matchesExam(t, $("exam").value));
    const themes = new Set(scope.map(t => t.theme).filter(Boolean));
    replaceOptions($("theme"), "Все темы", [...themes].map(title => [title, title]));
  }
  function summary() {
    $("summary").textContent = "ЕГЭ-" + bank.exam_year + " · ФИПИ — " + tasksLabel(fipi.length) +
      (advancedCount ? " · Продвинутые — " + tasksLabel(advancedCount) : "");
  }
  function refreshPool() {
    const query = $("query").value.trim().toUpperCase();
    const exam = $("exam").value, theme = $("theme").value;
    const section = $("section").value, kind = $("kind").value;
    filtered = ordered.filter(t => matchesPart(t.exam_number) && matchesSource(t) && matchesRole(t) && matchesExam(t, exam) &&
      (!theme || t.theme === theme) && t.id.toUpperCase().includes(query) &&
      (!kind || t.answer_type === kind) &&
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
    const visible = isTraining ? filtered.filter(t => practice.keys.has(t.key) || /разв[её]рнут/i.test(t.answer_type)) : filtered;
    if (!practice.savesProgress) {
      pool = visible;
      return;
    }
    if (unified) $("practice-progress").hidden = !checkable.length;
    const state = $("practice-state").value;
    const solved = checkable.filter(t => practice.solved.has(t.key));
    pool = visible.filter(t => state === "all" || practice.solved.has(t.key) === (state === "solved"));
    $("practice-progress").textContent = "Решено с автопроверкой: " + solved.length + " из " + checkable.length;
    $("repeat-practice").hidden = !isTraining || state !== "unsolved" || !solved.length ||
      (pool.length > 0 && ($("strategy").value !== "sample" || distinctRows(pool).length >= $("amount").valueAsNumber));
    $("repeat-practice").textContent = pool.length ? "Добавить решённые" : "Повторить решённые";
  }
  function distinctRows(rows, random = false) {
    if (!$("distinct").checked) return rows;
    const groups = new Map();
    for (const task of rows) {
      const key = task.exam_number + ":" + (task.pattern || task.prototype_id || task.key);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(task);
    }
    return Array.from(groups.values(), group => random ? samplePreferNew(group, 1)[0] :
      group.find(t => !practice?.savesProgress || !practice.solved.has(t.key)) || group[0]);
  }
  function showRows() {
    listed = distinctRows(pool);
    const visible = unified ? (draw || listed) : isTraining ? (draw || []) : listed;
    pages = []; current = 0;
    for (let i = 0; i < visible.length; i += 10) pages.push(visible.slice(i, i + 10));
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
    else if (/разв[её]рнут/i.test(t.answer_type)) article.append(node("p", "Задание с развёрнутым ответом. Автопроверки нет.", "type"));
    else if (unified && practice) article.append(node("p", "Автопроверки пока нет.", "type"));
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
      for (const c of t.topic_codes) tags.append(node("span", "КЭС " + c));
      details.append(node("summary", "Источник номера и коды КЭС"), origin, tags);
      article.append(details);
    }
    return article;
  }
  function answerForm(task) {
    return window.HelenMathAnswer.createForm(task.key, practice, () => {
      updatePracticePool();
      $("draw").disabled = !pool.length;
      if (unified) syncDrawPlan();
    });
  }
  function syncActions() {
    $("clear").disabled = $("print").disabled = !selected.size;
    $("print").textContent = "Печать подборки (" + selected.size + ")";
    $("printDraw").hidden = !(unified || isTraining) || !draw?.length;
  }
  function render() {
    $("list").replaceChildren(...(pages[current] || []).map(card));
    let count = "Найдено заданий — " + listed.length.toLocaleString("ru-RU");
    if ($("distinct").checked) count += " из " + pool.length.toLocaleString("ru-RU");
    if ((unified || isTraining) && draw) {
      count = "В тренировке — " + tasksLabel(draw.length);
      if (!unified && trainingUsesAmount() && $("amount").valueAsNumber > draw.length) {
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
        "По этому запросу заданий нет. Измените номер, тему или фильтры.";
      $("list").append(node("p", message));
    } else if (isTraining && !draw) {
      $("list").append(node("p", "Выберите параметры и нажмите «Собрать тренировку»."));
    }
    $("draw").textContent = draw ? "Собрать заново" : part === "all" ? "Собрать тренировку" : "Собрать часть";
    $("draw").disabled = !pool.length;
    if (unified) {
      $("back-to-catalog").hidden = !draw;
      syncDrawPlan();
    }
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
  function syncDrawPlan() {
    $("advanced-note").hidden = !advancedCount || $("bank").value === "fipi";
    const details = [];
    if (part === "all") {
      const count = Math.min($("amount").valueAsNumber || 0, listed.length);
      details.push(tasksLabel(count) + " из найденных");
    } else {
      const present = new Set((draw || pool).map(t => t.exam_number));
      const missing = examNumbers.filter(n => matchesPart(n) && !present.has(n));
      details.push((part === "first" ? "Первая" : "Вторая") + " часть · по одному заданию каждого номера");
      if (missing.length) details.push("Нет подходящих заданий № " + missing.join(", "));
    }
    if ($("theme").value) details.push($("theme").value);
    $("draw-plan").textContent = details.join(" · ");
  }
  function samplePreferNew(rows, count) {
    if (!practice?.savesProgress) return sample(rows, count);
    const picks = sample(rows.filter(t => !practice.solved.has(t.key)), count);
    if (picks.length < count) picks.push(...sample(rows.filter(t => practice.solved.has(t.key)), count - picks.length));
    return picks;
  }
  function makeDraw() {
    let picks;
    if (trainingUsesAmount()) {
      const candidates = distinctRows(pool, true);
      picks = samplePreferNew(candidates, Math.min($("amount").valueAsNumber, candidates.length));
    } else {
      const groups = groupBy(pool, "exam_number");
      picks = [];
      for (const [key, tasks] of groups) {
        if (key != null) picks.push(...(unified ? samplePreferNew(tasks, 1) : sample(tasks, 1)));
      }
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
    if (unified || isTraining === training) return;
    isTraining = training;
    $("train").setAttribute("aria-pressed", String(training));
    $("browse").setAttribute("aria-pressed", String(!training));
    $("setup").hidden = !training;
    if (practice) {
      $("practice-state").value = training && practice.savesProgress ? "unsolved" : "all";
      refreshPool();
    } else showRows();
  }
  window.HelenMathPrint.bind({
    exam:"ЕГЭ", title:"Профильная математика", tasks:() => ordered, key:t => t.key, selected,
    training:() => draw || [],
    describe:t => ({code:codeLabel(t), body:statement(t), extended:/разв[её]рнут/i.test(t.answer_type)}),
  });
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
  $("browse").onclick = () => setMode(false);
  $("train").onclick = () => setMode(true);
  $("setup").onsubmit = event => {event.preventDefault(); if (pool.length) makeDraw();};
  function trainingUsesAmount() {
    return unified ? part === "all" : $("strategy").value === "sample";
  }
  function syncTrainingAmount() {
    $("amountField").hidden = $("amount").disabled = !trainingUsesAmount();
  }
  $("strategy").onchange = () => {
    syncTrainingAmount();
    draw = null; updatePracticePool(); showRows();
  };
  $("amount").oninput = () => {
    if (unified) syncDrawPlan();
    else {draw = null; updatePracticePool(); showRows();}
  };
  $("back-to-catalog").onclick = () => {draw = null; showRows(); $("draw").focus();};
  $("practice-state").onchange = refreshPool;
  $("distinct").onchange = refreshPool;
  $("repeat-practice").onclick = () => {
    $("practice-state").value = "all";
    refreshPool();
    makeDraw();
  };
  $("section").onchange = $("theme").onchange = $("kind").onchange = $("query").oninput = refreshPool;
  $("advanced-role").onchange = () => {refreshThemes(); refreshPool();};
  $("bank").onchange = () => {
    const field = $("advanced-role-field");
    field.hidden = !advancedCount || $("bank").value === "fipi";
    if (field.hidden) $("advanced-role").value = "";
    refreshThemes();
    refreshPool();
  };
  function readExamLink() {
    const match = /^#ege-(\d+|unknown)$/.exec(location.hash);
    $("exam").value = match ? match[1] : "";
    refreshThemes(); refreshPool();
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
        pattern:row.pattern || key, theme:row.theme?.trim() || bank.exam_positions[n],
        statement:text, images, topic_codes:[...codes], answer_type:row.answer_type || "",
        role:row.role || "", role_title:row.role_title || ""};
    });
    const rank = new Map([...nextTypes.keys()].map((key,i) => [key,i]));
    const nextOrder = [...fipi, ...advanced].sort((a,b) =>
      (a.exam_number ?? 99) - (b.exam_number ?? 99) || rank.get(a.prototype_id) - rank.get(b.prototype_id));
    ordered = nextOrder; advancedCount = advanced.length; typesetText = typeset;
    for (const id of selected) if (id.startsWith("advanced:")) selected.delete(id);
    const kinds = [...new Set(ordered.map(t => t.answer_type).filter(Boolean))];
    replaceOptions($("kind"), "Любой тип ответа", kinds.map(k => [k,k]));
    refreshThemes(); summary(); refreshPool();
  }
  function refreshNumbers() {
    const numbers = examNumbers.filter(matchesPart).map(n => [String(n), examTitle(n)]);
    if (part === "all" && fipi.some(t => !t.exam_number)) numbers.push(["unknown", "Без номера ЕГЭ"]);
    replaceOptions($("exam"), "Все номера", numbers);
  }
  if (unified) {
    document.body.classList.add("unified-catalog");
    $("exam-parts").hidden = $("setup").hidden = $("draw-plan").hidden = false;
    $("strategy-field").hidden = true;
    document.querySelector(".more .extra-fields").append($("practice-state-field"));
    for (const button of partButtons) button.onclick = () => {
      if (part === button.dataset.part) return;
      part = button.dataset.part;
      for (const item of partButtons) item.setAttribute("aria-pressed", String(item === button));
      for (const id of ["exam", "theme", "query", "section", "kind", "advanced-role"]) $(id).value = "";
      refreshNumbers();
      syncTrainingAmount();
      selectExam("", true);
    };
  }
  refreshNumbers();
  for (const [code,label] of Object.entries(bank.sections)) {
    if (Object.keys(bank.topics).some(c => sectionOf(c) === code)) $("section").add(new Option(code + ". " + label,code));
  }
  setAdvancedTasks([]); readExamLink();
  function setPracticeProgress({keys, solved, revealable}, check, savesProgress, reveal) {
    practice = {keys:new Set(keys), solved:new Set(savesProgress ? solved : []), revealable:new Set(revealable), check, savesProgress, reveal};
    $("practice-state-field").hidden = !savesProgress;
    $("practice-progress").hidden = !savesProgress;
    $("practice-preview-note").hidden = keys.length > 0;
    $("practice-state").value = isTraining && savesProgress ? "unsolved" : "all";
    refreshPool();
    if (new URLSearchParams(location.search).get("mode") === "train") setMode(true);
  }
  window.HelenMathCatalog = Object.freeze({setAdvancedTasks, setPracticeProgress, setMode, selectExam});
})();
