import {
  LIMITS,
  localDate,
  createState,
  createFunState,
  rollDay,
  parseState,
  setLimit,
  isLimitReached,
  recordTime,
  markShown,
  recordSkip,
  answerQuestion,
  hideVideo,
  pickStudy,
  pickFun,
  nextCard,
} from './loop.js';
import { createPlayer } from './player.js';

const STORAGE_KEY = 'study-feed-state';

const CHECK_SVG = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8.5L6.5 12L13 4.5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SWIPE_SVG = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5 12.5L10 7.5L15 12.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CLOSE_SVG = `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

const ERROR_HTML = `
  <div class="limit-reached-screen">
    <div class="limit-inner">
      <p class="headline-md">The videos aren't loading. Check your connection and try again.</p>
      <div class="error-actions">
        <button type="button" class="cta-primary retry-btn">Try again</button>
      </div>
    </div>
  </div>
`;

const startScreen = document.getElementById('start-screen');
const feedScreen = document.getElementById('feed-screen');
const feedEl = document.getElementById('feed');
const barStatus = document.getElementById('bar-status');
const reportBtn = document.getElementById('report-btn');
const settingsBtn = document.getElementById('settings-btn');
const settingsDialog = document.getElementById('settings-dialog');
const settingsBody = document.getElementById('settings-body');

let videos = null;
let state = null;
let funState = createFunState();
let cards = [];
let cur = -1;
let running = false;
let moving = false;
let target = null; // the card the page itself is scrolling to
let mouseMode = false;
let quietTimer = null;
let statusTimer = null;
let pendingNextRefresh = false;
let deleteArmed = false;

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const scrollBehavior = () => (reduceMotion() ? 'auto' : 'smooth');

function save() {
  if (!state) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage full or unavailable; keep running in memory.
  }
}

function showStatus(text) {
  clearTimeout(statusTimer);
  barStatus.textContent = text;
  if (text) {
    statusTimer = setTimeout(() => {
      barStatus.textContent = '';
    }, 2000);
  }
}

function syncDay() {
  if (!state) return;
  const updated = rollDay(state, localDate());
  if (updated !== state) {
    state = updated;
    save();
  }
}

function renderStart(returning) {
  let chosenSubject = videos.subjects.find((s) => s.ready)?.id || 'english';
  let chosenLimit = 20;

  feedScreen.hidden = true;
  startScreen.hidden = false;

  const heading = returning ? 'Welcome back.' : 'What do you want to learn?';
  const pickers = returning
    ? ''
    : `
      <p class="lead-copy">Four study videos first, then a quick question, then two fun ones. A video counts when you watch most of it.</p>
      <div class="choice-stack" role="group" aria-label="Subject">
        ${videos.subjects
          .map((s) => {
            const sel = s.ready && s.id === chosenSubject;
            return `<button type="button" class="choice-btn${sel ? ' selected' : ''}" data-subject="${escapeAttr(s.id)}" ${s.ready ? `aria-pressed="${sel}"` : 'disabled'}>
              <span>${escapeHtml(s.name)}</span>
              ${s.ready ? `<span class="check-dot" aria-hidden="true">${sel ? CHECK_SVG : ''}</span>` : `<span class="choice-sub">Coming later</span>`}
            </button>`;
          })
          .join('')}
      </div>
      <div class="limit-group">
        <div class="section-label">Daily limit</div>
        <div class="limit-row" role="group" aria-label="Daily limit">
          ${LIMITS.map((m) => `<button type="button" class="limit-pill${m === chosenLimit ? ' chosen' : ''}" data-limit="${m}" aria-pressed="${m === chosenLimit}">${m === 60 ? '60 min' : m}</button>`).join('')}
        </div>
      </div>
    `;

  const btnText = returning ? 'Start' : "I'm 13 or older. Start";
  startScreen.innerHTML = `
    <h1 class="headline">${heading}</h1>
    ${pickers}
    <p class="disclosure">Your study activity stays on this device. No name, and no record of your fun videos. Videos play in TikTok's own player, so TikTok can see which ones play. This app is not made by TikTok.</p>
    <button type="button" id="start-cta" class="cta-primary">${btnText}</button>
  `;

  if (!returning) {
    startScreen.querySelectorAll('[data-limit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        chosenLimit = Number(btn.dataset.limit);
        startScreen.querySelectorAll('[data-limit]').forEach((b) => {
          const active = Number(b.dataset.limit) === chosenLimit;
          b.classList.toggle('chosen', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });
  }

  document.getElementById('start-cta').addEventListener('click', () => {
    if (!returning) {
      state = createState(chosenSubject, chosenLimit, localDate());
      save();
    } else {
      syncDay();
    }
    startFeed();
  });
}

function buildCardElement(card) {
  const el = document.createElement('section');
  el.className = 'card';
  card.el = el;
  renderCardContent(card);
  return el;
}

function renderCardContent(card) {
  const el = card.el;
  el.dataset.type = card.type;

  if (card.type === 'study' || card.type === 'fun') {
    if (card.error) {
      el.innerHTML = ERROR_HTML;
      el.querySelector('.retry-btn').addEventListener('click', () => retryCard(card));
      return;
    }
    el.innerHTML = `<div class="video-slot"><div class="player-frame"></div></div>`;
    return;
  }

  if (card.type === 'question') {
    const v = card.video;
    el.innerHTML = `
      <div class="question-screen">
        <div class="question-inner">
          ${videos.test ? `<div class="test-badge">Test question</div>` : ''}
          <div lang="${escapeAttr(v.lang)}">
            <h2 class="headline-md">${escapeHtml(v.question.text)}</h2>
            <div class="choice-stack" style="margin-top: 26px;">
              ${v.question.choices
                .map((c, i) => `<button type="button" class="answer-row" data-choice="${i}"><span>${escapeHtml(c)}</span></button>`)
                .join('')}
            </div>
          </div>
          <div class="right-status" aria-live="polite"></div>
        </div>
        <div class="swipe-cue hidden">
          ${SWIPE_SVG}
          <span>Swipe up</span>
        </div>
      </div>
    `;
    el.querySelectorAll('[data-choice]').forEach((btn) => {
      btn.addEventListener('click', () => answerCard(card, Number(btn.dataset.choice)));
    });
    return;
  }

  if (card.type === 'limit') {
    el.innerHTML = `
      <div class="limit-reached-screen">
        <div class="limit-inner">
          <div class="quiet-rule" aria-hidden="true"></div>
          <h2 class="headline">That's your ${state.limit} minutes for today.</h2>
          <p class="limit-reached-body">Study videos keep going. Fun videos are back tomorrow.</p>
        </div>
        <div class="swipe-cue">
          ${SWIPE_SVG}
          <span>Swipe up</span>
        </div>
      </div>
    `;
    return;
  }

  el.innerHTML = `
    <div class="limit-reached-screen">
      <div class="limit-inner">
        <p class="headline-md">${card.type === 'hidden' ? 'Hidden on this device.' : "That's every study video for now."}</p>
      </div>
    </div>
  `;
}

function answerCard(card, choice) {
  syncDay();
  const res = answerQuestion(state, card.video, choice, videos);
  state = res.state;
  save();
  card.answered = true;
  card.el.querySelectorAll('[data-choice]').forEach((btn, i) => {
    btn.disabled = true;
    if (i === card.video.question.answer) {
      btn.classList.add('right');
      btn.insertAdjacentHTML('beforeend', `<span class="right-check" aria-hidden="true">${CHECK_SVG}</span>`);
    } else if (i === choice) {
      btn.classList.add('wrong');
    }
  });
  const funNext = nextCard(state, videos, funState, card.video.id).type === 'fun';
  card.el.querySelector('.right-status').textContent =
    `${res.correct ? 'Right.' : 'Not quite. The right answer is marked.'} ${funNext ? 'A fun one is next.' : 'More study videos are next.'}`;
  card.el.querySelector('.swipe-cue').classList.remove('hidden');
  refreshNextCard();
}

function makeCardData(spec) {
  return {
    type: spec.type,
    video: spec.video || null,
    player: null,
    el: null,
    entered: false,
    ready: false,
    playing: false,
    counted: false,
    skipped: false,
    answered: false,
    accum: 0,
    prevCt: null,
    lastWall: null,
    failedIds: [],
    error: false,
  };
}

function unmountCardPlayer(card) {
  card.player?.destroy();
  card.player = null;
  card.ready = false;
  card.playing = false;
  card.accum = 0;
  card.prevCt = null;
  card.lastWall = null;
}

function mountCardPlayer(card, isActive) {
  if ((card.type !== 'study' && card.type !== 'fun') || card.error || card.player) return;

  card.player = createPlayer(card.el.querySelector('.player-frame'), card.video.id, {
    title: card.type === 'study' ? 'Study video' : 'Fun video',
    active: isActive,
    onReady() {
      card.ready = true;
    },
    onStateChange(value) {
      card.playing = value === 1;
      if (!card.playing) {
        card.prevCt = null;
        card.lastWall = null;
      } else if (settingsDialog.open) {
        card.player.pause();
      }
    },
    onTime(ct, dur) {
      if (cards[cur] !== card || !card.playing || document.hidden || settingsDialog.open) {
        card.prevCt = ct;
        card.lastWall = performance.now();
        return;
      }
      syncDay();
      const now = performance.now();
      if (card.prevCt === null || card.lastWall === null) {
        card.prevCt = ct;
        card.lastWall = now;
        return;
      }
      const realSeconds = (now - card.lastWall) / 1000;
      const length = dur > 0 ? dur : card.video.seconds || 0;
      const wasLimit = isLimitReached(state);
      const res = recordTime(
        state,
        {
          id: card.video.id,
          kind: card.type,
          duration: length,
          accumulated: card.accum,
          prevCt: card.prevCt,
          currCt: ct,
          realSeconds,
        },
        videos
      );
      card.prevCt = ct;
      card.lastWall = now;
      card.accum = res.accumulated;
      state = res.state;
      if (res.countedNow || (!wasLimit && isLimitReached(state))) {
        if (res.countedNow) card.counted = true;
        save();
        refreshNextCard();
      } else if (res.added > 0) {
        save();
      }
    },
    onFail() {
      handleVideoFailure(card);
    },
  });
}

function handleVideoFailure(card) {
  card.failedIds.push(card.video.id);
  if (card.failedIds.length < 3) {
    replaceCardVideo(card);
    return;
  }
  unmountCardPlayer(card);
  card.error = true;
  renderCardContent(card);
}

function retryCard(card) {
  card.failedIds = [];
  replaceCardVideo(card);
}

function replaceCardVideo(card) {
  const isCurrent = cards[cur] === card;
  unmountCardPlayer(card);
  const neighbour = cards[isCurrent ? cur + 1 : cur];
  const exclude = [...card.failedIds, neighbour?.video?.id];
  const video =
    card.type === 'study' ? pickStudy(state, videos, exclude) : pickFun(videos, funState, state.hidden, exclude);
  card.error = !video;
  if (video) {
    card.video = video;
    card.counted = false;
  }
  renderCardContent(card);
  if (video && isCurrent) noteShown(card);
  mountCardPlayer(card, isCurrent);
}

function noteShown(card) {
  const updated = markShown(state, card.type, card.video?.id, funState, card.entered);
  state = updated.state;
  funState = updated.funState;
  card.entered = true;
  save();
}

function refreshNextCard() {
  const current = cards[cur];
  if (!current) return;
  if (moving) {
    pendingNextRefresh = true;
    return;
  }
  pendingNextRefresh = false;

  // Nothing exists below an unanswered question.
  if (current.type === 'question' && !current.answered) return;

  const below = cards[cur + 1];
  const spec = nextCard(state, videos, funState, current.video?.id, below?.failedIds);
  // A card the user has already seen stays, so going up and down again shows the same videos.
  if (below && (below.entered || (below.type === spec.type && below.video?.id === spec.video?.id))) {
    mountCardPlayer(below, false);
    return;
  }

  removeCardsAfter(cur);
  const next = makeCardData(spec);
  cards.push(next);
  feedEl.append(buildCardElement(next));
  mountCardPlayer(next, false);
}

function removeCardsAfter(index) {
  while (cards.length > index + 1) {
    const removed = cards.pop();
    unmountCardPlayer(removed);
    removed.el?.remove();
  }
}

function enterCard(index) {
  const prev = cards[cur];
  if (index > cur && prev?.type === 'study' && prev.ready && !prev.counted && !prev.skipped) {
    prev.skipped = true;
    state = recordSkip(state);
    save();
  }

  cur = index;
  const current = cards[cur];

  // The card just left keeps its player, so it stays visible while it slides away and going back needs no new load.
  cards.forEach((c, i) => {
    if (Math.abs(i - cur) > 1 || (i < cur && !c.ready)) {
      unmountCardPlayer(c);
    } else if (i !== cur) {
      c.player?.deactivate();
    }
  });

  if (current.error) {
    retryCard(current);
  } else if (!current.entered) {
    noteShown(current);
  }
  mountCardPlayer(current, true);
  if (!document.hidden && !settingsDialog.open) current.player?.activate();

  reportBtn.hidden = !['study', 'question', 'fun'].includes(current.type);
  refreshNextCard();
}

function startFeed() {
  startScreen.hidden = true;
  feedScreen.hidden = false;
  running = true;
  cards = [];
  cur = -1;
  feedEl.innerHTML = '';
  barStatus.textContent = '';

  const firstSpec = nextCard(state, videos, funState, null);
  const first = makeCardData(firstSpec);
  cards.push(first);
  feedEl.append(buildCardElement(first));
  feedEl.scrollTop = 0;

  setupInputHandling();
  enterCard(0);
  feedEl.focus({ preventScroll: true });
}

const topOf = (index) => cards[index].el.offsetTop;

function goTo(index) {
  if (!cards[index]) return;
  target = index;
  moving = true;
  feedEl.scrollTo({ top: topOf(index), behavior: scrollBehavior() });
}

function settle() {
  const goal = target ?? cur;
  if (Math.abs(feedEl.scrollTop - topOf(goal)) > 2) {
    // Without a target on a touch screen, a finger is holding the feed between two cards. The browser snaps when it lets go.
    if (target !== null || mouseMode) goTo(goal);
    return;
  }
  target = null;
  moving = false;
  if (pendingNextRefresh) refreshNextCard();
}

function handleScroll() {
  if (!running || !feedEl.clientHeight) return;
  clearTimeout(quietTimer);
  moving = true;
  const push = feedEl.scrollTop - topOf(cur);
  if (mouseMode && target === null && Math.abs(push) > 8) {
    const next = cur + Math.sign(push);
    goTo(cards[next] ? next : cur);
  }
  const nearest = Math.round(feedEl.scrollTop / feedEl.clientHeight);
  if (nearest !== cur && cards[nearest] && (target === null || nearest === target)) enterCard(nearest);
  quietTimer = setTimeout(settle, 120);
}

let inputBound = false;
function setupInputHandling() {
  if (inputBound) return;
  inputBound = true;

  feedEl.addEventListener('scroll', handleScroll);
  addEventListener('resize', () => {
    if (running) feedEl.scrollTo({ top: topOf(target ?? cur) });
  });

  mouseMode = matchMedia('(hover: hover) and (pointer: fine)').matches;
  if (!mouseMode) return;

  // One wheel step scrolls 100 px and the browser would snap back, so with a mouse the page snaps itself, one card per push.
  feedEl.style.scrollSnapType = 'none';

  addEventListener('blur', () => {
    setTimeout(() => {
      if (running && !settingsDialog.open && document.activeElement?.tagName === 'IFRAME') {
        feedEl.focus({ preventScroll: true });
      }
    });
  });

  addEventListener('keydown', (e) => {
    if (!running || settingsDialog.open) return;
    const step = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    if (!moving) goTo(cur + step);
  });
}

reportBtn.addEventListener('click', () => {
  const current = cards[cur];
  state = hideVideo(state, current.video.id, current.type === 'question');
  save();
  unmountCardPlayer(current);
  current.type = 'hidden';
  renderCardContent(current);
  showStatus('Hidden on this device.');
  refreshNextCard();
  goTo(cur + 1);
  feedEl.focus({ preventScroll: true });
});

function renderSettings() {
  syncDay();
  const r = state.round;
  const funWord = r.fun === 1 ? '1 fun one' : `${r.fun} fun ones`;
  const activeLimit = state.nextLimit ? state.nextLimit.minutes : state.limit;
  const limitNote = state.nextLimit
    ? `<div class="limit-note">${state.nextLimit.minutes} min, starts tomorrow</div>`
    : '';

  settingsBody.innerHTML = `
    <div class="settings-top">
      <h2 id="settings-heading" class="settings-title">Settings</h2>
      <button type="button" id="close-settings-btn" class="quiet-icon-btn" aria-label="Close" title="Close">${CLOSE_SVG}</button>
    </div>

    <div class="settings-section">
      <div class="section-label">Learning</div>
      <div class="choice-stack" style="margin-top: 0;">
        ${videos.subjects
          .map((s) => {
            const sel = s.ready && s.id === state.subject;
            return `<button type="button" class="choice-btn choice-compact${sel ? ' selected' : ''}" ${s.ready ? '' : 'disabled'}>
              <span>${escapeHtml(s.name)}</span>
              ${s.ready ? `<span class="check-dot" aria-hidden="true">${sel ? CHECK_SVG : ''}</span>` : `<span class="choice-sub">Coming later</span>`}
            </button>`;
          })
          .join('')}
      </div>
    </div>

    <div class="settings-section">
      <div class="section-label">Daily limit</div>
      <div class="limit-row" role="group" aria-label="Daily limit">
        ${LIMITS.map((m) => {
          const isToday = m === state.limit && Boolean(state.nextLimit);
          const isChosen = m === activeLimit;
          return `<button type="button" class="limit-pill${isChosen ? ' chosen' : ''}${isToday ? ' today-mark' : ''}" data-setting-limit="${m}" aria-pressed="${isChosen}">${m === 60 ? '60 min' : m}</button>`;
        }).join('')}
      </div>
      ${limitNote}
    </div>

    <div class="settings-section">
      <div class="section-label">How it works</div>
      <div class="how-box">This round: ${r.study} study videos, one quick question, then ${funWord}. Each round adds one study video, up to 10.</div>
    </div>

    <button type="button" id="delete-data-btn" class="delete-btn">${deleteArmed ? 'Tap again to delete everything' : 'Delete my data'}</button>
  `;

  document.getElementById('close-settings-btn').addEventListener('click', () => {
    settingsDialog.close();
  });

  settingsBody.querySelectorAll('[data-setting-limit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const minutes = Number(btn.dataset.settingLimit);
      state = setLimit(state, minutes, localDate(), false);
      save();
      renderSettings();
    });
  });

  document.getElementById('delete-data-btn').addEventListener('click', () => {
    if (!deleteArmed) {
      deleteArmed = true;
      renderSettings();
      return;
    }
    deleteArmed = false;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors on delete.
    }
    cards.forEach(unmountCardPlayer);
    cards = [];
    cur = -1;
    running = false;
    state = null;
    funState = createFunState();
    settingsDialog.close();
    renderStart(false);
  });
}

settingsBtn.addEventListener('click', () => {
  deleteArmed = false;
  cards[cur]?.player?.pause();
  renderSettings();
  settingsDialog.showModal();
});

settingsDialog.addEventListener('close', () => {
  if (running && !document.hidden) {
    cards[cur]?.player?.play();
    feedEl.focus({ preventScroll: true });
  }
});

document.addEventListener('visibilitychange', () => {
  if (!running) return;
  const current = cards[cur];
  if (!current?.player) return;
  if (document.hidden) {
    current.player.pause();
    current.prevCt = null;
    current.lastWall = null;
  } else if (!settingsDialog.open) {
    current.player.play();
  }
});

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function escapeAttr(str) {
  return escapeHtml(str);
}

async function init() {
  try {
    const res = await fetch('videos.json');
    if (!res.ok) throw new Error(res.status);
    videos = await res.json();
  } catch {
    startScreen.hidden = false;
    startScreen.innerHTML = ERROR_HTML;
    startScreen.querySelector('.retry-btn').addEventListener('click', init);
    return;
  }
  const saved = parseState(localStorage.getItem(STORAGE_KEY), localDate());
  if (saved) {
    state = saved;
    save();
    renderStart(true);
  } else {
    renderStart(false);
  }
}

init();
