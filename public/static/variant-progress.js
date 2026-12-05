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

  const api = {append, summarize};
  if (typeof module === "object" && module.exports) module.exports = api;
  else window.variantProgress = api;
})();
