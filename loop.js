export const LIMITS = [10, 20, 30, 60];

export function localDate(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function tomorrowDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return localDate(new Date(y, m - 1, d + 1));
}

export function createState(subject = 'english', limit = 20, date = localDate()) {
  return {
    subject,
    limit,
    nextLimit: null,
    day: { date, seconds: 0, told: false },
    round: { number: 1, study: 4, fun: 2, watched: [], skipped: 0, funShown: 0, phase: 'study' },
    shown: {},
    turn: 0,
    queue: [],
    hidden: [],
  };
}

export function createFunState() {
  return { shown: {}, turn: 0 };
}

export function rollDay(state, date) {
  if (state.day.date === date) return state;
  let { limit, nextLimit } = state;
  if (nextLimit && nextLimit.from <= date) {
    limit = nextLimit.minutes;
    nextLimit = null;
  }
  return {
    ...state,
    limit,
    nextLimit,
    day: { date, seconds: 0, told: false },
  };
}

export function parseState(raw, date) {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (
      !s || typeof s !== 'object' ||
      typeof s.subject !== 'string' ||
      typeof s.limit !== 'number' ||
      !s.day || typeof s.day.date !== 'string' || typeof s.day.seconds !== 'number' || typeof s.day.told !== 'boolean' ||
      !s.round || typeof s.round.number !== 'number' || typeof s.round.study !== 'number' ||
      typeof s.round.fun !== 'number' || !Array.isArray(s.round.watched) ||
      typeof s.round.skipped !== 'number' || typeof s.round.funShown !== 'number' ||
      !['study', 'question', 'fun'].includes(s.round.phase) ||
      !s.shown || typeof s.shown !== 'object' ||
      typeof s.turn !== 'number' ||
      !Array.isArray(s.queue) ||
      !Array.isArray(s.hidden)
    ) {
      return null;
    }
    return rollDay(s, date);
  } catch {
    return null;
  }
}

export function setLimit(state, minutes, date, isFirstPick = false) {
  if (isFirstPick) {
    return { ...state, limit: minutes, nextLimit: null };
  }
  if (minutes === state.limit) {
    return { ...state, nextLimit: null };
  }
  return { ...state, nextLimit: { minutes, from: tomorrowDate(date) } };
}

export function isLimitReached(state) {
  return state.day.seconds >= state.limit * 60;
}

export function getQuestionVideo(state, videos) {
  const byId = new Map(videos.study.map((v) => [v.id, v]));
  for (let i = state.round.watched.length - 1; i >= 0; i--) {
    const id = state.round.watched[i];
    if (!state.hidden.includes(id) && byId.has(id)) {
      return byId.get(id);
    }
  }
  return null;
}

export function recordTime(state, { id, kind, duration, accumulated, prevCt, currCt, realSeconds }, videos) {
  const rawDelta = currCt - prevCt;
  const maxStep = Math.max(0, realSeconds + 1);
  const added = rawDelta > 0 ? Math.min(rawDelta, maxStep) : 0;
  const newAccum = accumulated + added;
  const day = { ...state.day, seconds: state.day.seconds + added };
  let round = state.round;
  let countedNow = false;

  if (
    kind === 'study' &&
    duration > 0 &&
    !round.watched.includes(id) &&
    newAccum >= duration * 0.7
  ) {
    countedNow = true;
    const watched = [...round.watched, id];
    round = { ...round, watched };
    if (watched.length >= round.study && round.phase === 'study') {
      const nextState = { ...state, day, round };
      const qVideo = getQuestionVideo(nextState, videos);
      round = { ...round, phase: qVideo ? 'question' : 'fun' };
      if (!qVideo) round.funShown = 0;
    }
  }

  return {
    state: { ...state, day, round },
    added,
    accumulated: newAccum,
    countedNow,
  };
}

