'use strict';

const { createHash } = require('node:crypto');

const maxPack = 8 * 1024 * 1024;
const idPattern = /^[\w-]{1,64}$/;
const treePattern = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const taskPattern = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const tags = /<\/?(?:p|ul|li|strong|table|thead|tbody|tr|th|td)>|<br>|<p class='math-lines'>|<div class='table-scroll'>|<\/div>|<th scope='row'>/g;

function invalid(message = 'Проверьте файл версии ёлки.') {
  throw Object.assign(new Error(message), { status: 400 });
}

function validText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function packInfo(pack) {
  if (pack?.engine !== 'tree' || !validText(pack.title, 120) ||
      !Array.isArray(pack.topics) || pack.topics.length !== 5 ||
      !pack.topics.every(topic => validText(topic, 180)) ||
      !Array.isArray(pack.trees) || pack.trees.length !== 6 ||
      !pack.trees.every(tree => typeof tree === 'string' && treePattern.test(tree)) ||
      !pack.images || typeof pack.images !== 'object' ||
      !Object.entries(pack.images).every(([key, data]) =>
        idPattern.test(key) && typeof data === 'string' && taskPattern.test(data)) ||
      !Array.isArray(pack.stages) || pack.stages.length !== 5) invalid();

  for (const stage of pack.stages) {
    if (!stage || !['title','done','celebration','next'].every(key => validText(stage[key], 200)) ||
        !Array.isArray(stage.cards) || !stage.cards.length || stage.cards.length > 30) invalid();
    for (const card of stage.cards) {
      if (!card || (card.review ? !validText(card.equation, 500) || !validText(card.interval, 200) :
          !validText(card.prompt, 8000)) ||
          (card.credit && card.prompt.replace(tags, '').includes('<')) ||
          !validText(card.explanation, 8000) || card.explanation.replace(tags, '').includes('<') ||
          (card.image != null && (!Object.hasOwn(pack.images, card.image) || !validText(card.alt, 200))) ||
          (card.variable != null && !validText(card.variable, 500)) ||
          !Array.isArray(card.fields) || !card.fields.length || card.fields.length > 20) invalid();
      if (card.coords && (card.fields.length !== 2 || !card.fields.every(field => field?.numeric))) invalid();
      if (card.lines && (!Array.isArray(card.lines) || !card.lines.length || card.lines.length > 20 ||
          !card.lines.every(line => validText(line, 400)) || card.fields.length !== 1)) invalid();
      if (card.solutionImage && !Object.hasOwn(pack.images, card.solutionImage)) invalid();
      for (const field of card.fields) {
        if (!field || !validText(field.label, 150) || !validText(field.answer, 400) ||
            (field.options != null && (!Array.isArray(field.options) || field.options.length < 2 ||
              field.options.length > 20 || new Set(field.options).size !== field.options.length ||
              !field.options.every(option => validText(option, 400)) || !field.options.includes(field.answer))) ||
            (field.radio && !field.options)) invalid();
      }
    }
  }
  return { title: pack.title.trim(), topics: pack.topics, total: pack.stages.reduce((sum, stage) =>
    sum + stage.cards.reduce((count, card) => count + (card.coords ? 1 : card.fields.length), 0), 0) };
}

function checkAnswer(field, input) {
  if (!field.numeric) return field.answer === input;
  const number = input.trim().replace(/−/g, '-').replace(',', '.');
  return /^[-+]?\d+(?:\.\d+)?$/.test(number) && Number(number) === Number(field.answer);
}

