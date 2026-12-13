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

  async function load() {
    const data = await request('');
    const oldVersion = versionSelect.value;
    const oldGroup = groupSelect.value;
    const assignmentByGroup = new Map(data.assignments.map(row => [row.group, row.version]));
    const allGroups = data.groups.map(group => option(group.id,group.name)).join('');
    versionSelect.innerHTML = option('', 'Выберите версию')+data.versions.map(v => option(v.id,v.title)).join('');
    groupSelect.innerHTML = option('', 'Выберите группу')+allGroups;
    const canReport = Boolean(data.versions.length && data.groups.length);
    results.querySelector('button').disabled = !canReport;
    if (data.versions.some(v => v.id === oldVersion)) versionSelect.value = oldVersion;
    if (data.groups.some(g => g.id === oldGroup)) groupSelect.value = oldGroup;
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
        await load();
        versionSelect.value = version;
        groupSelect.value = group;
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
  results.addEventListener('submit',async event => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    const params = new URLSearchParams({version:versionSelect.value,group:groupSelect.value});
    try {
      const {students} = await request('/results?'+params);
      report.innerHTML = students.length ? '<table><thead><tr><th>Ученик</th><th>Статус</th><th>Этапы</th><th>Верно с первой попытки</th></tr></thead><tbody>'+
        students.map(row=>'<tr><td>'+esc(row.name)+'</td><td>'+(row.stages===5?'Завершил':row.started?'В процессе':'Не начал')+
          '</td><td>'+row.stages+' из 5</td><td>'+row.correct+' из '+row.answered+'</td></tr>').join('')+'</tbody></table>' :
        '<p>В группе пока нет учеников.</p>';
    } catch (error) { report.textContent = error.message; }
    finally { button.disabled = false; }
  });
  load().catch(error => {notice.textContent=error.message;});
})();