// `again`: another video took the place of one that failed, so it doesn't use up a second place in the round.
export function markShown(state, kind, id, funState, again = false) {
  if (kind === 'limit') {
    return { state: { ...state, day: { ...state.day, told: true } }, funState };
  }
  if (kind === 'study') {
    let round = state.round;
    if (round.phase === 'fun') {
      const study = round.skipped > round.watched.length ? round.study : Math.min(10, round.study + 1);
      const fun = study >= 8 ? 1 : 2;
      round = {
        number: round.number + 1,
        study,
        fun,
        watched: [],
        skipped: 0,
        funShown: 0,
        phase: 'study',
      };
    }
    const turn = state.turn + 1;
    const shown = { ...state.shown, [id]: turn };
    const queue = state.queue.filter((qid) => qid !== id);
    return { state: { ...state, round, shown, turn, queue }, funState };
  }
  if (kind === 'fun') {
    const round = { ...state.round, funShown: state.round.funShown + (again ? 0 : 1) };
    const nextFunTurn = funState.turn + 1;
    const nextFunState = {
      shown: { ...funState.shown, [id]: nextFunTurn },
      turn: nextFunTurn,
    };
    return { state: { ...state, round }, funState: nextFunState };
  }
  return { state, funState };
}

export function recordSkip(state) {
  return {
    ...state,
    round: { ...state.round, skipped: state.round.skipped + 1 },
  };
}

export function answerQuestion(state, video, choiceIndex, videos) {
  const correct = choiceIndex === video.question.answer;
  let queue = state.queue;
  if (!correct) {
    const others = videos.study.filter(
      (v) =>
        v.subject === state.subject &&
        v.point === video.point &&
        v.id !== video.id &&
        !state.hidden.includes(v.id)
    );
    others.sort((a, b) => (state.shown[a.id] || 0) - (state.shown[b.id] || 0));
    queue = others.map((v) => v.id);
  }
  const round = { ...state.round, phase: 'fun', funShown: 0 };
  return {
    state: { ...state, round, queue },
    correct,
  };
}

export function hideVideo(state, id, isCurrentQuestion = false) {
  const hidden = state.hidden.includes(id) ? state.hidden : [...state.hidden, id];
  const queue = state.queue.filter((qid) => qid !== id);
  let round = state.round;
  if (isCurrentQuestion) {
    round = { ...round, phase: 'fun', funShown: 0 };
  }
  return { ...state, hidden, queue, round };
}

function pickFromPool(pool, shownMap, excludeSet, queue = []) {
  const byId = new Map(pool.map((v) => [v.id, v]));
  for (const qid of queue) {
    if (!excludeSet.has(qid) && byId.has(qid)) return byId.get(qid);
  }
  const avail = pool.filter((v) => !excludeSet.has(v.id));
  if (!avail.length) return null;
  const never = avail.filter((v) => !shownMap[v.id]);
  if (never.length) return never[0];
  avail.sort((a, b) => shownMap[a.id] - shownMap[b.id]);
  return avail[0];
}

export function pickStudy(state, videos, excludeIds = []) {
  const exclude = new Set([...state.hidden, ...excludeIds]);
  const pool = videos.study.filter((v) => v.subject === state.subject);
  return pickFromPool(pool, state.shown, exclude, state.queue);
}

export function pickFun(videos, funState, hiddenIds, excludeIds = []) {
  const exclude = new Set([...hiddenIds, ...excludeIds]);
  return pickFromPool(videos.fun, funState.shown, exclude);
}

export function nextCard(state, videos, funState, currentId = null, extraExclude = []) {
  if (isLimitReached(state) && !state.day.told) {
    return { type: 'limit' };
  }
  if (state.round.phase === 'question') {
    const qVideo = getQuestionVideo(state, videos);
    if (qVideo) return { type: 'question', video: qVideo };
  }
  const exclude = currentId ? [currentId, ...extraExclude] : [...extraExclude];
  if (state.round.phase === 'fun' && state.round.funShown < state.round.fun && !isLimitReached(state)) {
    const fVideo = pickFun(videos, funState, state.hidden, exclude);
    if (fVideo) return { type: 'fun', video: fVideo };
  }
  const sVideo = pickStudy(state, videos, exclude);
  if (sVideo) return { type: 'study', video: sVideo };
  return { type: 'empty' };
}