function createInteractives({ allDocs, getDoc, putDoc }) {
  const versions = () => allDocs('interactiveversions').map(({ id, data }) => ({ id, ...data }));
  const assignments = () => allDocs('interactiveassignments').map(({ id, data }) => ({ group: id, version: data.version }));
  const loadAttempt = (version, sid) => getDoc('interactiveattempts', JSON.stringify([version, sid]));
  const saveAttempt = (version, sid, attempt) => putDoc('interactiveattempts', JSON.stringify([version, sid]), attempt);

  function install(pack) {
    const info = packInfo(pack);
    const id = createHash('sha256').update(JSON.stringify(pack)).digest('hex').slice(0,32);
    putDoc('interactivecontent', id, pack);
    putDoc('interactiveversions', id, info);
    return id;
  }

  function assign(group, version, expected) {
    if (!idPattern.test(group) || !getDoc('groups', group)) invalid('Выберите группу.');
    if (version !== null && (typeof version !== 'string' || !idPattern.test(version) ||
        !getDoc('interactiveversions', version))) invalid('Выберите версию ёлки.');
    const current = getDoc('interactiveassignments', group)?.version ?? null;
    if (expected !== current) throw Object.assign(new Error('Назначение группы уже обновилось. Перезагрузите страницу.'), {status:409});
    putDoc('interactiveassignments', group, { version });
  }

  function teacher() {
    return { versions: versions(), assignments: assignments(), groups: allDocs('groups').map(({ id, data }) =>
      ({ id, name: data.name || 'Группа' })) };
  }

  function results(version, group) {
    if (!getDoc('interactiveversions', version)) invalid('Выберите версию ёлки.');
    const found = getDoc('groups', group);
    if (!found) invalid('Выберите группу.');
    return (found.students || []).map(student => {
      const attempt = loadAttempt(version, student.id);
      return { name: student.name, started: Boolean(attempt), stages: attempt?.stages || 0,
        correct: attempt?.correct || 0, answered: attempt?.answered || 0 };
    });
  }

  function available(gids) {
    return [...new Set(assignments().filter(row => gids.has(row.group) && row.version).map(row => row.version))];
  }

  function student(ctx) {
    return available(ctx.gids).map(id => {
      const version = getDoc('interactiveversions', id);
      if (!version) return null;
      const attempt = loadAttempt(id, ctx.sid);
      return { id, title: version.title, started: Boolean(attempt), finished: attempt?.stages === 5 };
    }).filter(Boolean);
  }

  function game(ctx, id, update) {
    if (!ctx || !available(ctx.gids).includes(id)) return null;
    const pack = getDoc('interactivecontent', id);
    if (!pack) return null;
    const saved = loadAttempt(id, ctx.sid);
    const attempt = saved || { answers: [], correct: 0, answered: 0, stages: 0 };
    const cards = pack.stages.flatMap(stage => stage.cards);
    if (update?.index != null) {
      const { index, values } = update;
      if (!Number.isInteger(index) || index < 0 || index > attempt.answers.length || !cards[index]) {
        invalid('Откройте текущее задание и попробуйте ещё раз.');
      }
      const fields = cards[index].fields;
      if (index === attempt.answers.length) {
        if (!Array.isArray(values) || values.length !== fields.length || !fields.every((field, i) =>
          validText(values[i], 400) && (!field.options || field.options.includes(values[i])))) {
          invalid('Ответьте на все вопросы в задании.');
        }
        attempt.answers.push(values);
        const right = fields.filter((field, i) => checkAnswer(field, values[i])).length;
        attempt.correct += cards[index].coords ? Number(right === fields.length) : right;
        attempt.answered += cards[index].coords ? 1 : fields.length;
        let cutoff = 0;
        attempt.stages = pack.stages.filter(stage => (cutoff += stage.cards.length) <= attempt.answers.length).length;
        saveAttempt(id, ctx.sid, attempt);
      }
    } else if (update?.start === true && !saved) {
      saveAttempt(id, ctx.sid, attempt);
    }
    let index = 0;
    const stages = pack.stages.map(stage => ({
      ...stage, cards: stage.cards.map(card => {
        if (index++ < attempt.answers.length) return card;
        const { explanation, fields, ...question } = card;
        return { ...question, fields: fields.map(({ answer, ...field }) => field) };
      })
    }));
    return { stages, answers: attempt.answers, ...(update?.index == null ? { images: pack.images, trees: pack.trees } : {}) };
  }

  return { install, assign, teacher, results, student, game };
}

module.exports = { createInteractives, maxPack };
