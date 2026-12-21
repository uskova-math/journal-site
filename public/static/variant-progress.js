(() => {
  function append(previous, attempt) {
    const state = previous || {};
    const correct = new Set((attempt.correct || []).map(String));
    const answers = attempt.answers || {};
    const results = Object.assign(Object.create(null), state.results);
    const wrong = Object.assign(Object.create(null), state.wrong);
    for (const n of Object.keys(answers)) {
      const ok = correct.has(n);
      results[n] = {answer:answers[n], correct:ok};
      if (!ok) wrong[n] = (wrong[n] || 0) + 1;
    }
    return {
      first:state.first ?? correct.size,
      best:Math.max(state.best || 0, correct.size),
      count:(state.count || 0) + 1,
      results, wrong,
    };
  }

  function summarize(record, part1) {
    if (!record?.attempts?.length) return null;
    const state = record.attempts.reduce(append, record.previousAttempts);
    const numbers = part1.map(t => String(t.n));
    return {
      ...state, total:numbers.length,
      solved:numbers.filter(n => state.results[n]?.correct),
      mistakes:numbers.filter(n => state.results[n] && !state.results[n].correct),
      omitted:numbers.filter(n => !state.results[n]),
    };
  }

  function groupExam(group, overrides = {}) {
    const assigned = overrides[group.id];
    if (assigned === 'ege' || assigned === 'oge') return assigned;
    if (assigned === 'none') return null;
    if (/огэ|омикрон|omicron/i.test(group.name)) return 'oge';
    if (/егэ|альфа|бет+а|alpha|bet+a/i.test(group.name)) return 'ege';
    return null;
  }

  function variantExam(variant) {
    return variant.exam === 'oge' ? 'oge' : 'ege';
  }

  function variantScoreExam(variant, group, overrides = {}) {
    const assigned = overrides[group.id];
    if (assigned === 'ege' || assigned === 'oge' || assigned === 'none') return groupExam(group, overrides);
    if (variant.exam === 'ege' || variant.exam === 'oge') return variant.exam;
    return groupExam(group, overrides);
  }

  function score(result, hasP2, points, scale) {
    const p2 = Number.isFinite(points) ? points : null;
    const pending = hasP2 && p2 === null;
    const primary = pending ? null : result.first + (hasP2 ? p2 : 0);
    const converted = primary === null ? null : scale?.[primary];
    return {p1:result.first, total:result.total, fix:result.count > 1 ? result.solved.length : null,
      tries:result.count, hasP2, p2, pending, primary, secondary:Number.isFinite(converted) ? converted : null};
  }

  const api = {append, summarize, groupExam, variantExam, variantScoreExam, score};
  if (typeof module === "object" && module.exports) module.exports = api;
  else window.variantProgress = api;
})();
