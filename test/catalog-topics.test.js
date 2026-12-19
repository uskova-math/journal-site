'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {egeTheme, advancedInfo} = require('../server/practice-topics');

test('every OGE task belongs to a visible topic and exactly one family within its position', () => {
  const context = {window:{}};
  for (const file of ['catalog-data.js','types.js']) {
    const source = fs.readFileSync(path.join(__dirname, '../public/static/oge-catalog', file), 'utf8');
    require('node:vm').runInNewContext(source, context);
  }
  const {HelenMathOgeData:bank, HelenMathOgeTypes:families} = context.window;
  const byId = new Map(bank.tasks.map(t => [t.id,t]));
  const seen = new Set();
  for (const ids of families) {
    const positions = new Set();
    for (const id of ids) {
      const task = byId.get(id);
      assert.ok(task && !seen.has(id), id);
      seen.add(id);
      positions.add(task.exam_number);
      assert.ok(task.topic_codes.some(c => bank.topics[c] && /^[1-8](\.|$)/.test(c)), id);
    }
    assert.equal(positions.size, 1);
  }
  assert.equal(seen.size, bank.tasks.length);
  assert.equal(new Set(bank.tasks.map(t => t.exam_number)).size, 25);
  const byFamily = new Map(families.flatMap(ids => ids.map(id => [id, ids])));
  const assigned = new Set();
  for (const refs of Object.values(context.window.HelenMathOge21Topics)) {
    for (const ref of refs) {
      for (const id of byFamily.get(ref)) {
        assert.equal(byId.get(id).exam_number, 21);
        assert.ok(!assigned.has(id), id);
        assigned.add(id);
      }
    }
  }
  assert.equal(assigned.size, bank.tasks.filter(t => t.exam_number === 21).length);
});

test('every FIPI exam position has complete topic coverage', () => {
  const source = fs.readFileSync(path.join(__dirname, '../server/fipi-catalog-source.js'), 'utf8');
  const bank = JSON.parse(source.slice(source.indexOf('{'), source.lastIndexOf('}') + 1));
  const types = new Set();
  for (const t of bank.tasks) {
    assert.ok(egeTheme(t.prototype_id, t.exam_number), t.prototype_id);
    assert.equal(bank.prototypes[t.prototype_id].exam_number, t.exam_number);
    if (t.exam_number === 10) types.add(t.prototype_id);
  }
  assert.equal(new Set(bank.tasks.map(t => t.exam_number)).size, 19);
  assert.equal(types.size, 19);
});

test('book variants share a pattern while different tasks can share a topic', () => {
  const task = (source_number, role) => advancedInfo({exam_number:10, source_number, role});
  assert.deepEqual(task(1,'main'), task(1,'homework'));
  assert.deepEqual(task(1,'main'), {theme:'Движение',pattern:'10-06'});
  assert.equal(task(23).theme, task(1).theme);
  assert.notEqual(task(23).pattern, task(1).pattern);
  assert.equal(task(70).pattern, task(73).pattern);
  assert.equal(task(70).theme, 'Работа');
  assert.equal(task(56).theme, 'Проценты, смеси и сплавы');
});
