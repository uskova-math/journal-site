(async () => {
  const activity = document.querySelector("#activity");
  const path = location.pathname;
  document.querySelector("#back").href = path.split("/tree/")[0]+"/";
  async function request(body) {
    const response = await fetch("/api"+path, {method:"POST",
      headers:{"Content-Type":"application/json","X-Journal":"tree"}, body:JSON.stringify(body)});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Не удалось открыть задания.");
    return data;
  }
  let DEMO;
  try { DEMO = await request({start:true}); }
  catch {
    activity.textContent = "Не удалось открыть задания. Обновите страницу или вернитесь в кабинет.";
    return;
  }
  let stages, cards, answers;
  let reviewing = false;
  function setState(data) {
    stages = data.stages;
    cards = stages.flatMap((stage, level) =>
      stage.cards.map((card, index) => ({...card, level, within:index, total:stage.cards.length})));
    answers = data.answers;
  }
  setState(DEMO);
  const format = s => String(s).replace(/^-/, "−").replace(".", ",");
  const normalize = s => String(s).trim().replace(/−/g, "-").replace(",", ".");
  const escape = s => String(s).replace(/[&<>"']/g, ch =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]);
  const treeSteps = ["Ветки","Гирлянда","Огни","Игрушки","Звезда"];
  const actions = ["Расправляем ветки","Вешаем гирлянду","Зажигаем гирлянду","Вешаем игрушки","Ставим звезду"];
  const isCorrect = (field,value) => field.numeric ?
    /^[-+]?\d+(?:\.\d+)?$/.test(normalize(value)) && Number(normalize(value)) === Number(field.answer) :
    value === field.answer;
  const completed = () => {
    let cutoff = 0;
    return stages.filter(stage => (cutoff += stage.cards.length) <= answers.length).length;
  };
  function stats() {
    return answers.reduce((sum, values, index) => {
      const {fields} = cards[index];
      const right = fields.filter((field,i) => isCorrect(field,values[i])).length;
      return {
        right:sum.right + (cards[index].coords ? Number(right === fields.length) : right),
        total:sum.total + (cards[index].coords ? 1 : fields.length),
      };
    }, {right:0,total:0});
  }
  function fieldMarkup(field, i, saved) {
    const disabled = saved ? " disabled" : "";
    const name = ' name="a'+i+'" aria-label="'+escape(field.label)+'"';
    const value = saved?.[i] || "";
    if (field.radio) {
      return '<fieldset class="equation-choices"><legend>'+escape(field.label)+'</legend>'+
        field.options.map(option => '<label><input type="radio" name="a'+i+'" value="'+escape(option)+'" required'+disabled+
          (option === value ? ' checked' : '')+'><span>'+escape(option)+'</span></label>').join("")+'</fieldset>';
    }
    const input = field.options ?
      '<select required'+name+disabled+'><option value="">Выбрать</option>'+
      field.options.map(option => '<option'+(option === value ? " selected" : "")+'>'+escape(option)+'</option>').join("")+'</select>' :
      '<input type="text" required'+name+' inputmode="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="'+escape(value)+'"'+disabled+'>';
    return '<label class="pair"><span>'+escape(field.label)+'</span>'+input+'</label>';
  }
  function controls(card, saved) {
    if (card.lines) {
      const selected = saved ? saved[0].split(", ") : [];
      const rows = card.lines.map((line, i) =>
        '<label class="step-row"><input type="checkbox" name="a0" value="'+(i+1)+'"'+
        (saved ? ' disabled' : '')+(selected.includes(String(i+1)) ? ' checked' : '')+'>'+
        (i+1)+'. '+escape(line)+'</label>');
      return '<p><b>Отметь все шаги, на которых ученик допустил новую ошибку.</b></p>'+
        '<p>Если дальше он верно считает с уже полученными данными, эти строки отмечать не нужно.</p>'+rows.join("");
    }
    if (card.coords) {
      const inputs = card.fields.map((field,i) =>
        '<input type="text" inputmode="text" required name="a'+i+'" aria-label="'+escape(field.label)+'"'+
        (saved ? ' disabled value="'+escape(saved[i])+'"' : '')+'>');
      return '<div class="coords">('+inputs.join(' ; ')+')</div>';
    }
    return '<div class="fields">'+card.fields.map((field,i) => fieldMarkup(field,i,saved)).join("")+'</div>';
  }
  function render() {
    const progress = completed(), score = stats();
    const index = reviewing ? answers.length - 1 : answers.length;
    const card = cards[index];
    document.querySelector("#tree-status").textContent = actions[progress] || "Ёлка наряжена";
    const tree = document.querySelector("#tree");
    tree.src = DEMO.trees[progress];
    tree.alt = progress ? stages[progress - 1].done : "Ёлка связана верёвками";
    document.querySelector("#steps").innerHTML = treeSteps.map((label, i) =>
      '<li'+(i < progress ? ' class="done" aria-label="'+label+': готово"' : i === progress ? ' aria-current="step"' : '')+'>'+
      '<span>'+escape(label)+'</span><span class="step-check" aria-hidden="true">'+(i < progress ? '✓' : '')+'</span></li>').join("");
    if (!card) {
      activity.innerHTML = '<h2>Ёлка наряжена!</h2><p class="score">Верно с первой попытки: '+score.right+' из '+score.total+'</p><p>Пройдены все пять этапов.</p>';
      return;
    }
    const stage = stages[card.level], saved = reviewing ? answers[index] : null;
    let markup = '<div class="card-meta"><span>Задание '+(card.within + 1)+' из '+card.total+'</span><span class="score">Верно: '+score.right+' из '+score.total+'</span></div>'+
      '<h2>'+stage.title+'</h2>';
    if (card.lines && card.title) markup += '<h3>'+escape(card.title)+'</h3>';
    if (card.review) {
      markup += '<div class="equation-prompt"><p>Решить уравнение</p><p class="equation">'+escape(card.equation)+'</p><p>Отобрать корни на <span class="interval">'+escape(card.interval)+'</span>.</p></div>';
    } else if (card.credit) {
      markup += '<div class="credit-prompt">'+card.prompt+'</div><p><strong>Какую модель кредита здесь нужно использовать?</strong></p>';
    } else {
      markup += '<p>'+escape(card.prompt)+'</p>';
      if (card.variable) markup += '<p class="variable">'+escape(card.variable)+'</p>';
    }
    if (card.image) {
      const image = '<img class="task-image" alt="'+escape(card.alt)+'" src="'+DEMO.images[saved && card.solutionImage ? card.solutionImage : card.image]+'">';
      markup += card.review ? '<details open><summary>Решение ученика</summary>'+image+'</details><p>Выставьте 0 или 1 балл отдельно за каждый пункт.</p>' : image;
    }
    markup += '<form>'+controls(card,saved);
    if (!saved) markup += '<button type="submit" class="primary">Проверить</button>';
    markup += '</form>';
    if (saved) {
      const right = card.fields.filter((field,i) => isCorrect(field,saved[i])).length;
      const last = card.within + 1 === card.total;
      const flag = right === card.fields.length ? "Верно!" : "Разбор";
      const corrections = card.fields.map((field,i) => {
        if (isCorrect(field,saved[i])) return "";
        if (field.radio) return '<p>Правильное уравнение</p><p class="feedback-equation"><strong>'+escape(field.answer)+'</strong></p>';
        return '<p>'+escape(card.lines ? "Строки с ошибками" : card.fields.length === 1 ? "Правильный ответ" : field.label)+': <strong>'+
          escape(field.numeric ? format(field.answer) : field.answer)+'</strong></p>';
      }).join("");
      const explanation = card.explanation.startsWith("<p>") ? card.explanation : '<p>'+escape(card.explanation)+'</p>';
      const transition = last ? '<div class="stage-finished" role="status"><strong>'+escape(stage.celebration)+'</strong> '+
        escape(stage.next)+'</div>' : '';
      markup += '<div class="feedback" aria-live="polite"><strong>'+flag+'</strong>'+corrections+explanation+'</div>'+transition+
        '<button type="button" class="primary advance" data-next>'+
        (index === cards.length - 1 ? 'Посмотреть результат' : last ? 'Следующий этап' : 'Следующее задание')+'</button>';
    }
    activity.innerHTML = markup;
  }
  function showNext() {
    const button = activity.querySelector("[data-next], .primary");
    if (button) button.focus({preventScroll:true});
    if (matchMedia("(max-width:720px)").matches && !reviewing) activity.scrollIntoView({block:"start"});
  }
  activity.addEventListener("submit", async event => {
    event.preventDefault();
    if (reviewing || answers.length >= cards.length) return;
    const form = event.target;
    const button = form.querySelector("button");
    if (button.disabled) return;
    const values = new FormData(form);
    const index = answers.length;
    if (cards[index].lines && !values.has("a0")) {
      form.querySelector(".game-error")?.remove();
      const hint = document.createElement("p");
      hint.className = "game-error";
      hint.setAttribute("role","alert");
      hint.textContent = "Выбери хотя бы одну строку.";
      form.append(hint);
      return;
    }
    button.disabled = true;
    form.querySelector(".game-error")?.remove();
    try {
      setState(await request({index, values:cards[index].fields.map((_,i) => values.getAll("a"+i).join(", "))}));
      reviewing = true;
      render(); showNext();
    } catch (error) {
      const status = document.createElement("p");
      status.className = "game-error";
      status.setAttribute("role","alert");
      status.textContent = error instanceof TypeError ?
        "Связь прервалась. Нажмите «Проверить» ещё раз." : error.message;
      form.append(status);
      button.disabled = false;
    }
  });
  activity.addEventListener("click", event => {
    if (!event.target.closest("[data-next]")) return;
    reviewing = false;
    render(); showNext();
  });

  function line(ctx, points, fill, width=1) {
    ctx.beginPath();
    points.forEach(([x,y],i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
    if (fill) { ctx.closePath(); ctx.fill(); }
    else { ctx.lineWidth = width; ctx.stroke(); }
  }
  function bulb(ctx,x,y,color,angle,height,lit=true) {
    ctx.save(); ctx.translate(x,y); ctx.rotate(angle);
    ctx.fillStyle=lit?color:"#52655a";
    if (lit) { ctx.shadowColor=color; ctx.shadowBlur=height*.8; }
    ctx.beginPath(); ctx.ellipse(0,height*.44,height*.22,height*.48,0,0,2*Math.PI); ctx.fill();
    ctx.shadowBlur=0;ctx.fillStyle="#617970";ctx.fillRect(-height*.15,-height*.18,height*.3,height*.23);ctx.restore();
  }
  function firSilhouette(ctx,x,y,w,h,color) {
    ctx.fillStyle=color;
    line(ctx,[[x,y-h],[x-w*.25,y-h*.65],[x-w*.16,y-h*.67],[x-w*.39,y-h*.35],
      [x-w*.25,y-h*.40],[x-w*.51,y],[x+w*.51,y],[x+w*.25,y-h*.40],
      [x+w*.39,y-h*.35],[x+w*.16,y-h*.67],[x+w*.25,y-h*.65]],true);
  }
  function drawBackground() {
    const canvas = document.querySelector("#background"), dpr = Math.min(devicePixelRatio || 1,2);
    const w=canvas.clientWidth,h=canvas.clientHeight;
    const pw=Math.round(w*dpr),ph=Math.round(h*dpr);
    if(canvas.width===pw && canvas.height===ph && canvas.dataset.drawn) return;
    canvas.width=pw;canvas.height=ph;
    canvas.dataset.drawn="true";
    const ctx=canvas.getContext("2d");ctx.scale(dpr,dpr);
    {
      for (let i=0;i<32;i++) {
        const x=(i*163.31)%w,y=h+13-(i%3)*16,size=85+(i*53)%190;
        firSilhouette(ctx,x,y,size*.58,size,i%3 ? "#112229" : "#1d3841");
      }
      ctx.fillStyle="#dacfea72";
      for(let i=0;i<40;i++){ctx.beginPath();ctx.arc((i*71.37)%w,(i*59.13)%h,1+(i%3)*.65,0,2*Math.PI);ctx.fill();}
    }
    const palette=["#f0d7ff","#8dcef4","#fff0c0"];
    for(let row=0;row<2;row++){
      const start=row?-w*.22:-w*.08, span=row?w*1.04:w*1.19;
      const curve=t=> (row?15:31) + (row?25:57)*Math.sin(Math.PI*t)+t*(row?-30:20);
      ctx.strokeStyle="#748b92";
      line(ctx,Array.from({length:41},(_,i)=>[start+span*i/40,curve(i/40)]),false,1.3);
      const n=Math.max(9,Math.ceil(w/54));
      for(let i=0;i<n;i++){
        const t=(i+.45)/n;
        bulb(ctx,start+span*t,curve(t),palette[(i+row)%3],((i%3)-1)*.16,w<720?12:19);
      }
    }
  }
  addEventListener("resize",drawBackground);
  drawBackground();render();
})();
