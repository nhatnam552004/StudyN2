(() => {
  'use strict';

  const libraries = {
    kanji: window.KANJI_DECKS,
    vocabulary: window.TANGO_DECKS.vocabulary,
    affixes: window.TANGO_DECKS.affixes
  };
  let library = 'kanji';
  let decks = libraries[library];
  const $ = id => document.getElementById(id);
  const chapterList = $('chapter-list');
  const chapterSelect = $('chapter-select');
  const flashcard = $('flashcard');
  const ordered = $('ordered');
  const shuffled = $('shuffled');
  const previousButton = $('prev');
  const nextButton = $('next');
  const formatNumber = number => new Intl.NumberFormat('vi-VN').format(number);

  let deck = decks[0];
  let cards = [];
  let position = 0;
  let randomOrder = false;
  let flipped = false;

  const app = document.querySelector('.app');
  const catalog = new Map();
  const keys = new Map();
  for (const [name, groups] of Object.entries(libraries)) {
    for (const group of groups) {
      for (const card of group.cards) {
        const key = name + ':' + card.id;
        catalog.set(key, card);
        keys.set(card, key);
      }
    }
  }

  const sessionKey = 'study-n2-session';
  const progressKey = 'study-n2-nam-progress';
  let stars = new Set();
  let reviewing = false;
  let resume = null;
  let signedIn = false;
  let restoring = false;

  function load(key) {
    try { return JSON.parse(localStorage.getItem(key)); }
    catch { $('storage-warning').hidden = false; return null; }
  }

  function save(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch { $('storage-warning').hidden = false; }
  }

  function snapshot() {
    return { library, chapter: deck.id, randomOrder, position, flipped,
      order: randomOrder ? cards.map(card => keys.get(card)) : null };
  }

  // The transfer code contains only card IDs and study settings, never credentials.
  const transfer = $('transfer');
  const code = $('study-code');
  const message = $('transfer-status');
  function studyData() {
    return { stars: [...stars], normal: reviewing ? resume : snapshot(),
      review: reviewing ? snapshot() : null };
  }

  function validView(view, pool) {
    return view && Number.isInteger(view.position) && view.position >= 0 &&
      view.position < pool.length && typeof view.flipped === 'boolean' &&
      typeof view.randomOrder === 'boolean' && (view.randomOrder
        ? Array.isArray(view.order) && view.order.length === pool.length &&
          new Set(view.order).size === pool.length && view.order.every(key => pool.includes(key))
        : view.order === null);
  }

  function parseCode(value) {
    if (!value.startsWith('N2-1-') || value.length > 500000) throw Error();
    const data = JSON.parse(atob(value.slice(5)));
    const group = libraries[data.normal.library]?.find(item => item.id === data.normal.chapter);
    if (!group || !Array.isArray(data.stars) || data.stars.length > catalog.size ||
        !data.stars.every(key => catalog.has(key)) || new Set(data.stars).size !== data.stars.length ||
        !validView(data.normal, group.cards.map(card => keys.get(card))) ||
        (data.review !== null && !validView(data.review, data.stars))) throw Error();
    return data;
  }

  $('transfer-open').addEventListener('click', () => {
    code.value = '';
    message.textContent = '';
    transfer.showModal();
  });
  $('copy-study').addEventListener('click', async () => {
    code.value = 'N2-1-' + btoa(JSON.stringify(studyData()));
    code.select();
    try {
      await navigator.clipboard.writeText(code.value);
      message.textContent = 'Đã sao chép. Dán mã này trên thiết bị nhận.';
    } catch {
      message.textContent = 'Hãy sao chép mã trong ô rồi dán trên thiết bị nhận.';
    }
  });
  $('import-study').addEventListener('click', () => {
    let data;
    try { data = parseCode(code.value.trim()); }
    catch { message.textContent = 'Mã không hợp lệ. Vui lòng sao chép lại toàn bộ mã.'; return; }
    if (!confirm('Thay tiến độ và danh sách sao trên tài khoản bằng dữ liệu trong mã (' +
      data.stars.length + ' thẻ đánh sao)?')) return;
    const oldStars = stars;
    applyData(data);
    for (const key of new Set([...oldStars, ...stars])) {
      if (oldStars.has(key) !== stars.has(key)) pending.stars[key] = { on: stars.has(key), at: stamp() };
    }
    remember();
    transfer.close();
    $('card-status').textContent = 'Đã nhập tiến độ và ' + stars.size + ' thẻ đánh sao.';
  });

  const localFile = location.protocol === 'file:';
  const queueKey = 'study-n2-nam-pending';
  let pending = load(queueKey) || { stars: {} };
  let version = -1;
  let generation = 0;
  let running = null;
  let timer;
  let lastEdit = 0;
  let clockOffset = 0;
  let retryCount = 0;
  let retryAfter = 0;

  function updateClock(serverNow, started) {
    if (Number.isFinite(serverNow)) clockOffset = serverNow - (started + Date.now()) / 2;
  }

  function retrySync(delay) {
    clearTimeout(timer);
    retryAfter = Date.now() + delay;
    timer = setTimeout(synchronize, delay);
  }

  function stamp() {
    lastEdit = Math.max(Math.round(Date.now() + clockOffset), lastEdit + 1);
    return lastEdit;
  }

  async function request(body) {
    const started = Date.now();
    const result = await fetch('/api/study', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Study': '1' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15000)
    });
    const data = await result.json().catch(() => ({}));
    updateClock(data.serverNow, started);
    if (!result.ok) throw Object.assign(new Error('Study API'), { status: result.status, code: data.error, serverNow: data.serverNow });
    return data;
  }

  function schedule() {
    save(queueKey, pending);
    $('sync').textContent = 'Đang lưu…';
    clearTimeout(timer);
    timer = setTimeout(synchronize, Math.max(1200, retryAfter - Date.now()));
  }

  function synchronize(force = false) {
    if (!signedIn || localFile) return;
    if (running) return running;
    if (force !== true && Date.now() < retryAfter) return;
    if (!navigator.onLine) {
      $('sync').textContent = 'Đã lưu trên máy · Chờ mạng';
      return;
    }
    const session = generation;
    clearTimeout(timer);
    running = exchange(session).finally(() => {
      if (session === generation) running = null;
    });
    return running;
  }

  async function exchange(session) {
    const sent = { ...pending.stars };
    const progress = pending.progress;
    try {
      const data = await request({ action: 'sync', version, stars: sent, progress });
      if (session !== generation) return;
      retryCount = 0;
      retryAfter = 0;
      // Only acknowledge the edits included in this request.
      for (const [key, value] of Object.entries(sent)) {
        if (pending.stars[key] === value) delete pending.stars[key];
      }
      if (pending.progress === progress) delete pending.progress;
      save(queueKey, pending);
      if (pending.progress || Object.keys(pending.stars).length) {
        schedule();
        return;
      }
      if (data.stars && data.progress) {
        const incoming = { stars: data.stars, normal: data.progress.normal, review: data.progress.review };
        if (JSON.stringify(studyData()) !== JSON.stringify(incoming)) {
          applyData(incoming);
          save(progressKey, studyData());
        }
      }
      version = data.version;
      if (Number.isFinite(data.progress?.at)) lastEdit = Math.max(lastEdit, data.progress.at);
      $('sync').textContent = '✓ Đã đồng bộ';
      $('sync').title = 'Đồng bộ ngay';
    } catch (error) {
      if (session !== generation) return;
      if (error.status === 401) {
        signOut();
        $('login-error').textContent = 'Đăng nhập lại để đồng bộ dữ liệu trên máy này.';
      } else if (error.code === 'clock' && Number.isFinite(error.serverNow)) {
        // Repair queued timestamps created on devices with incorrect clocks.
        const edits = [...Object.values(pending.stars), pending.progress].filter(Boolean);
        const future = edits.filter(edit => edit.at > error.serverNow + 300000);
        if (future.length) {
          const adjustment = Math.max(...future.map(edit => edit.at)) - error.serverNow;
          for (const edit of future) edit.at = Math.max(1, edit.at - adjustment);
          lastEdit = Math.round(error.serverNow);
          save(queueKey, pending);
        }
        $('sync').textContent = 'Đã lưu trên máy · Đang thử lại';
        retrySync(1200);
      } else {
        retryCount++;
        $('sync').textContent = 'Đã lưu trên máy · Chờ đồng bộ';
        $('sync').title = error.status === 409 ? 'Có thay đổi đồng thời. Nhấn để thử lại.'
          : 'Kết nối máy chủ tạm thời gián đoạn. Tiến độ được giữ trên thiết bị.';
        retrySync(Math.min(60000, 2000 * 2 ** Math.min(retryCount, 5)));
      }
    }
  }

  function remember() {
    if (!signedIn || restoring) return;
    const data = studyData();
    save(progressKey, data);
    if (localFile) return;
    pending.progress = { normal: data.normal, review: data.review, at: stamp() };
    schedule();
  }

  function restore(state) {
    restoring = true;
    reviewing = false;
    selectLibrary(Object.hasOwn(libraries, state?.library) ? state.library : 'kanji');
    if (state?.chapter) selectDeck(state.chapter);
    setOrder(Boolean(state?.randomOrder));
    if (randomOrder && Array.isArray(state.order)) {
      const saved = state.order.map(key => catalog.get(key));
      const valid = new Set(saved);
      if (saved.length === cards.length && cards.every(card => valid.has(card))) cards = saved;
    }
    if (Number.isInteger(state?.position) && cards[state.position]) position = state.position;
    restoring = false;
    renderCard();
    if (state?.flipped) setFlipped(true, true);
  }

  function startReview(state) {
    if (!stars.size) {
      $('card-status').textContent = 'Chọn ☆ Đánh sao trên những thẻ bạn muốn ôn lại.';
      return;
    }
    resume = snapshot();
    reviewing = true;
    restoring = true;
    setOrder(state?.randomOrder ?? randomOrder);
    if (randomOrder && Array.isArray(state?.order)) {
      const order = new Set(state.order.filter(key => stars.has(key)));
      cards = [...new Set([...order, ...stars])].map(key => catalog.get(key));
    }
    if (Number.isInteger(state?.position) && cards[state.position]) position = state.position;
    restoring = false;
    renderCard();
    if (state?.flipped) setFlipped(true, true);
  }

  function updateTools() {
    const marked = stars.has(keys.get(cards[position]));
    $('star').textContent = marked ? '★ Bỏ sao' : '☆ Đánh sao';
    $('star').setAttribute('aria-pressed', String(marked));
    $('review').textContent = reviewing ? '← Về bài học' : 'Ôn từ đã đánh sao (' + stars.size + ')';
    $('review').setAttribute('aria-pressed', String(reviewing));
    $('clear-stars').disabled = !stars.size;
    $('card-status').textContent = '';
    if (reviewing) {
      $('chapter-number').textContent = 'Ôn tập';
      $('chapter-title').textContent = 'Từ đã đánh sao';
      $('chapter-subtitle').textContent = stars.size + ' thẻ từ tất cả chủ đề';
      chapterSelect.value = '';
      for (const button of chapterList.children) {
        button.classList.remove('active');
        button.removeAttribute('aria-current');
      }
    }
  }

  function toggleStar() {
    const key = keys.get(cards[position]);
    if (!stars.delete(key)) stars.add(key);
    if (!localFile) pending.stars[key] = { on: stars.has(key), at: stamp() };
    if (!reviewing) {
      updateTools();
      remember();
    } else if (!stars.size) {
      restore(resume);
      $('card-status').textContent = 'Đã bỏ sao thẻ cuối cùng. Bạn đã trở lại bài học.';
    } else {
      cards.splice(position, 1);
      position = Math.min(position, cards.length - 1);
      renderCard();
    }
  }

  function clearStars() {
    if (!stars.size || !confirm('Bỏ sao tất cả ' + stars.size + ' thẻ?')) return;
    if (!localFile) {
      const at = stamp();
      for (const key of stars) pending.stars[key] = { on: false, at };
    }
    stars.clear();
    if (reviewing) restore(resume);
    else {
      updateTools();
      remember();
    }
    $('card-status').textContent = 'Đã bỏ toàn bộ sao.';
  }

  function applyData(data) {
    signedIn = false;
    stars = new Set(Array.isArray(data?.stars) ? data.stars.filter(key => catalog.has(key)) : []);
    restore(data?.normal);
    if (data?.review && stars.size) startReview(data.review);
    signedIn = true;
  }

  function openStudy() {
    const data = load(progressKey);
    $('login').hidden = true;
    app.hidden = false;
    applyData(data);
    $('sync').hidden = localFile;
    if (localFile) return;
    version = -1;
    retryAfter = retryCount = 0;
    pending = load(queueKey) || { stars: {} };
    // Existing browser data seeds only missing entries, including after a failed login.
    if (!load(queueKey)) {
      for (const key of stars) pending.stars[key] = { on: true, at: 0 };
      const view = data?.normal;
      if (view && (stars.size || view.position || view.flipped || view.randomOrder ||
          view.library !== 'kanji' || view.chapter !== '1')) {
        pending.progress = { normal: view, review: data.review, at: 0 };
      }
      save(queueKey, pending);
    }
    $('sync').textContent = 'Đang kết nối…';
    synchronize();
  }

  function signOut() {
    generation++;
    clearTimeout(timer);
    running = null;
    transfer.close();
    signedIn = false;
    stopReading();
    save(sessionKey, null);
    app.hidden = true;
    $('login').hidden = false;
    $('signin').reset();
    $('username').focus();
  }

  function shuffle(list) {
    const result = [...list];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function chapterCaption(item) {
    if (library === 'affixes') return item.id.startsWith('v') ? 'Động từ đa nghĩa' : `Phụ tố ${item.id}`;
    return item.id === 'special' ? 'Phụ lục' : `Chương ${item.id}`;
  }

  function makeChapterButtons() {
    chapterList.replaceChildren();
    chapterSelect.replaceChildren();
    for (const item of decks) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chapter-button';
      button.dataset.id = item.id;

      const index = document.createElement('span');
      index.className = 'chapter-index';
      index.textContent = item.id === 'special' ? '読' : item.id.startsWith('v') ? '動' : item.id.padStart(2, '0');

      const description = document.createElement('span');
      const title = document.createElement('span');
      title.className = 'chapter-name';
      title.textContent = item.title;
      const meta = document.createElement('span');
      meta.className = 'chapter-meta';
      meta.textContent = `${item.japanese} · ${formatNumber(item.cards.length)} thẻ`;

      description.append(title, meta);
      button.append(index, description);
      button.addEventListener('click', () => selectDeck(item.id));
      chapterList.append(button);

      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = `${chapterCaption(item)} — ${item.title} (${item.cards.length} thẻ)`;
      chapterSelect.append(option);
    }
  }

  function selectLibrary(id) {
    if (!libraries[id]?.length) return;
    library = id;
    document.body.dataset.theme = id;
    decks = libraries[id];
    for (const button of document.querySelectorAll('[data-library]')) {
      button.setAttribute('aria-pressed', String(button.dataset.library === id));
    }
    makeChapterButtons();
    $('deck-count').textContent = `${decks.length} chủ đề`;
    $('total-cards').textContent = `${formatNumber(decks.reduce((sum, item) => sum + item.cards.length, 0))} thẻ`;
    selectDeck(decks[0].id);
  }

  function updateChapter() {
    $('chapter-number').textContent = chapterCaption(deck);
    $('chapter-title').textContent = deck.title;
    $('chapter-subtitle').textContent = `${deck.japanese} · ${formatNumber(deck.cards.length)} thẻ ghi nhớ`;
    chapterSelect.value = deck.id;
    for (const button of chapterList.children) {
      const active = button.dataset.id === deck.id;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function resetCards() {
    const pool = reviewing ? [...stars].map(key => catalog.get(key)) : deck.cards;
    cards = randomOrder ? shuffle(pool) : [...pool];
    position = 0;
    renderCard();
  }

  function selectDeck(id) {
    const selected = decks.find(item => item.id === id);
    if (!selected) return;
    reviewing = false;
    deck = selected;
    updateChapter();
    resetCards();
  }

  function setOrder(isRandom) {
    randomOrder = isRandom;
    ordered.classList.toggle('selected', !isRandom);
    shuffled.classList.toggle('selected', isRandom);
    ordered.setAttribute('aria-pressed', String(!isRandom));
    shuffled.setAttribute('aria-pressed', String(isRandom));
    resetCards();
  }

  function setFlipped(value, instant = false) {
    flipped = value;
    remember();
    flashcard.classList.toggle('animate-flip', !instant);
    if (instant) flashcard.classList.add('instant');
    flashcard.classList.toggle('flipped', value);
    flashcard.setAttribute('aria-label', value ? 'Lật về mặt trước' : 'Lật thẻ để xem nghĩa');
    $('front-face').setAttribute('aria-hidden', String(value));
    $('back-face').setAttribute('aria-hidden', String(!value));
    if (instant) {
      // Reset orientation before the next card is drawn.
      void flashcard.offsetWidth;
      flashcard.classList.remove('instant');
    }
  }

  function renderCard() {
    const card = cards[position];
    if (!card || restoring) return;
    updateTools();
    setFlipped(false, true);
    stopReading();
    if (autoRead && signedIn) readCard();

    const term = $('front-term');
    term.textContent = card.term;
    const length = [...card.term].length;
    term.classList.toggle('medium', length >= 3 && length <= 7);
    term.classList.toggle('long', length > 7);

    const kindLabels = { kanji: 'Hán tự', word: 'Từ vựng', special: 'Cách đọc đặc biệt', vocab: 'Từ vựng', affix: 'Từ mở rộng' };
    $('front-kind').textContent = kindLabels[card.kind] || 'Từ vựng';
    const page = card.page ? `Trang ${card.page}` : card.number ? `Mục ${card.number}` : '';
    $('front-page').textContent = page;
    $('back-page').textContent = page;
    $('back-term').textContent = card.term;
    $('back-han').textContent = card.han;
    $('back-reading').textContent = card.reading;
    $('back-meaning').textContent = card.meaning;
    const isKanji = keys.get(card)?.startsWith('kanji:');
    const examples = isKanji ? window.KANJI_EXAMPLES : window.TANGO_EXAMPLES;
    const example = examples?.[card.id];
    $('back-context').textContent = example ? '' : card.context || '';
    $('back-context').hidden = Boolean(example) || !card.context;
    $('back-example').hidden = !example;
    $('example-ja').textContent = example?.ja || '';
    $('example-vi').textContent = example?.vi || '';
    const source = example ? [example.source, example.page && 'Trang ' + example.page,
      example.author && 'Tác giả: ' + example.author].filter(Boolean).join(' · ') : '';
    $('example-source').textContent = source;
    if (example?.id) {
      const link = document.createElement('a');
      link.href = 'https://tatoeba.org/en/sentences/show/' + encodeURIComponent(example.id);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = ' · Nguồn Tatoeba (CC BY 2.0 FR)';
      $('example-source').append(link);
    }
    $('back-warning').hidden = !card.check;
    $('back-face').querySelector('.back-content').scrollTop = 0;

    $('current').textContent = formatNumber(position + 1);
    $('total').textContent = formatNumber(cards.length);
    previousButton.disabled = position === 0;
    nextButton.disabled = position === cards.length - 1;
    const percent = (position + 1) / cards.length * 100;
    $('progress-fill').style.width = `${percent}%`;
    $('progress').setAttribute('aria-valuenow', String(Math.round(percent)));
  }

  function move(change) {
    const next = position + change;
    if (next < 0 || next >= cards.length) return;
    position = next;
    renderCard();
  }

  const speech = window.speechSynthesis;
  const listen = $('listen');
  const autoButton = $('auto-read');
  const audioStatus = $('audio-status');
  let activeSpeech = null;
  let autoRead = false;

  function stopReading() {
    audioStatus.textContent = '';
    if (!activeSpeech) return;
    activeSpeech = null;
    listen.classList.remove('playing');
    speech.cancel();
  }

  function readCard() {
    stopReading();
    const card = cards[position];
    const reading = card.reading.replace(/[・／/、]+/g, '、').replace(/[～〜-]/g, '');
    const utterance = new SpeechSynthesisUtterance(/[ぁ-んァ-ヶ]/.test(reading) ? reading : card.term);
    utterance.lang = 'ja-JP';
    const voice = speech.getVoices().find(item => /^ja([-_]|$)/i.test(item.lang));
    if (voice) utterance.voice = voice;
    utterance.rate = 0.9;
    activeSpeech = utterance;
    listen.classList.add('playing');
    const finish = event => {
      if (activeSpeech !== utterance) return;
      activeSpeech = null;
      listen.classList.remove('playing');
      if (event.error) {
        audioStatus.textContent = 'Chưa phát được âm thanh. Hãy kiểm tra giọng tiếng Nhật trên thiết bị rồi nhấn loa.';
      }
    };
    utterance.onend = finish;
    utterance.onerror = finish;
    try {
      speech.speak(utterance);
    } catch {
      finish({ error: true });
    }
  }

  function setupAudio() {
    if (!speech || !window.SpeechSynthesisUtterance) {
      listen.disabled = autoButton.disabled = true;
      audioStatus.textContent = 'Trình duyệt này chưa hỗ trợ đọc văn bản.';
      return;
    }
    try {
      autoRead = localStorage.getItem('study-n2-auto-read') === 'true';
    } catch {
      // Use the session default when storage is disabled.
    }
    autoButton.setAttribute('aria-checked', String(autoRead));
    listen.addEventListener('click', readCard);
    autoButton.addEventListener('click', () => {
      autoRead = !autoRead;
      autoButton.setAttribute('aria-checked', String(autoRead));
      if (autoRead && signedIn) readCard();
      else stopReading();
      try {
        localStorage.setItem('study-n2-auto-read', String(autoRead));
      } catch {
        // Keep the selection for the current session.
      }
    });
    window.addEventListener('pagehide', stopReading);
  }

  const modeButtons = document.querySelectorAll('.mode-toggle');

  function renderMode() {
    const dark = document.documentElement.dataset.mode === 'dark';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#131722' : '#faf9f6';
    for (const button of modeButtons) {
      button.setAttribute('aria-pressed', String(dark));
      button.title = dark ? 'Chuyển sang nền sáng' : 'Chuyển sang nền tối';
      button.textContent = dark ? '☀︎' : '☾';
    }
  }

  function toggleMode() {
    const root = document.documentElement;
    root.dataset.mode = root.dataset.mode === 'dark' ? 'light' : 'dark';
    renderMode();
    try {
      localStorage.setItem('study-n2-mode', root.dataset.mode);
    } catch {
      // The current page still works when storage is disabled.
    }
  }

  function setupSwipe() {
    let gesture = null;
    let suppressClickUntil = 0;

    flashcard.addEventListener('touchstart', event => {
      suppressClickUntil = 0;
      if (!signedIn || event.touches.length !== 1 || event.target.closest('a, button')) {
        gesture = null;
        return;
      }
      const touch = event.touches[0];
      gesture = { id: touch.identifier, x: touch.clientX, y: touch.clientY, axis: null };
    }, { passive: true });

    flashcard.addEventListener('touchmove', event => {
      if (!gesture || event.touches.length !== 1) {
        gesture = null;
        return;
      }
      const touch = event.touches[0];
      if (touch.identifier !== gesture.id) return;
      const dx = Math.abs(touch.clientX - gesture.x);
      const dy = Math.abs(touch.clientY - gesture.y);
      if (!gesture.axis && Math.max(dx, dy) >= 12) {
        if (dx > dy * 1.3) gesture.axis = 'horizontal';
        else if (dy > dx * 1.3) gesture.axis = 'vertical';
      }
    }, { passive: true });

    flashcard.addEventListener('touchcancel', () => { gesture = null; }, { passive: true });
    flashcard.addEventListener('touchend', event => {
      if (!gesture) return;
      const current = gesture;
      gesture = null;
      const touch = [...event.changedTouches].find(item => item.identifier === current.id);
      if (!touch || event.touches.length || current.axis === 'vertical') return;
      const dx = touch.clientX - current.x;
      const dy = touch.clientY - current.y;
      const threshold = Math.max(45, Math.min(80, flashcard.clientWidth * 0.14));
      if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      // Suppress the synthetic tap that some browsers emit after a swipe.
      if (event.cancelable) event.preventDefault();
      suppressClickUntil = performance.now() + 350;
      move(dx < 0 ? 1 : -1);
    }, { passive: false });

    flashcard.addEventListener('click', event => {
      if (performance.now() < suppressClickUntil && event.detail > 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, { capture: true });
  }

  function setupEvents() {
    renderMode();
    for (const button of modeButtons) button.addEventListener('click', toggleMode);
    for (const button of document.querySelectorAll('[data-library]')) {
      button.addEventListener('click', () => selectLibrary(button.dataset.library));
    }
    setupSwipe();
    flashcard.addEventListener('click', event => {
      if (!event.target.closest('.example')) setFlipped(!flipped);
    });

    previousButton.addEventListener('click', () => move(-1));
    nextButton.addEventListener('click', () => move(1));
    ordered.addEventListener('click', () => setOrder(false));
    shuffled.addEventListener('click', () => setOrder(true));
    $('restart').addEventListener('click', () => {
      position = 0;
      renderCard();
    });
    chapterSelect.addEventListener('change', event => selectDeck(event.target.value));

    document.addEventListener('keydown', event => {
      if (!signedIn || transfer.open) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return;
      if (event.key === ' ' && event.target.closest?.('.mode-toggle, .audio-controls, .study-tools')) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        move(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        move(1);
      } else if (event.key === ' ' || (event.key === 'Enter' && event.target === flashcard)) {
        event.preventDefault();
        if (!event.repeat) setFlipped(!flipped);
      }
    });
  }

  if (!Array.isArray(decks) || !decks.length) {
    $('chapter-title').textContent = 'Không tìm thấy dữ liệu';
    return;
  }

  setupEvents();
  setupAudio();
  $('star').addEventListener('click', toggleStar);
  $('clear-stars').addEventListener('click', clearStars);
  $('review').addEventListener('click', () => reviewing ? restore(resume) : startReview());
  $('sync').addEventListener('click', () => synchronize(true));
  window.addEventListener('online', () => synchronize(true));
  window.addEventListener('offline', () => { if (signedIn && !localFile) $('sync').textContent = 'Đã lưu trên máy · Chờ mạng'; });
  window.addEventListener('focus', synchronize);
  document.addEventListener('visibilitychange', synchronize);
  setInterval(() => { if (!document.hidden) synchronize(); }, 20000);

  // Let an already open tab detect a new release without discarding study progress.
  const refreshBuild = $('refresh-build');
  const currentBuild = document.querySelector('meta[name="study-build"]').content;
  async function checkForUpdate() {
    if (localFile || document.hidden || !navigator.onLine || !refreshBuild.hidden) return;
    try {
      const response = await fetch(location.pathname, { cache: 'no-store' });
      if (!response.ok) return;
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const nextBuild = page.querySelector('meta[name="study-build"]')?.content;
      if (nextBuild && nextBuild !== currentBuild) refreshBuild.hidden = false;
    } catch {
      // A temporary network failure should not interrupt study.
    }
  }
  refreshBuild.addEventListener('click', async () => {
    refreshBuild.disabled = true;
    await synchronize(true);
    location.reload();
  });
  if (!localFile) {
    window.addEventListener('focus', checkForUpdate);
    document.addEventListener('visibilitychange', checkForUpdate);
    setInterval(checkForUpdate, 300000);
    checkForUpdate();
  }
  $('logout').addEventListener('click', async () => {
    if (!localFile) {
      if (pending.progress || running || Object.keys(pending.stars).length) await synchronize(true);
      if ((pending.progress || Object.keys(pending.stars).length) && signedIn) await synchronize(true);
      if (!signedIn) return;
      request({ action: 'logout' }).catch(() => {});
    }
    signOut();
  });
  $('signin').addEventListener('submit', async event => {
    event.preventDefault();
    const username = $('username').value.trim();
    const password = $('password').value;
    const button = event.target.querySelector('button');
    button.disabled = true;
    try {
      if (localFile) {
        // Offline mode has no access to the remote account.
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(username + ':' + password));
        const hex = [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
        if (username !== 'nam' || hex !== '3c0a401b386004bcca3540dea7bcea54aca80b7ce7fcf9165265a4423d410419') {
          throw Object.assign(new Error('Invalid profile'), { status: 401 });
        }
      } else {
        await request({ action: 'login', username, password });
      }
      $('login-error').textContent = '';
      $('signin').reset();
      save(sessionKey, localFile ? 'nam' : 'nam-cloud');
      openStudy();
    } catch (error) {
      $('login-error').textContent = error.status === 401 ? 'Tài khoản hoặc mật khẩu chưa đúng.'
        : error.status === 429 ? 'Vui lòng thử lại sau một phút.'
        : 'Không thể kết nối. Vui lòng thử lại.';
      $('password').select();
    } finally { button.disabled = false; }
  });
  window.addEventListener('storage', event => {
    if (signedIn && (event.key === sessionKey || !event.key) && !event.newValue) signOut();
  });
  if (load(sessionKey) === (localFile ? 'nam' : 'nam-cloud')) openStudy();
})();
