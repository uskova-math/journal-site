'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {egeTheme, advancedInfo} = require('../server/practice-topics');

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
