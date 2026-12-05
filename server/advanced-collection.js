'use strict';
const {readZip, invalid} = require('./archive');

function readAdvancedCollection(bytes) {
  const rows = [], files = new Map(), ids = new Set(), orders = new Set();
  const zip = readZip(bytes);
  let source;
  try { source = JSON.parse(zip.read('advanced-tasks.json').toString('utf8')); }
  catch { throw invalid('В ZIP нужен файл advanced-tasks.json.'); }
  if (!Array.isArray(source) || !source.length || source.length > 5000) throw invalid('В архиве нет списка продвинутых задач.');
    for (const row of source) {
      if (!row || typeof row !== 'object') throw invalid('Карточка продвинутого банка имеет неверный формат.');
      const {id, exam_number, prototype_id, prototype_title, catalog_order, source_number,
        role, role_title, answer_type, images} = row;
      const exam = String(exam_number).padStart(2, '0');
      const number = String(source_number).padStart(3, '0');
      const suffix = role === 'main' ? 'a' : 'dz';
      const name = exam + '-' + number + '-' + suffix + '.webp';
      const expectedPath = 'images/' + exam + '/' + name;
      if (!Number.isInteger(exam_number) || exam_number < 1 || exam_number > 19 ||
          !Number.isInteger(source_number) || source_number < 1 || source_number > 999 ||
          !['main', 'homework'].includes(role) || typeof role_title !== 'string' ||
          !Number.isInteger(catalog_order) || catalog_order < 1 || orders.has(catalog_order) ||
          id !== 'pif-' + exam + '-' + number + '-' + suffix || ids.has(id) ||
          prototype_id !== 'hm/pif-' + exam + '-' + number || typeof prototype_title !== 'string' ||
          !Array.isArray(images) || images.length !== 1 || images[0]?.src !== expectedPath) {
        throw invalid('Карточка продвинутого банка имеет неверный формат.');
      }
      const picture = zip.read(expectedPath);
      if (!picture || picture.toString('ascii', 0, 4) !== 'RIFF' || picture.toString('ascii', 8, 12) !== 'WEBP')
        throw invalid('В ZIP отсутствует рисунок WebP для ' + id + '.');
      const {alt, width, height} = images[0];
      rows.push({id, exam_number, prototype_id, prototype_title, catalog_order, source_number, role, role_title,
        answer_type, images:[{name, alt, width, height}]});
      files.set(name, expectedPath);
      ids.add(id);
      orders.add(catalog_order);
    }
    rows.sort((a, b) => a.catalog_order - b.catalog_order);
    return {rows, files, readImage:name => files.has(name) ? zip.read(files.get(name)) : null};
}

module.exports = {readAdvancedCollection};
