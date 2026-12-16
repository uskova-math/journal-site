(() => {
  const versions = document.querySelector('#versions');
  const notice = document.querySelector('#notice');
  const upload = document.querySelector('#import');
  const add = document.querySelector('#add');
  const results = document.querySelector('#results');
  const versionSelect = results.elements.version;
  const groupSelect = results.elements.group;
  const report = document.querySelector('#report');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);
  const option = (value, label) => '<option value="'+esc(value)+'">'+esc(label)+'</option>';

  async function request(url, body) {
    const response = await fetch('/api/interactives'+url, body === undefined ? undefined : {
      method:'POST', headers:{'Content-Type':'application/json','X-Journal':'interactives'}, body
    });
    if (response.status === 401) throw new Error('Войдите в учительский кабинет ещё раз.');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Попробуйте ещё раз.');
    return data;
  }

  const refresh = results.querySelector('[type=submit]');
  const changeVersion = document.querySelector('#change-version');
  let assignments = new Map();
  let requestId = 0;

  function chooseVersion(preferred) {
    const count = versionSelect.options.length - 1;
    versionSelect.value = preferred || assignments.get(groupSelect.value) ||
      (count === 1 ? versionSelect.options[1].value : '');
    const multiple = groupSelect.value && count > 1;
    versionSelect.parentElement.hidden = !multiple || !!versionSelect.value;
    changeVersion.hidden = !multiple || !versionSelect.value;
    showResults();
  }
  groupSelect.addEventListener('change', () => chooseVersion());
  changeVersion.addEventListener('click', () => {
    changeVersion.hidden = true;
    versionSelect.parentElement.hidden = false;
    versionSelect.focus();
  });
  versionSelect.addEventListener('change', showResults);

  async function load(group, versionId) {
    const data = await request('');
    const oldVersion = versionId || versionSelect.value;
    const oldGroup = group || groupSelect.value;
    const assignmentByGroup = new Map(data.assignments.map(row => [row.group, row.version]));
    const allGroups = data.groups.map(group => option(group.id,group.name)).join('');
    versionSelect.innerHTML = option('', 'Выберите версию')+data.versions.map(v => option(v.id,v.title)).join('');
    groupSelect.innerHTML = option('', 'Выберите группу')+allGroups;
    assignments = assignmentByGroup;
    if (data.groups.some(g => g.id === oldGroup)) groupSelect.value = oldGroup;
    chooseVersion(data.versions.some(v => v.id === oldVersion) ? oldVersion : '');
    const versionNames = new Map(data.versions.map(v => [v.id,v.title]));
    versions.innerHTML = data.versions.map(version => {
      const currentGroups = data.groups.filter(g => assignmentByGroup.get(g.id) === version.id);
      const groupOptions = data.groups.map(g => {
        const current = assignmentByGroup.get(g.id);
        const description = current === version.id ? ' · открыта эта версия' :
          current ? ' · открыта '+versionNames.get(current) : '';
        return option(g.id,g.name+description);
      }).join('');
      return '<article><h3>'+esc(version.title)+'</h3><ul>'+version.topics.map(topic => '<li>'+esc(topic)+'</li>').join('')+
        '</ul><p>Открыта для групп: '+(currentGroups.map(g => esc(g.name)).join(', ') || 'пока закрыта для всех')+'</p>'+
        '<form class="actions" data-version="'+esc(version.id)+'"><label>Группа<select name="group" required>'+
        option('', 'Выберите группу')+groupOptions+'</select></label>'+
        '<button name="action" value="open">Открыть группе</button><button name="action" value="close">Закрыть группе</button></form></article>';
    }).join('') || '<p>Загрузите файл первой версии, чтобы назначить её группе.</p>';
    versions.querySelectorAll('form').forEach(form => form.addEventListener('submit',async event => {
      event.preventDefault();
      const group = form.elements.group.value;
      const version = form.dataset.version;
      const closing = event.submitter?.value === 'close';
      if (closing && assignmentByGroup.get(group) !== version) {
        notice.textContent = 'Для этой группы данная версия уже закрыта.';
        return;
      }
      const buttons = [...form.querySelectorAll('button')];
      buttons.forEach(button => {button.disabled = true;});
      try {
        await request('/assign',JSON.stringify({group,version:closing ? null : version, expected:assignmentByGroup.get(group) ?? null}));
        notice.textContent = closing ? 'Доступ закрыт. Результаты сохранены.' : 'Версия открыта выбранной группе.';
        await load(group, version);
      } catch (error) {
        notice.textContent = error.message;
        buttons.forEach(button => {button.disabled = false;});
      }
    }));
    add.disabled = false;
  }

  add.addEventListener('click',() => {
    upload.hidden = !upload.hidden;
    add.setAttribute('aria-expanded',String(!upload.hidden));
    if (!upload.hidden) upload.elements.pack.focus();
  });
  upload.addEventListener('submit',async event => {
    event.preventDefault();
    const file = upload.elements.pack.files[0];
    if (!file) return;
    if (file.size > 8*1024*1024) {
      notice.textContent = 'Выберите файл меньше 8 МБ.';
      return;
    }
    const button = event.submitter;
    button.disabled = true;
    try {
      await request('',await file.text());
      upload.reset();
      upload.hidden = true;
      add.setAttribute('aria-expanded','false');
      notice.textContent = 'Версия добавлена. Теперь выберите нужную группу.';
      await load();
    } catch (error) {
      notice.textContent = error.message;
    } finally { button.disabled = false; }
  });
  results.addEventListener('submit', event => {
    event.preventDefault();
    showResults();
  });
  async function showResults() {
    const id = ++requestId;
    refresh.disabled = true;
    report.textContent = '';
    if (!groupSelect.value || !versionSelect.value) return;
    report.textContent = 'Загружаю результаты…';
    const title = esc(versionSelect.selectedOptions[0].textContent);
    const params = new URLSearchParams({version:versionSelect.value,group:groupSelect.value});
    try {
      const {students} = await request('/results?'+params);
      if (id !== requestId) return;
      report.innerHTML = '<p>'+title+'</p>' + (students.length ? '<table><thead><tr><th>Ученик</th><th>Статус</th><th>Этапы</th><th>Верно с первой попытки</th></tr></thead><tbody>'+
        students.map(row=>'<tr><td>'+esc(row.name)+'</td><td data-label="Статус">'+(row.stages===5?'Завершил':row.started?'В процессе':'Не начал')+
          '</td><td data-label="Этапы">'+row.stages+' из 5</td><td data-label="Верно с первой попытки">'+row.correct+' из '+row.answered+'</td></tr>').join('')+'</tbody></table>' :
        '<p>В группе пока нет учеников.</p>');
    } catch (error) { if (id === requestId) report.textContent = error.message; }
    finally { if (id === requestId) refresh.disabled = false; }
  }
  load().catch(error => {notice.textContent=error.message;});
})();
