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
    cards = randomOrder ? shuffle(deck.cards) : [...deck.cards];
    position = 0;
    renderCard();
  }

  function selectDeck(id) {
    const selected = decks.find(item => item.id === id);
    if (!selected) return;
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
    if (!card) return;
    setFlipped(false, true);
    stopReading();
    if (autoRead) readCard();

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
    $('back-context').textContent = card.context || '';
    $('back-context').hidden = !card.context;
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
      if (autoRead) readCard();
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

  function setupEvents() {
    renderMode();
    for (const button of modeButtons) button.addEventListener('click', toggleMode);
    for (const button of document.querySelectorAll('[data-library]')) {
      button.addEventListener('click', () => selectLibrary(button.dataset.library));
    }
    flashcard.addEventListener('click', () => setFlipped(!flipped));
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
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return;
      if (event.key === ' ' && event.target.closest?.('.mode-toggle, .audio-controls')) return;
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
  selectLibrary('kanji');
  setupAudio();
})();
