(function () {
  'use strict';

  /* ---------- Налаштування ---------- */
  const LETTERS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Є', 'Ж'];
  const STORE_KEY = 'nmt-progress-v1';
  const SEC_PER_QUESTION = 120;        // запасний варіант, якщо предмет без структури НМТ
  const EXAM_MINUTES = 60;             // на НМТ на кожен предмет — 60 хвилин
  function examSeconds(subjectId, count) {
    const full = EXAM_TOTAL[subjectId];
    return full ? Math.round(EXAM_MINUTES * 60 * Math.min(1, count / full)) : count * SEC_PER_QUESTION;
  }
  const SUBJECT_ORDER = ['ukr', 'math', 'history', 'biology'];
  const MODE_NAMES = { train: 'Тренування', exam: 'Іспит', review: 'Робота над помилками' };
  const TRAIN_SIZE = 20;               // завдань в одному тренуванні
  // Структура іспиту, наближена до НМТ: скільки завдань кожного типу брати з банку
  const EXAM_PLAN = {
    ukr: { single: 25, match: 5 },
    math: { single: 15, match: 3, open: 4 },
    history: { single: 20, match: 4, order: 3, multi: 3 },
    biology: { single: 24, match: 4, groups: 2 }
  };
  const EXAM_TOTAL = { ukr: 30, math: 22, history: 30, biology: 30 };
  const TYPE_ORDER = ['single', 'match', 'order', 'multi', 'groups', 'open'];

  const SUBJECTS = {};
  SUBJECT_ORDER.forEach(id => { if (window.NMT && NMT.subjects[id]) SUBJECTS[id] = NMT.subjects[id]; });

  const app = document.getElementById('app');
  let session = null;
  let timerId = null;

  /* ---------- Збереження прогресу ---------- */
  function emptyProgress() { return { attempts: [], topics: {}, review: {}, seen: {} }; }
  function loadProgress() {
    try {
      const p = JSON.parse(localStorage.getItem(STORE_KEY));
      if (p && Array.isArray(p.attempts)) return Object.assign(emptyProgress(), p);
    } catch (e) { /* немає або пошкоджено */ }
    return emptyProgress();
  }
  function saveProgress() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(progress)); } catch (e) { /* браузер заборонив */ }
  }
  let progress = loadProgress();

  /* ---------- Допоміжні ---------- */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : String(c));
    }
    return el;
  }
  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }
  function fmtDate(ts) {
    const d = new Date(ts);
    return d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' }) + ' ' +
      d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  }
  function fmtNum(n) { return String(n).replace('.', ','); }
  function pointsWord(n) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return 'балів';
    if (b === 1) return 'бал';
    if (b >= 2 && b <= 4) return 'бали';
    return 'балів';
  }

  /* ---------- Оцінювання ---------- */
  function maxPoints(q) {
    switch (q.type) {
      case 'match': return q.left.length;
      case 'order': return 3;
      case 'multi': return q.answer.length;
      case 'groups': return q.groups.length;
      case 'open': return 2;
      default: return 1;
    }
  }
  function parseNum(s) {
    if (typeof s !== 'string') return null;
    s = s.trim().replace(/\s/g, '').replace(',', '.').replace(/[−–—]/, '-');
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    return parseFloat(s);
  }
  function scoreQuestion(q, a) {
    if (a == null) return 0;
    switch (q.type) {
      case 'single': return a === q.answer ? 1 : 0;
      case 'match': return q.answer.reduce((s, v, i) => s + (a[i] === v ? 1 : 0), 0);
      case 'order': {
        // спрощено: уся послідовність — 3 бали, дві події на своїх місцях — 1 бал
        const c = q.answer.reduce((s, v, i) => s + (a[i] === v ? 1 : 0), 0);
        return c === q.answer.length ? 3 : (c >= 2 ? 1 : 0);
      }
      case 'multi': return a.filter(x => q.answer.includes(x)).length;
      case 'groups': return q.answer.reduce((s, v, i) => s + (a[i] === v ? 1 : 0), 0);
      case 'open': {
        const n = parseNum(a);
        return n !== null && Math.abs(n - q.answer) < 1e-9 ? 2 : 0;
      }
    }
    return 0;
  }
  function isComplete(q, a) {
    if (a == null) return false;
    if (q.type === 'match' || q.type === 'order') return a.every(x => x != null);
    if (q.type === 'multi') return a.length === q.answer.length;
    if (q.type === 'groups') return a.every(x => x != null);
    if (q.type === 'open') return parseNum(a) !== null;
    return true;
  }
  function isTouched(q, a) {
    if (a == null) return false;
    if (q.type === 'match' || q.type === 'order') return a.some(x => x != null);
    if (q.type === 'multi') return a.length > 0;
    if (q.type === 'groups') return a.some(x => x != null);
    if (q.type === 'open') return a.trim() !== '';
    return true;
  }
  function scaled(earned, max) { return max ? 100 + Math.round(100 * earned / max) : 100; }
  function correctAnswerText(q) {
    switch (q.type) {
      case 'single': return q.compact ? LETTERS[q.answer] : LETTERS[q.answer] + ' — ' + plain(q.options[q.answer]);
      case 'match': return q.answer.map((v, i) => (i + 1) + '–' + LETTERS[v]).join(', ');
      case 'order': return q.answer.map(i => LETTERS[i]).join(' → ');
      case 'multi': return q.answer.map(i => i + 1).join(', ');
      case 'groups': return q.answer.map((v, g) => (g + 1) + ') ' + q.groups[g].options[v]).join('; ');
      case 'open': return fmtNum(q.answer);
    }
    return '';
  }
  function emptyAnswer(q) {
    if (q.type === 'match') return q.left.map(() => null);
    if (q.type === 'order') return q.items.map(() => null);
    if (q.type === 'multi') return [];
    if (q.type === 'groups') return q.groups.map(() => null);
    if (q.type === 'open') return '';
    return null;
  }

  /* ---------- Відображення завдання ---------- */
  // opts: { locked, reveal, onChange(answer, rerender) }
  function renderQuestionBody(q, a, opts) {
    const wrap = h('div', { class: 'q-body' });
    const locked = !!opts.locked, reveal = !!opts.reveal;

    if (q.type === 'single' || q.type === 'multi') {
      if (q.type === 'multi') wrap.append(h('p', { class: 'hint' }, 'Оберіть ' + q.answer.length + ' правильні відповіді.'));
      const list = h('div', { class: 'options' + (q.compact ? ' compact' : '') });
      q.options.forEach((opt, i) => {
        const selected = q.type === 'single' ? a === i : (a || []).includes(i);
        const isRight = q.type === 'single' ? q.answer === i : q.answer.includes(i);
        let cls = 'option';
        if (selected) cls += ' selected';
        if (reveal && isRight) cls += ' correct';
        if (reveal && selected && !isRight) cls += ' wrong';
        const label = q.type === 'single' ? LETTERS[i] : String(i + 1);
        list.append(h('button', {
          class: cls, type: 'button', disabled: locked,
          onclick: () => {
            if (q.type === 'single') opts.onChange(i, true);
            else {
              let next = (a || []).slice();
              if (next.includes(i)) next = next.filter(x => x !== i);
              else if (next.length < q.answer.length) next.push(i);
              opts.onChange(next, true);
            }
          }
        }, h('span', { class: 'letter' }, label), q.compact ? null : h('span', { class: 'opt-text' }, rich(opt))));
      });
      wrap.append(list);
    }

    if (q.type === 'match' || q.type === 'order') {
      const isMatch = q.type === 'match';
      const rows = isMatch ? q.left : q.items.map((_, i) => (i + 1) + '-ша');
      const cols = isMatch ? q.options : q.items;

      if (isMatch && q.compact) {
        wrap.append(h('p', { class: 'hint' }, 'Позначте відповідність у таблиці: рядки — цифри, стовпці — букви з рисунка.'));
      } else if (isMatch) {
        wrap.append(h('div', { class: 'match-lists' },
          h('ol', { class: 'left-list' }, q.left.map(t => h('li', null, rich(t)))),
          h('ul', { class: 'right-list' }, q.options.map((t, i) => h('li', null, h('b', null, LETTERS[i] + ' '), rich(t))))
        ));
      } else {
        wrap.append(h('p', { class: 'hint' }, 'Позначте, яка подія перша, друга, третя й четверта.'));
        wrap.append(h('ul', { class: 'right-list' }, q.items.map((t, i) => h('li', null, h('b', null, LETTERS[i] + ' '), rich(t)))));
      }

      const table = h('table', { class: 'grid' });
      table.append(h('tr', null, h('th', null, ''), cols.map((_, j) => h('th', null, LETTERS[j]))));
      rows.forEach((_, i) => {
        const tr = h('tr', null, h('th', null, isMatch ? String(i + 1) : (i + 1) + '-ша'));
        cols.forEach((__, j) => {
          const selected = a && a[i] === j;
          const isRight = q.answer[i] === j;
          let cls = 'cell';
          if (selected) cls += ' selected';
          if (reveal && isRight) cls += ' correct';
          if (reveal && selected && !isRight) cls += ' wrong';
          tr.append(h('td', null, h('button', {
            class: cls, type: 'button', disabled: locked,
            'aria-label': (i + 1) + ' — ' + LETTERS[j],
            onclick: () => {
              const next = (a || emptyAnswer(q)).slice();
              next[i] = next[i] === j ? null : j;
              opts.onChange(next, true);
            }
          })));
        });
        table.append(tr);
      });
      wrap.append(table);
    }

    if (q.type === 'groups') {
      wrap.append(h('p', { class: 'hint' }, 'У кожній групі оберіть одну відповідь.'));
      const cols = h('div', { class: 'groups' });
      q.groups.forEach((g, gi) => {
        const col = h('div', { class: 'group' }, h('div', { class: 'group-title' }, (gi + 1) + '. ' + g.title));
        g.options.forEach((opt, i) => {
          const selected = a && a[gi] === i;
          const isRight = q.answer[gi] === i;
          let cls = 'option';
          if (selected) cls += ' selected';
          if (reveal && isRight) cls += ' correct';
          if (reveal && selected && !isRight) cls += ' wrong';
          col.append(h('button', {
            class: cls, type: 'button', disabled: locked,
            onclick: () => {
              const next = (a || emptyAnswer(q)).slice();
              next[gi] = next[gi] === i ? null : i;
              opts.onChange(next, true);
            }
          }, h('span', { class: 'letter' }, String(i + 1)), h('span', { class: 'opt-text' }, rich(opt))));
        });
        cols.append(col);
      });
      wrap.append(cols);
    }

    if (q.type === 'open') {
      const input = h('input', {
        class: 'open-input', type: 'text', inputmode: 'decimal', autocomplete: 'off',
        placeholder: 'Ваша відповідь', disabled: locked, value: a || ''
      });
      input.addEventListener('input', () => opts.onChange(input.value, false));
      wrap.append(
        h('p', { class: 'hint' }, 'Запишіть відповідь числом. Десятковий дріб — через кому.'),
        input
      );
      if (reveal) {
        const ok = scoreQuestion(q, a) === maxPoints(q);
        input.classList.add(ok ? 'correct' : 'wrong');
      }
      if (!locked) setTimeout(() => input.focus(), 0);
    }
    return wrap;
  }

  function renderContext(q) {
    if (!q.context) return null;
    return h('blockquote', { class: 'q-context' }, rich(q.context));
  }
  // Розмітка в текстах завдань: __підкреслено__, **жирним**, //курсивом//, \n — новий рядок
  const MARK_RE = /((?<!_)__[^_\s](?:[^_]*?[^_\s])?__(?!_)|\*\*[^*]+?\*\*|\/\/[^\/]+?\/\/)/;
  function rich(str) {
    const frag = document.createDocumentFragment();
    String(str).split('\n').forEach((line, li) => {
      if (li) frag.append(h('br'));
      line.split(MARK_RE).forEach((part, k) => {
        if (!part) return;
        if (k % 2 === 1) {
          const inner = part.slice(2, -2);
          const tag = part.startsWith('__') ? 'u' : part.startsWith('**') ? 'b' : 'i';
          frag.append(h(tag, null, inner));
        } else frag.append(part);
      });
    });
    return frag;
  }
  function plain(str) {
    return String(str).split('\n').join(' ').split(MARK_RE).map((part, k) => k % 2 === 1 ? part.slice(2, -2) : part).join('');
  }

  // Тексти для читання (кілька зображень сторінок)
  function renderReading(q) {
    if (!q.images || !q.images.length) return null;
    return h('details', { class: 'reading', open: true },
      h('summary', null, 'Тексти для читання'),
      q.images.map(src => h('img', { src, alt: 'Текст для читання', loading: 'lazy', onclick: () => openLightbox(src) }))
    );
  }

  function renderImage(q) {
    if (!q.image) return null;
    return h('figure', { class: 'q-figure' + (q.compact ? ' full' : '') },
      h('img', { src: q.image, alt: 'Ілюстрація до завдання', loading: 'lazy', onclick: () => openLightbox(q.image) }),
      h('figcaption', null, q.caption ? rich(q.caption) : null, h('span', { class: 'zoom-hint' }, q.caption ? ' · ' : '', 'натисніть, щоб збільшити'))
    );
  }
  function openLightbox(src) {
    const box = h('div', { class: 'lightbox', onclick: () => box.remove() }, h('img', { src }));
    document.body.append(box);
  }

  function renderFeedback(q, a) {
    const got = scoreQuestion(q, a), max = maxPoints(q);
    const status = got === max ? 'ok' : (got > 0 ? 'partial' : 'bad');
    const title = got === max ? 'Правильно!' : (got > 0 ? 'Частково правильно' : 'Неправильно');
    return h('div', { class: 'feedback ' + status },
      h('div', { class: 'fb-title' }, title, h('span', { class: 'fb-points' }, got + ' з ' + max + ' ' + pointsWord(max))),
      got < max ? h('div', { class: 'fb-answer' }, 'Правильна відповідь: ', h('b', null, correctAnswerText(q))) : null,
      q.explanation ? h('div', { class: 'fb-expl' }, q.explanation) : null
    );
  }

  /* ---------- Сесія ---------- */
  function startSession(subjectId, mode) {
    const subj = SUBJECTS[subjectId];
    let questions;
    if (mode === 'exam') {
      questions = pickExam(subjectId);
    } else if (mode === 'review') {
      const ids = progress.review[subjectId] || [];
      questions = shuffle(subj.questions.filter(q => ids.includes(q.id))).slice(0, TRAIN_SIZE);
    } else {
      questions = pickTraining(subjectId);
    }
    if (!questions.length) return renderHome();

    session = {
      subjectId, mode, questions,
      answers: questions.map(emptyAnswer),
      checked: questions.map(() => false),
      idx: 0,
      startedAt: Date.now(),
      deadline: mode === 'exam' ? Date.now() + examSeconds(subjectId, questions.length) * 1000 : null
    };
    if (mode === 'exam') startTimer();
    renderQuiz();
  }

  // Тренування: спершу завдання, яких дитина ще не бачила
  function pickTraining(subjectId) {
    const all = SUBJECTS[subjectId].questions;
    const seen = new Set(progress.seen[subjectId] || []);
    const fresh = shuffle(all.filter(q => !seen.has(q.id)));
    const old = shuffle(all.filter(q => seen.has(q.id)));
    return fresh.concat(old).slice(0, TRAIN_SIZE);
  }
  // Іспит: випадкові завдання в пропорціях НМТ, упорядковані за типами
  function pickExam(subjectId) {
    const all = SUBJECTS[subjectId].questions;
    const plan = EXAM_PLAN[subjectId] || {};
    const total = Math.min(EXAM_TOTAL[subjectId] || all.length, all.length);
    const picked = [];
    TYPE_ORDER.forEach(t => {
      shuffle(all.filter(q => q.type === t)).slice(0, plan[t] || 0).forEach(q => picked.push(q));
    });
    if (picked.length < total) {
      const ids = new Set(picked.map(q => q.id));
      shuffle(all.filter(q => !ids.has(q.id))).slice(0, total - picked.length).forEach(q => picked.push(q));
    }
    return picked.sort((x, y) => TYPE_ORDER.indexOf(x.type) - TYPE_ORDER.indexOf(y.type));
  }

  function startTimer() {
    stopTimer();
    timerId = setInterval(() => {
      if (!session || !session.deadline) return stopTimer();
      const left = (session.deadline - Date.now()) / 1000;
      const el = document.getElementById('timer');
      if (el) {
        el.textContent = fmtTime(left);
        el.classList.toggle('low', left < 300);
      }
      if (left <= 0) finishSession(true);
    }, 500);
  }
  function stopTimer() { if (timerId) clearInterval(timerId); timerId = null; }

  function leaveSession() {
    if (session && session.answers.some((a, i) => isTouched(session.questions[i], a))) {
      if (!confirm('Вийти з тесту? Відповіді цієї спроби не збережуться.')) return false;
    }
    stopTimer();
    session = null;
    return true;
  }

  function finishSession(timeUp) {
    stopTimer();
    const s = session;
    const subjId = s.subjectId;
    let earned = 0, max = 0;
    const results = s.questions.map((q, i) => {
      const got = scoreQuestion(q, s.answers[i]);
      const m = maxPoints(q);
      earned += got; max += m;
      return { q, a: s.answers[i], got, max: m };
    });

    // статистика по темах
    progress.topics[subjId] = progress.topics[subjId] || {};
    results.forEach(r => {
      const t = progress.topics[subjId][r.q.topic] || { earned: 0, max: 0 };
      t.earned += r.got; t.max += r.max;
      progress.topics[subjId][r.q.topic] = t;
    });
    // список «на повторення»
    const review = new Set(progress.review[subjId] || []);
    results.forEach(r => { if (r.got < r.max) review.add(r.q.id); else review.delete(r.q.id); });
    progress.review[subjId] = Array.from(review);
    // які завдання вже траплялися
    const seen = new Set(progress.seen[subjId] || []);
    results.forEach(r => seen.add(r.q.id));
    progress.seen[subjId] = Array.from(seen);
    // історія спроб
    progress.attempts.push({
      date: Date.now(), subject: subjId, mode: s.mode,
      earned, max, scaled: scaled(earned, max),
      seconds: Math.round((Date.now() - s.startedAt) / 1000)
    });
    if (progress.attempts.length > 300) progress.attempts = progress.attempts.slice(-300);
    saveProgress();

    session = null;
    renderResult({ subjId, mode: s.mode, results, earned, max, timeUp, seconds: Math.round((Date.now() - s.startedAt) / 1000) });
  }

  /* ---------- Екран тесту ---------- */
  function renderQuiz() {
    const s = session;
    const subj = SUBJECTS[s.subjectId];
    const q = s.questions[s.idx];
    const a = s.answers[s.idx];
    const isExam = s.mode === 'exam';
    const checked = s.checked[s.idx];
    const last = s.idx === s.questions.length - 1;

    const onChange = (next, rerender) => {
      s.answers[s.idx] = next;
      if (rerender) renderQuiz();
      else updatePrimary();
    };

    const head = h('div', { class: 'quiz-head' },
      h('button', { class: 'link-btn', type: 'button', onclick: () => { if (leaveSession()) renderHome(); } }, '← До предметів'),
      h('div', { class: 'quiz-title' }, subj.title, h('span', { class: 'mode-tag' }, MODE_NAMES[s.mode])),
      isExam ? h('div', { id: 'timer', class: 'timer' }, fmtTime((s.deadline - Date.now()) / 1000)) : h('div')
    );

    const progressBar = h('div', { class: 'bar' }, h('div', { class: 'bar-fill', style: 'width:' + Math.round(100 * (s.idx + (checked ? 1 : 0)) / s.questions.length) + '%' }));

    const card = h('section', { class: 'card q-card', 'data-qid': q.id },
      h('div', { class: 'q-meta' },
        h('span', null, 'Завдання ' + (s.idx + 1) + ' з ' + s.questions.length),
        h('span', { class: 'topic' }, q.topic + ' · ' + maxPoints(q) + ' ' + pointsWord(maxPoints(q)))
      ),
      renderReading(q),
      renderContext(q),
      q.compact ? null : h('h2', { class: 'q-text' }, rich(q.text)),
      renderImage(q),
      renderQuestionBody(q, a, { locked: !isExam && checked, reveal: !isExam && checked, onChange }),
      q.source ? h('div', { class: 'q-source' }, 'Джерело: ' + q.source + ' (© УЦОЯО)') : null,
      (!isExam && checked) ? renderFeedback(q, a) : null
    );

    const primary = h('button', { class: 'btn primary', id: 'primary-btn', type: 'button' });
    const actions = h('div', { class: 'actions' });

    if (isExam) {
      actions.append(
        h('button', { class: 'btn', type: 'button', disabled: s.idx === 0, onclick: () => { s.idx--; renderQuiz(); } }, '← Назад'),
        primary
      );
      primary.textContent = last ? 'Завершити тест' : 'Далі →';
      primary.onclick = () => {
        if (last) confirmFinish(); else { s.idx++; renderQuiz(); }
      };
    } else {
      actions.append(h('span'), primary);
      if (!checked) {
        primary.textContent = 'Перевірити';
        primary.onclick = () => { if (isComplete(q, s.answers[s.idx])) { s.checked[s.idx] = true; renderQuiz(); } };
      } else {
        primary.textContent = last ? 'Побачити результат' : 'Наступне →';
        primary.onclick = () => { if (last) finishSession(false); else { s.idx++; renderQuiz(); } };
      }
    }

    function updatePrimary() {
      if (!isExam && !s.checked[s.idx]) primary.disabled = !isComplete(q, s.answers[s.idx]);
      if (isExam) renderPaletteState();
    }

    // палітра номерів завдань (лише для іспиту)
    let palette = null;
    function renderPaletteState() {
      if (!palette) return;
      [...palette.children].forEach((b, i) => {
        b.classList.toggle('answered', isTouched(s.questions[i], s.answers[i]));
      });
    }
    if (isExam) {
      palette = h('div', { class: 'palette' }, s.questions.map((qq, i) => h('button', {
        type: 'button',
        class: 'pal' + (i === s.idx ? ' current' : ''),
        onclick: () => { s.idx = i; renderQuiz(); }
      }, String(i + 1))));
      renderPaletteState();
    }

    app.replaceChildren(...[head, progressBar, card, actions, isExam ? h('div', { class: 'palette-wrap' }, h('div', { class: 'palette-title' }, 'Перехід до завдання'), palette, h('button', { class: 'btn ghost', type: 'button', onclick: confirmFinish }, 'Завершити тест')) : null].filter(Boolean));
    updatePrimary();
    window.scrollTo({ top: 0 });
  }

  function confirmFinish() {
    const s = session;
    const empty = s.questions.filter((q, i) => !isTouched(q, s.answers[i])).length;
    const msg = empty
      ? 'Без відповіді залишилося завдань: ' + empty + '. Завершити тест?'
      : 'Завершити тест і побачити результат?';
    if (confirm(msg)) finishSession(false);
  }

  /* ---------- Результат ---------- */
  function renderResult(r) {
    const subj = SUBJECTS[r.subjId];
    const pct = r.max ? Math.round(100 * r.earned / r.max) : 0;
    const wrongCount = r.results.filter(x => x.got < x.max).length;

    const summary = h('section', { class: 'card result-card' },
      r.timeUp ? h('div', { class: 'notice' }, 'Час вичерпано — тест завершено автоматично.') : null,
      h('div', { class: 'result-sub' }, subj.title + ' · ' + MODE_NAMES[r.mode]),
      h('div', { class: 'result-main' },
        h('div', { class: 'big' }, String(scaled(r.earned, r.max)), h('small', null, 'з 200')),
        h('div', { class: 'result-facts' },
          h('div', null, h('b', null, r.earned + ' з ' + r.max), ' тестових балів (' + pct + ' %)'),
          h('div', null, 'Час: ' + fmtTime(r.seconds)),
          h('div', null, wrongCount ? 'Додано на повторення: ' + wrongCount : 'Помилок немає — чудово!')
        )
      ),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', type: 'button', onclick: renderHome }, 'До предметів'),
        wrongCount ? h('button', { class: 'btn', type: 'button', onclick: () => startSession(r.subjId, 'review') }, 'Попрацювати над помилками') : null,
        h('button', { class: 'btn primary', type: 'button', onclick: () => startSession(r.subjId, r.mode === 'review' ? 'train' : r.mode) }, 'Ще раз')
      )
    );

    const list = h('section', { class: 'review-list' },
      h('h3', null, 'Розбір завдань'),
      r.results.map((x, i) => {
        const status = x.got === x.max ? 'ok' : (x.got > 0 ? 'partial' : 'bad');
        return h('details', { class: 'review-item ' + status, open: (r.mode === 'exam' && x.got < x.max) ? true : null },
          h('summary', null,
            h('span', { class: 'dot' }),
            h('span', { class: 'ri-num' }, (i + 1) + '.'),
            h('span', { class: 'ri-text' }, plain(x.q.text)),
            h('span', { class: 'ri-pts' }, x.got + '/' + x.max)
          ),
          h('div', { class: 'ri-body' },
            renderContext(x.q),
            renderImage(x.q),
            renderQuestionBody(x.q, x.a, { locked: true, reveal: true, onChange: () => {} }),
            renderFeedback(x.q, x.a)
          )
        );
      })
    );
    app.replaceChildren(summary, list);
    window.scrollTo({ top: 0 });
  }

  /* ---------- Головна ---------- */
  function subjectStats(id) {
    const att = progress.attempts.filter(a => a.subject === id);
    const exams = att.filter(a => a.mode === 'exam');
    return {
      count: att.length,
      last: att.length ? att[att.length - 1] : null,
      bestExam: exams.length ? Math.max(...exams.map(a => a.scaled)) : null,
      review: (progress.review[id] || []).filter(qid => SUBJECTS[id].questions.some(q => q.id === qid)).length
    };
  }

  function renderHome() {
    stopTimer();
    session = null;
    setNav('home');
    const cards = Object.values(SUBJECTS).map(subj => {
      const st = subjectStats(subj.id);
      const examCount = Math.min(EXAM_TOTAL[subj.id] || subj.questions.length, subj.questions.length);
      const examMin = Math.round(examSeconds(subj.id, examCount) / 60);
      const seenCount = (progress.seen[subj.id] || []).filter(id => subj.questions.some(q => q.id === id)).length;
      return h('section', { class: 'card subject-card subj-' + subj.id },
        h('h2', null, subj.title),
        h('div', { class: 'subj-meta' }, subj.questions.length + ' завдань у банку · уже траплялося ' + seenCount),
        h('ul', { class: 'subj-stats' },
          h('li', null, 'Спроб: ', h('b', null, String(st.count))),
          h('li', null, 'Остання: ', h('b', null, st.last ? st.last.scaled + ' (' + MODE_NAMES[st.last.mode].toLowerCase() + ')' : '—')),
          h('li', null, 'Найкращий іспит: ', h('b', null, st.bestExam != null ? String(st.bestExam) : '—'))
        ),
        h('div', { class: 'subj-actions' },
          h('button', { class: 'btn primary', type: 'button', onclick: () => startSession(subj.id, 'train') }, 'Тренування',
            h('small', null, TRAIN_SIZE + ' завдань, пояснення одразу')),
          h('button', { class: 'btn', type: 'button', onclick: () => startSession(subj.id, 'exam') }, 'Іспит',
            h('small', null, examCount + ' завдань, ' + examMin + ' хв')),
          h('button', { class: 'btn', type: 'button', disabled: !st.review, onclick: () => startSession(subj.id, 'review') },
            'Помилки' + (st.review ? ' (' + st.review + ')' : ''),
            h('small', null, st.review ? 'повторити' : 'поки немає'))
        )
      );
    });
    app.replaceChildren(
      h('div', { class: 'hero' },
        h('h1', null, 'Підготовка до НМТ'),
        h('p', null, 'Обери предмет і режим. У тренуванні відповідь перевіряється одразу, в іспиті — наприкінці, як на справжньому тесті.')
      ),
      h('div', { class: 'subjects' }, cards)
    );
  }

  /* ---------- Статистика ---------- */
  function renderStats() {
    stopTimer();
    session = null;
    setNav('stats');
    const blocks = Object.values(SUBJECTS).map(subj => {
      const topics = Object.entries(progress.topics[subj.id] || {})
        .map(([name, t]) => ({ name, pct: t.max ? Math.round(100 * t.earned / t.max) : 0, max: t.max }))
        .sort((x, y) => x.pct - y.pct);
      const att = progress.attempts.filter(a => a.subject === subj.id).slice(-8).reverse();
      return h('section', { class: 'card stats-card' },
        h('h2', null, subj.title),
        topics.length ? h('div', null,
          h('h4', null, 'Теми (від найслабшої)'),
          topics.map(t => h('div', { class: 'topic-row' },
            h('span', { class: 'topic-name' }, t.name),
            h('div', { class: 'bar small' }, h('div', { class: 'bar-fill ' + (t.pct >= 75 ? 'good' : t.pct >= 50 ? 'mid' : 'weak'), style: 'width:' + t.pct + '%' })),
            h('span', { class: 'topic-pct' }, t.pct + ' %')
          ))
        ) : h('p', { class: 'muted' }, 'Ще немає даних — пройди хоча б одне тренування.'),
        att.length ? h('div', null,
          h('h4', null, 'Останні спроби'),
          h('table', { class: 'attempts' },
            h('tr', null, h('th', null, 'Дата'), h('th', null, 'Режим'), h('th', null, 'Бали'), h('th', null, '100–200')),
            att.map(a => h('tr', null,
              h('td', null, fmtDate(a.date)),
              h('td', null, MODE_NAMES[a.mode]),
              h('td', null, a.earned + '/' + a.max),
              h('td', null, h('b', null, String(a.scaled)))
            ))
          )
        ) : null
      );
    });
    app.replaceChildren(
      h('div', { class: 'hero' }, h('h1', null, 'Статистика')),
      h('div', { class: 'stats' }, blocks),
      h('div', { class: 'danger-zone' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => {
          if (confirm('Скинути всю статистику та список помилок? Цю дію не можна скасувати.')) {
            progress = emptyProgress(); saveProgress(); renderStats();
          }
        } }, 'Скинути прогрес')
      )
    );
  }

  /* ---------- Навігація ---------- */
  function setNav(view) {
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  }
  document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => {
    if (session && !leaveSession()) return;
    if (b.dataset.view === 'stats') renderStats(); else renderHome();
  }));
  document.getElementById('logo').addEventListener('click', e => {
    e.preventDefault();
    if (session && !leaveSession()) return;
    renderHome();
  });

  // Enter — перевірити / далі
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !session) return;
    const btn = document.getElementById('primary-btn');
    if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
  });

  if (!Object.keys(SUBJECTS).length) {
    app.textContent = 'Не вдалося завантажити питання. Перевірте, що папка data лежить поруч з index.html.';
  } else {
    renderHome();
  }
})();
