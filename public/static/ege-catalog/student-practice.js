(() => {
  const student = /^\/s\/([\w-]{10,64})\/practice\/?$/.exec(location.pathname);
  const teacher = location.pathname === "/t/practice";
  const oge = document.body.dataset.exam === "oge";
  const publicUrl = oge ? "/api/oge-practice" : "/api/fipi-practice";
  const studentUrl = student && "/api/s/" + student[1] + "/practice-progress" + (oge ? "?exam=oge" : "");
  window.HelenMathPrint.getAnswers = async keys => {
    const url = teacher ? "/api/practice-bank/print-answers" : studentUrl || publicUrl;
    const answers = {};
    for (let i = 0; i < keys.length; i += 50) {
      const response = await fetch(url, {
        method:"POST", credentials:teacher ? "same-origin" : "omit",
        headers:{"Content-Type":"application/json", ...(teacher ? {"X-Journal":"1"} : {})},
        body:JSON.stringify({action:"print", keys:keys.slice(i, i + 50)}),
      });
      if (!response.ok) throw new Error("Не удалось загрузить ответы для печати.");
      Object.assign(answers, (await response.json()).answers);
    }
    return answers;
  };
  if (!student && !teacher) {
    loadProgress(publicUrl, false);
    return;
  }

  const cabinet = student ? "/s/" + student[1] : "/t/";
  const api = student ? "/api/s/" + student[1] : "/api/practice-bank";
  if (!oge) document.getElementById("source-field").hidden = false;
  if (student) document.getElementById("print-key-label").textContent = "С ответами на отдельной странице (только решённые задачи и просмотренные ответы)";
  const frame = window.frameElement;
  const embedded = frame && new URLSearchParams(location.search).get("embedded") === "1";
  const home = document.getElementById("practice-home");
  home.textContent = teacher ? "Журнал преподавателя" : "Личный кабинет";
  home.href = cabinet;
  const materials = document.getElementById("materials-mode");
  if (student) {
    materials.href = cabinet + "#tasks-materials";
    materials.hidden = false;
  }
  if (embedded) {
    document.documentElement.classList.add("embedded-catalog-document");
    document.body.classList.add("embedded-catalog");
    const main = document.querySelector("main");
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(main.getBoundingClientRect().height);
      if (height > 0) frame.style.height = height + "px";
    });
    observer.observe(main);
  }
  if (oge) {
    loadProgress(student ? api + "/practice-progress?exam=oge" : "/api/oge-practice", Boolean(student));
    return;
  }
  const status = document.getElementById("advanced-status");
  status.textContent = "Загружаются продвинутые задания…";
  status.hidden = false;

  fetch(api + (teacher ? "/tasks" : "/practice"), {credentials: teacher ? "same-origin" : "omit"})
    .then(response => {
      if (!response.ok) throw new Error("Список заданий недоступен.");
      return response.json();
    })
    .then(rows => {
      window.HelenMathCatalog.setAdvancedTasks(rows);
      document.getElementById("advanced-note").hidden = !(student && rows.length);
      const source = document.getElementById("bank");
      if (rows.length) for (const option of source.options) option.hidden = option.disabled = false;
      if (rows.length) source.value = "all";
      source.dispatchEvent(new Event("change"));
      status.hidden = true;
    })
    .catch(() => {
      status.textContent = "Не удалось загрузить продвинутые задания. Задания ФИПИ доступны.";
    });

  if (student) loadProgress(api + "/practice-progress", true);

  async function loadProgress(url, savesProgress) {
    try {
      const response = await fetch(url, {credentials:"omit"});
      if (!response.ok) throw new Error("Автопроверка недоступна.");
      async function submit(body) {
        const check = await fetch(url, {
          method:"POST", credentials:"omit", headers:{"Content-Type":"application/json"},
          body:JSON.stringify(body),
        });
        if (!check.ok) throw new Error("Проверка недоступна.");
        return check.json();
      }
      window.HelenMathCatalog.setPracticeProgress(await response.json(),
        (key, answer) => submit({key, answer}), savesProgress, key => submit({key, action:"reveal"}));
    } catch {
      const message = document.getElementById("practice-preview-note");
      message.textContent = "Автопроверка временно недоступна.";
      message.hidden = false;
    }
  }
})();
