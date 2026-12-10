(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  function element(tag, text, cls) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function bind({exam, title, tasks, key, selected, training, describe, scenario, condition}) {
    const area = $("printArea");
    const marked = () => tasks().filter(t => selected.has(key(t)));
    let preparing = false, prepared = false;
    function render(rows, answers) {
      const brand = element("p", "Helen", "wordmark");
      brand.append(element("span", "Math"));
      area.replaceChildren(brand, element("h1", exam + " · " + title, "print-title"));
      const groups = new Map();
      for (const task of rows) {
        const group = scenario?.(task);
        const id = group?.guid || key(task);
        if (!groups.has(id)) groups.set(id, {group, items:[]});
        groups.get(id).items.push(task);
      }
      const list = element("ol");
      let n = 0;
      for (const {group, items} of groups.values()) {
        if (group) {
          area.append(element("h2", "Общее условие · " + group.topic, "print-condition"), condition(group));
        }
        for (const t of items) {
          const item = describe(t);
          const meta = [t.exam_number && exam + " № " + t.exam_number, item.code,
            t.topic_codes?.length && "КЭС " + t.topic_codes.join(", ")].filter(Boolean).join(" · ");
          const row = element("article"), label = element("p", "", "print-meta");
          label.append(element("strong", ++n + "."), "  " + meta);
          row.append(label, item.body);
          area.append(row);
          if (answers) {
            const value = answers[key(t)];
            const missing = item.extended ? "Развёрнутое решение" :
              /^\/s\//.test(location.pathname) ? "Ответ пока недоступен" : "Ответ не загружен";
            list.append(element("li", value == null ? missing : String(value).replace(/(\d)\.(?=\d)/g, "$1,")));
          }
        }
      }
      if (answers) {
        const section = element("section", "", "print-answers");
        section.append(element("h2", "Ответы"), list);
        area.append(section);
      }
      for (const img of area.querySelectorAll("img")) img.loading = "eager";
    }
    async function print(rows) {
      if (preparing || !rows.length) return;
      preparing = true;
      prepared = false;
      try {
        const answers = $("print-key").checked ? await window.HelenMathPrint.getAnswers(rows.map(key)) : null;
        render(rows, answers);
        await Promise.all([...area.querySelectorAll("img")].map(img => img.decode()));
        await document.fonts.ready;
        prepared = true;
        window.print();
      } catch {
        area.replaceChildren();
        alert("Не удалось подготовить подборку. Проверьте соединение и попробуйте ещё раз.");
      } finally { preparing = false; }
    }
    $("print").onclick = () => print(marked());
    $("printDraw").onclick = () => print(training());
    window.addEventListener("beforeprint", () => {
      if (prepared) return;
      const visible = new Set([...$("list").querySelectorAll("article[data-task-id]")]
        .filter(el => !el.closest(".more-variants:not([open])")).map(el => el.dataset.taskId));
      const draw = training();
      render(selected.size ? marked() : draw.length ? draw : tasks().filter(t => visible.has(key(t))), null);
    });
    window.addEventListener("afterprint", () => { prepared = false; area.replaceChildren(); });
  }
  window.HelenMathPrint = {bind};
})();
