(() => {
  "use strict";
  const bank = window.HelenMathOgeData;
  const $ = id => document.getElementById(id);
  const byGuid = new Map(bank.tasks.map(task => [task.guid, task]));
  const family = new Map();
  window.HelenMathOgeTypes.forEach((ids, index) => {
    for (const id of ids) family.set(id, index);
  });
  const topic21 = new Map();
  for (const [title, ids] of Object.entries(window.HelenMathOge21Topics)) {
    for (const id of ids) topic21.set(family.get(id), title);
  }
  const scenarios = new Map(bank.scenarios.map(scenario => [scenario.guid, scenario]));
  const pagers = [...document.querySelectorAll(".catalog-pages")];
  const practicalPositions = [1, 2, 3, 4, 5];
  const positionTitles = {
    6:"Дроби и вычисления", 7:"Числа на координатной прямой", 8:"Степени и корни",
    9:"Уравнения", 10:"Теория вероятностей", 11:"Графики функций", 12:"Расчёты по формулам",
    13:"Неравенства", 14:"Прогрессии", 15:"Треугольники", 16:"Окружность",
    17:"Четырёхугольники", 18:"Фигуры на клетчатой бумаге", 19:"Верные утверждения",
    20:"Алгебраические задачи", 21:"Текстовые задачи", 22:"Построение графиков",
    23:"Геометрия · вычисления", 24:"Геометрия · доказательство", 25:"Сложная геометрия",
  };
  const ordered = [...bank.tasks].sort((a,b) => a.exam_number - b.exam_number);
  const pageSize = 8;
  const keyFor = task => "oge:" + task.guid;
  const selected = new Set();
  const wordIndex = new Map();
  let practice, training = false, draw = null, page = 1;

  function node(tag, text, cls) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (cls) element.className = cls;
    return element;
  }
  function markup(html) {
    const outer = node("div", null, "cardbody");
    const inner = node("div", null, "statement");
    inner.innerHTML = html;
    for (const img of inner.querySelectorAll("img")) {
      img.loading = "lazy";
      img.decoding = "async";
    }
    outer.append(inner);
    return outer;
  }
  function sharedCondition(scenario) {
    const box = node("details", null, "oge-scenario");
    box.open = true;
    box.append(node("summary", "Общее условие · " + scenario.topic + " · " + scenario.id), markup(scenario.condition_html));
    return box;
  }
  function answerForm(task) {
    return window.HelenMathAnswer.createForm(keyFor(task), practice, updateProgress);
  }
  function card(task, withCondition = true) {
    const article = node("article", null, "oge-card");
    article.dataset.taskId = keyFor(task);
    const scenario = scenarios.get(task.scenario_guid);
    const title = "№ " + task.exam_number + " · " + (scenario?.topic ?? positionTitles[task.exam_number]);
    const origin = node("p", null, "origin");
    const link = node("a", "Код ФИПИ " + task.id);
    link.href = "https://oge.fipi.ru/bank/index.php?proj=" + bank.project + "&qid=" + task.id;
    link.rel = "noopener";
    link.target = "_blank";
    origin.append(link, " · " + task.answer_type);
    const meta = node("div", null, "meta");
    const choice = node("label", null, "choose"), box = node("input");
    box.type = "checkbox";
    box.checked = selected.has(keyFor(task));
    box.setAttribute("aria-label", "В подборку · Код ФИПИ " + task.id);
    box.onchange = () => {
      if (box.checked) selected.add(keyFor(task)); else selected.delete(keyFor(task));
      syncActions();
    };
    choice.append(box, " В подборку");
    meta.append(node("h2", title), choice);
    article.append(meta, origin);
    if (scenario && withCondition) article.append(sharedCondition(scenario));
    article.append(markup(task.statement_html + (task.options_html || "")));
    if (practice?.keys.has(keyFor(task))) article.append(answerForm(task));
    else if (!task.answer_format) article.append(node("p", "Развёрнутое решение проверяет преподаватель.", "origin"));
    return article;
  }
  function normalized(text) {
    return text.toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/\s+/g, " ").trim();
  }
  function words(task) {
    if (!wordIndex.has(task.guid)) {
      const shell = document.createElement("template");
      shell.innerHTML = task.statement_html + " " + (task.options_html || "");
      wordIndex.set(task.guid, normalized([task.id, shell.content.textContent, scenarios.get(task.scenario_guid)?.topic].join(" ")));
    }
    return wordIndex.get(task.guid);
  }
  function matchesState(task) {
    if (!practice?.savesProgress) return true;
    const state = $("practice-state").value;
    return state === "all" || practice.solved.has(keyFor(task)) === (state === "solved");
  }
  function canCheck(task) {
    return practice ? practice.keys.has(keyFor(task)) : Boolean(task.answer_format);
  }
  function positionTasks() {
    const position = $("position").value;
    const scenario = Number(position) > 5 ? "" : $("scenario").value;
    return ordered.filter(task =>
      (!position || (position === "practical" ? Boolean(task.scenario_guid) : position === String(task.exam_number))) &&
      (!scenario || scenarios.get(task.scenario_guid)?.topic === scenario));
  }
  function filteredTasks() {
    const topic = $("topic").value;
    const query = normalized($("query").value);
    return positionTasks().filter(task =>
      (!topic || topicKeys(task).includes(topic)) &&
      (!query || words(task).includes(query)) && matchesState(task));
  }
  function distinctRows(rows, random = false) {
    if (!$("distinct").checked) return rows;
    const groups = new Map();
    for (const task of rows) {
      const key = family.get(task.id) ?? task.guid;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(task);
    }
    return Array.from(groups.values(), group => random ? randomItem(group) :
      group.find(task => !practice?.solved.has(keyFor(task))) || group[0]);
  }
  function updateProgress() {
    if (practice?.savesProgress) $("practice-progress").textContent =
      "Решено с автопроверкой: " + practice.solved.size + " из " + practice.keys.size;
  }
  function turnPage(next) {
    page = next;
    render();
    $("count").scrollIntoView({block:"start"});
  }
  function renderPagers(total) {
    const count = Math.ceil(total / pageSize);
    for (const pager of pagers) {
      pager.hidden = training || count < 2;
      if (pager.hidden) continue;
      const select = pager.querySelector("[data-page]");
      if (select.options.length !== count) {
        select.replaceChildren(...Array.from({length:count}, (_, index) => new Option(String(index + 1), index + 1)));
      }
      select.value = String(page);
      pager.querySelector("[data-prev]").disabled = page <= 1;
      pager.querySelector("[data-next]").disabled = page >= count;
    }
  }
  function syncActions() {
    $("clear").disabled = $("print").disabled = !selected.size;
    $("print").textContent = "Составить подборку (" + selected.size + ")";
    $("printDraw").hidden = !training || !draw?.tasks.length;
  }
  function render() {
    syncActions();
    const list = $("list");
    if (training) {
      renderPagers(0);
      $("count").textContent = draw?.group ? "Комплект № 1–5 · " + draw.group.topic :
        draw?.tasks.length ? "Заданий в тренировке — " + draw.tasks.length : "";
      if (!draw?.tasks.length) {
        list.replaceChildren(node("p", draw ?
          "С этим набором фильтров заданий для тренировки нет. Попробуйте изменить фильтры или выбрать «Показывать все»." :
          "Выберите параметры и нажмите «Собрать тренировку»."));
        return;
      }
      list.replaceChildren(...(draw.group ? [sharedCondition(draw.group)] : []), ...draw.tasks.map(task => card(task, !draw.group)));
      return;
    }
    const matches = filteredTasks();
    const tasks = distinctRows(matches);
    $("count").textContent = "Найдено заданий — " + tasks.length.toLocaleString("ru-RU");
    if ($("distinct").checked) $("count").textContent += " из " + matches.length.toLocaleString("ru-RU");
    renderPagers(tasks.length);
    list.replaceChildren(...(tasks.length ? tasks.slice((page - 1) * pageSize, page * pageSize).map(task => card(task)) :
      [node("p", "По этому запросу заданий нет. Измените фильтры.")]));
  }
  function randomItem(items) {
    return items[Math.floor(Math.random() * items.length)];
  }
  function makeDraw() {
    if ($("strategy").value === "set") {
      const topic = $("scenario").value;
      const choices = bank.scenarios.filter(group => group.complete && (!topic || group.topic === topic))
        .map(group => ({group, slots:practicalPositions.map(position =>
          group.slots[position].map(guid => byGuid.get(guid)).filter(task => canCheck(task) && matchesState(task))
        )})).filter(({slots}) => slots.every(slot => slot.length));
      const picked = randomItem(choices);
      return picked ? {group:picked.group, tasks:picked.slots.map(randomItem)} : {tasks:[]};
    }
    const pool = distinctRows(filteredTasks().filter(t => canCheck(t) || !t.answer_format), true);
    const amount = Math.min($("amount").valueAsNumber, pool.length);
    for (let i = 0; i < amount; i++) {
      const target = i + Math.floor(Math.random() * (pool.length - i));
      [pool[i], pool[target]] = [pool[target], pool[i]];
    }
    return {tasks:pool.slice(0, amount)};
  }
  function refreshFilters() {
    $("scenario-field").hidden = !(training && $("strategy").value === "set") && Number($("position").value) > 5;
    page = 1;
    draw = null;
    render();
  }
  function updateMode() {
    const set = training && $("strategy").value === "set";
    for (const id of ["position-field", "topic-field", "query-field", "distinct-field"]) $(id).hidden = set;
    $("setup").hidden = !training;
    $("amount-field").hidden = $("amount").disabled = set;
    $("browse").setAttribute("aria-pressed", String(!training));
    $("train").setAttribute("aria-pressed", String(training));
    refreshFilters();
  }
  function setMode(next) {
    if (next === training) return;
    training = next;
    $("practice-state").value = training && practice?.savesProgress ? "unsolved" : "all";
    updateMode();
  }
  for (const position of practicalPositions) $("position").add(new Option("№ " + position, position));
  for (const [position, title] of Object.entries(positionTitles)) {
    $("position").add(new Option("№ " + position + " · " + title, position));
  }
  for (const topic of [...new Set(bank.scenarios.map(scenario => scenario.topic))].sort((a,b) => a.localeCompare(b,"ru"))) {
    $("scenario").add(new Option(topic, topic));
  }
  const sections = {"1":"Числа и вычисления","2":"Алгебраические выражения","3":"Уравнения, неравенства и текстовые задачи",
    "4":"Последовательности","5":"Функции и графики","6":"Координаты","7":"Геометрия","8":"Вероятность и статистика"};
  function topicKeys(task) {
    if ($("position").value === "21") return [topic21.get(family.get(task.id))];
    return task.topic_codes.map(code => code.split(".")[0]);
  }
  function refreshTopics() {
    const select = $("topic"), previous = select.value;
    const available = new Set(positionTasks().flatMap(topicKeys));
    select.replaceChildren(new Option("Все темы", ""));
    const options = $("position").value === "21" ?
      Object.keys(window.HelenMathOge21Topics).map(title => [title, title]) : Object.entries(sections);
    for (const [code, title] of options) {
      if (available.has(code)) select.add(new Option(title, code));
    }
    if (available.has(previous)) select.value = previous;
  }
  refreshTopics();
  for (const pager of pagers) {
    const select = pager.querySelector("[data-page]");
    select.onchange = () => turnPage(Number(select.value));
    pager.querySelector("[data-prev]").onclick = () => turnPage(page - 1);
    pager.querySelector("[data-next]").onclick = () => turnPage(page + 1);
  }
  $("position").onchange = $("scenario").onchange = () => {refreshTopics(); refreshFilters();};
  for (const id of ["topic","practice-state","distinct"]) $(id).onchange = refreshFilters;
  $("query").oninput = refreshFilters;
  $("strategy").onchange = updateMode;
  $("browse").onclick = () => setMode(false);
  $("train").onclick = () => setMode(true);
  $("clear").onclick = () => {selected.clear(); render();};
  window.HelenMathPrint.bind({
    exam:"ОГЭ", title:"Математика", tasks:() => ordered, key:keyFor, selected,
    training:() => training && draw?.tasks || [],
    describe:t => ({code:"Код ФИПИ " + t.id, body:markup(t.statement_html + (t.options_html || "")), extended:!t.answer_format}),
    scenario:t => scenarios.get(t.scenario_guid), condition:s => markup(s.condition_html),
  });
  $("setup").onsubmit = event => {
    event.preventDefault();
    draw = makeDraw();
    render();
  };
  $("summary").textContent = "ФИПИ · заданий в банке — " + bank.tasks.length.toLocaleString("ru-RU");
  window.HelenMathCatalog = Object.freeze({
    setMode,
    setPracticeProgress({keys, solved, revealable}, check, savesProgress, reveal) {
      practice = {keys:new Set(keys), solved:new Set(savesProgress ? solved : []), revealable:new Set(revealable), check, savesProgress, reveal};
      $("practice-state-field").hidden = !savesProgress || !keys.length;
      $("practice-progress").hidden = !savesProgress || !keys.length;
      $("practice-preview-note").hidden = Boolean(keys.length);
      if (savesProgress && training) $("practice-state").value = "unsolved";
      updateProgress();
      updateMode();
    },
  });
  render();
})();
