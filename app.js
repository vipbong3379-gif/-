/* ==========================================================================
   매트릭 (Metric) — 앱 로직
   온보딩 · 대화 · 지식 검색 · Gemini 호출 · 음성 · 할 일 · 기록
   ========================================================================== */
(function () {
  'use strict';

  var KB = window.MetricKnowledge;
  var Gemini = window.MetricGemini;
  var Demo = window.MetricDemo;
  var Orb = window.MetricOrb;

  var STORE = {
    settings: 'metric.settings.v1',
    sessions: 'metric.sessions.v1',
    tasks: 'metric.tasks.v1',
    onboarded: 'metric.onboarded.v1'
  };
  var APP_VERSION = '1.3.0';
  var MAX_SESSIONS = 40;
  var MAX_MESSAGES = 240;

  var DEFAULTS = {
    apiKey: '',
    model: Gemini.DEFAULT_MODEL,
    customModel: '',
    userName: '규봉님',
    voiceOn: true,
    voiceName: '',
    rate: 0.96,
    pitch: 0.95,
    staticMode: false,
    demoMode: false
  };

  var settings = loadJSON(STORE.settings, null) || {};
  settings = merge(DEFAULTS, settings);

  var state = {
    sessions: [],
    currentId: null,
    tasks: [],
    sending: false,
    abort: null,
    listening: false,
    speaking: false,
    demoNoticeShown: false,
    gen: 0,
    cancelGeneration: null,
    demoSignal: null
  };

  var orb = null;
  var recognition = null;
  var voiceVoices = [];
  var voiceTimer = null;
  var saveSessionsTimer = null;

  /* ------------------------------------------------------------------ */
  /* 유틸                                                               */
  /* ------------------------------------------------------------------ */
  function $(sel, ctx) { return (ctx || document).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }
  function merge(base, extra) {
    var out = {};
    Object.keys(base).forEach(function (k) { out[k] = base[k]; });
    Object.keys(extra || {}).forEach(function (k) { if (extra[k] !== undefined) out[k] = extra[k]; });
    return out;
  }
  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { toast('저장 공간이 부족해요. 기록을 정리해 주세요.'); return false; }
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function nowTime() {
    var d = new Date();
    return d.getHours().toString().padStart(2, '0') + ':' + d.getMinutes().toString().padStart(2, '0');
  }
  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function todayLabel() {
    var d = new Date();
    var days = ['일', '월', '화', '수', '목', '금', '토'];
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' (' + days[d.getDay()] + ')';
  }
  function fmtDate(ts) {
    var d = new Date(ts);
    var days = ['일', '월', '화', '수', '목', '금', '토'];
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + days[d.getDay()] + ') ' +
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function firstName(name) {
    return String(name || '규봉님').replace(/님$/, '') || '규봉';
  }
  function activeModel() {
    if (settings.model === 'custom') return (settings.customModel || '').trim() || Gemini.DEFAULT_MODEL;
    return settings.model || Gemini.DEFAULT_MODEL;
  }
  function isDemoMode() {
    return settings.demoMode || !settings.apiKey;
  }

  function toast(message, ms) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, ms || 2600);
  }

  /* ------------------------------------------------------------------ */
  /* 마크다운(최소)                                                      */
  /* ------------------------------------------------------------------ */
  function inlineMd(text) {
    var s = escapeHtml(text);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return s;
  }

  function formatMarkdown(raw) {
    var lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
    var html = [];
    var listType = null;
    var paragraph = [];

    function closeList() {
      if (listType) { html.push('</' + listType + '>'); listType = null; }
    }
    function flushParagraph() {
      if (paragraph.length) {
        html.push('<p>' + paragraph.map(inlineMd).join('<br>') + '</p>');
        paragraph = [];
      }
    }

    lines.forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed) {
        flushParagraph();
        closeList();
        return;
      }
      var olm = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
      var ulm = trimmed.match(/^[-•*]\s+(.*)$/);
      if (olm) {
        flushParagraph();
        if (listType !== 'ol') { closeList(); html.push('<ol>'); listType = 'ol'; }
        html.push('<li>' + inlineMd(olm[2]) + '</li>');
        return;
      }
      if (ulm) {
        flushParagraph();
        if (listType !== 'ul') { closeList(); html.push('<ul>'); listType = 'ul'; }
        html.push('<li>' + inlineMd(ulm[1]) + '</li>');
        return;
      }
      if (/^#{1,4}\s+/.test(trimmed)) {
        flushParagraph();
        closeList();
        html.push('<p class="md-head">' + inlineMd(trimmed.replace(/^#{1,4}\s+/, '')) + '</p>');
        return;
      }
      if (trimmed.indexOf('> ') === 0) {
        flushParagraph();
        closeList();
        html.push('<blockquote>' + inlineMd(trimmed.slice(2)) + '</blockquote>');
        return;
      }
      paragraph.push(trimmed);
    });
    flushParagraph();
    closeList();
    return html.join('');
  }

  function plainText(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/^#{1,4}\s+/gm, '')
      .replace(/^[-•*]\s+/gm, '')
      .replace(/^\d+[.)]\s+/gm, '')
      .replace(/>\s?/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* ------------------------------------------------------------------ */
  /* 세션                                                                */
  /* ------------------------------------------------------------------ */
  function loadSessions() {
    var data = loadJSON(STORE.sessions, null);
    if (data && data.sessions && data.sessions.length) {
      state.sessions = data.sessions;
      state.currentId = data.currentSessionId || data.sessions[0].id;
      if (!findSession(state.currentId)) state.currentId = state.sessions[0].id;
    } else {
      state.sessions = [];
      createSession(true);
    }
  }

  function saveSessions() {
    clearTimeout(saveSessionsTimer);
    saveSessionsTimer = setTimeout(function () {
      state.sessions = state.sessions.slice(0, MAX_SESSIONS);
      saveJSON(STORE.sessions, { version: 1, sessions: state.sessions, currentSessionId: state.currentId });
    }, 150);
  }

  function findSession(id) {
    for (var i = 0; i < state.sessions.length; i++) if (state.sessions[i].id === id) return state.sessions[i];
    return null;
  }
  function currentSession() {
    var s = findSession(state.currentId);
    if (!s) {
      s = createSession(false);
    }
    return s;
  }
  function createSession(select) {
    var session = {
      id: uid(),
      title: '새 대화',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: []
    };
    state.sessions.unshift(session);
    if (select) state.currentId = session.id;
    saveSessions();
    return session;
  }
  function pushMessage(session, role, text, extra) {
    var msg = {
      id: uid(),
      role: role,
      text: text,
      ts: Date.now()
    };
    if (extra) Object.keys(extra).forEach(function (k) { msg[k] = extra[k]; });
    session.messages.push(msg);
    if (session.messages.length > MAX_MESSAGES) session.messages = session.messages.slice(-MAX_MESSAGES);
    session.updatedAt = Date.now();
    if (role === 'user' && (session.title === '새 대화' || !session.title)) {
      session.title = text.replace(/\s+/g, ' ').trim().slice(0, 34) || '새 대화';
    }
    saveSessions();
    return msg;
  }

  function seedGreeting(session) {
    if (session.messages.length) return;
    pushMessage(session, 'assistant', KB.greeting(settings.userName));
  }

  /* ------------------------------------------------------------------ */
  /* 렌더: 채팅                                                          */
  /* ------------------------------------------------------------------ */
  function renderChat(animate) {
    var chat = $('#chat');
    var session = currentSession();
    chat.innerHTML = '';
    if (!session.messages.length) seedGreeting(session);
    session.messages.forEach(function (msg) {
      chat.appendChild(buildMessageEl(msg, animate));
    });
    toggleQuickPrompts();
    scrollToBottom(true);
  }

  function buildMessageEl(msg, animate) {
    var wrap = document.createElement('article');
    wrap.className = 'msg ' + (msg.role === 'user' ? 'msg-user' : 'msg-bot');
    wrap.dataset.id = msg.id;

    if (msg.role === 'assistant') {
      var mark = document.createElement('div');
      mark.className = 'msg-mark';
      mark.setAttribute('aria-hidden', 'true');
      wrap.appendChild(mark);
    }

    var body = document.createElement('div');
    body.className = 'msg-body';

    var textEl = document.createElement('div');
    textEl.className = 'msg-text';
    textEl.innerHTML = formatMarkdown(msg.text || '');
    body.appendChild(textEl);

    var meta = document.createElement('div');
    meta.className = 'msg-meta';
    var time = document.createElement('time');
    time.textContent = fmtDate(msg.ts);
    meta.appendChild(time);

    if (msg.role === 'assistant') {
      var copyBtn = smallBtn('복사', 'copy', function () {
        copyText(msg.text);
      });
      meta.appendChild(copyBtn);
      if (Voice.supported()) {
        var speakBtn = smallBtn('듣기', 'wave', function () {
          if (state.speaking) { Voice.stop(); return; }
          Voice.speak(msg.text);
        });
        meta.appendChild(speakBtn);
      }
    }
    body.appendChild(meta);
    wrap.appendChild(body);

    if (animate) {
      wrap.classList.add('enter');
    }
    return wrap;
  }

  function smallBtn(label, icon, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'msg-action';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.innerHTML = iconSvg(icon) + '<span>' + label + '</span>';
    b.addEventListener('click', onClick);
    return b;
  }

  function iconSvg(name) {
    var paths = {
      copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
      wave: '<path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/>',
      trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>',
      check: '<path d="M5 13l4 4L19 7"/>',
      play: '<path d="M8 5v14l11-7z"/>',
      stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>'
    };
    return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + (paths[name] || '') + '</svg>';
  }

  function toggleQuickPrompts() {
    var session = currentSession();
    var quick = $('#quickPrompts');
    if (!quick) return;
    var atStart = session.messages.filter(function (m) { return m.role === 'user'; }).length === 0;
    quick.hidden = !atStart;
  }

  function scrollToBottom(force) {
    var chat = $('#chat');
    var nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 140;
    if (force || nearBottom) {
      requestAnimationFrame(function () { chat.scrollTop = chat.scrollHeight; });
    }
  }

  function copyText(text) {
    var plain = plainText(text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(plain).then(function () { toast('복사했어요.'); }, function () { toast('복사하지 못했어요.'); });
    } else {
      var ta = document.createElement('textarea');
      ta.value = plain;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('복사했어요.'); } catch (e) { toast('복사하지 못했어요.'); }
      ta.remove();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 상태 표시                                                           */
  /* ------------------------------------------------------------------ */
  function setOrbState(next) {
    if (orb) orb.setState(next);
    var status = $('#statusText');
    if (status) {
      var labels = { idle: '대기 중', listening: '듣고 있어요', thinking: '생각하는 중', speaking: '말하는 중' };
      status.textContent = labels[next] || '대기 중';
    }
    document.body.dataset.orb = next;
  }

  function updateModeNote() {
    var note = $('#modeNote');
    var hint = $('#hintMode');
    if (!note) return;
    var text;
    if (isDemoMode()) {
      text = settings.apiKey ? '데모 모드 · 설정에서 실제 Gemini 연결로 바꿀 수 있어요.' : '데모 모드 · API 키를 넣으면 실제 Gemini와 대화합니다.';
    } else {
      text = activeModel() + '와 연결되어 있어요.';
    }
    note.textContent = text;
    if (hint) hint.textContent = isDemoMode() ? '데모' : activeModel();
  }

  /* ------------------------------------------------------------------ */
  /* 메시지 전송                                                         */
  /* ------------------------------------------------------------------ */
  function autosize() {
    var input = $('#input');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 168) + 'px';
  }

  function sendMessage(rawText, options) {
    options = options || {};
    var text = String(rawText || '').trim();
    if (!text || state.sending) return;
    var session = currentSession();

    stopListening();
    Voice.stop();

    pushMessage(session, 'user', text);
    var userEl = buildMessageEl(session.messages[session.messages.length - 1], true);
    $('#chat').appendChild(userEl);
    toggleQuickPrompts();
    scrollToBottom(true);

    var input = $('#input');
    input.value = '';
    autosize();
    startGeneration(text, session, options);
  }

  function startGeneration(userText, session, options) {
    state.sending = true;
    var genId = ++state.gen;
    setOrbState('thinking');
    updateSendButton(true);

    var mode = KB.detectMode(userText);
    var chunks = KB.search(userText, { mode: mode, limit: 4 });
    var context = KB.buildContext(userText, { mode: mode, chunks: chunks });
    var system = KB.buildSystemPrompt({
      userName: settings.userName,
      dateStr: todayLabel(),
      mode: mode,
      tasks: activeTasks(),
      context: context
    });

    var history = session.messages.map(function (m) {
      return { role: m.role === 'assistant' ? 'assistant' : 'user', text: m.text };
    });

    var botMsg = pushMessage(session, 'assistant', '', { mode: mode, pending: true });
    var el = buildMessageEl(botMsg, true);
    var textEl = $('.msg-text', el);
    textEl.innerHTML = '<span class="typing" aria-label="생각하는 중"><i></i><i></i><i></i></span>';
    $('#chat').appendChild(el);
    scrollToBottom(true);

    var started = false;
    var buffer = '';
    var rafPending = false;

    function paint() {
      rafPending = false;
      if (state.gen !== genId) return;
      textEl.innerHTML = formatMarkdown(buffer);
      scrollToBottom(false);
    }
    function onToken(piece) {
      if (state.gen !== genId) return;
      if (!started) {
        started = true;
        el.classList.add('streaming');
        textEl.innerHTML = '';
      }
      buffer += piece;
      if (!rafPending) {
        rafPending = true;
        requestAnimationFrame(paint);
      }
    }

    state.cancelGeneration = function () {
      if (el.parentNode) el.remove();
      var idx = session.messages.indexOf(botMsg);
      if (idx !== -1) session.messages.splice(idx, 1);
      saveSessions();
      state.cancelGeneration = null;
    };

    function finish(finalText, meta) {
      if (state.gen !== genId) return;
      state.cancelGeneration = null;
      buffer = finalText;
      textEl.innerHTML = formatMarkdown(finalText);
      botMsg.text = finalText;
      botMsg.pending = false;
      if (meta && meta.model) botMsg.model = meta.model;
      botMsg.ts = Date.now();
      el.classList.remove('streaming');
      el.classList.add('enter');
      // 메타 영역(복사/듣기) 다시 구성
      var oldMeta = $('.msg-meta', el);
      if (oldMeta) oldMeta.remove();
      var metaEl = document.createElement('div');
      metaEl.className = 'msg-meta';
      var time = document.createElement('time');
      time.textContent = fmtDate(botMsg.ts);
      metaEl.appendChild(time);
      var copyBtn = smallBtn('복사', 'copy', function () { copyText(botMsg.text); });
      metaEl.appendChild(copyBtn);
      if (Voice.supported()) {
        metaEl.appendChild(smallBtn('듣기', 'wave', function () {
          if (state.speaking) { Voice.stop(); return; }
          Voice.speak(botMsg.text);
        }));
      }
      var bodyEl = $('.msg-body', el);
      if (bodyEl) bodyEl.appendChild(metaEl);
      saveSessions();
      state.sending = false;
      updateSendButton(false);
      setOrbState('idle');
      scrollToBottom(false);

      if (settings.voiceOn) Voice.speak(botMsg.text);
    }

    function fail(err) {
      if (state.gen !== genId) return;
      state.cancelGeneration = null;
      state.sending = false;
      updateSendButton(false);
      setOrbState('idle');
      botMsg.pending = false;
      botMsg.text = '';
      if (el.parentNode) el.remove();
      var idx = session.messages.indexOf(botMsg);
      if (idx !== -1) session.messages.splice(idx, 1);
      saveSessions();
      showErrorNote(err, userText);
    }

    var controller = window.AbortController ? new AbortController() : null;
    state.abort = controller;

    if (isDemoMode()) {
      var result = Demo.reply(userText, { userName: settings.userName, tasks: activeTasks(), forceTasks: !!options.forceTasks, mode: mode });
      var demoSignal = { aborted: false };
      state.demoSignal = demoSignal;
      setTimeout(function () {
        if (state.gen !== genId) return;
        Demo.streamReply(result.text, onToken, demoSignal).then(function () {
          if (state.gen !== genId) return;
          finish(result.text, { model: '데모' });
        }).catch(fail);
      }, 420 + Math.random() * 320);
      return;
    }

    Gemini.send({
      apiKey: settings.apiKey,
      model: activeModel(),
      system: system,
      messages: history,
      onToken: onToken,
      signal: controller ? controller.signal : null
    }).then(function (res) {
      var finalText = res.text.trim();
      if (KB.detectMode(userText) === 'safety' && finalText.indexOf('109') === -1) {
        finalText += '\n\n자살예방상담 **109**, 정신건강 위기상담 **1577-0199**에 연락하실 수 있어요.';
      }
      finish(finalText, { model: res.model });
      if (res.modelMissing && res.model && res.requested && res.model !== res.requested) {
        if (settings.model === res.requested) {
          settings.model = res.model;
          settings.customModel = '';
          persistSettings();
          updateModeNote();
          toast('쓸 수 없는 모델이라 ' + res.model + '(으)로 답했어요. 설정의 모델도 바꿔 두었어요.');
        } else {
          toast('요청한 모델 대신 ' + res.model + '로 답했어요.');
        }
      } else if (res.fallback) {
        toast('요청한 모델 대신 ' + res.model + '로 답했어요.');
      }
      if (res.partial) toast('응답이 중간에 끊겼어요. 다시 시도해 주세요.');
    }).catch(function (err) {
      if (err && err.code === 'aborted') { fail({ code: 'aborted', message: '응답을 멈췄어요.' }); return; }
      fail(err || { code: 'unknown', message: '알 수 없는 오류가 났어요.' });
    });
  }

  function showErrorNote(err, userText) {
    var chat = $('#chat');
    var note = document.createElement('div');
    note.className = 'system-note';
    var title = document.createElement('p');
    title.className = 'system-note-title';
    title.textContent = err.message || '요청이 실패했어요.';
    note.appendChild(title);

    var actions = document.createElement('div');
    actions.className = 'system-note-actions';

    var retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn small';
    retry.textContent = '다시 시도';
    retry.addEventListener('click', function () {
      note.remove();
      var session = currentSession();
      // 마지막 사용자 메시지를 다시 보내지 않고, 같은 맥락으로 재생성합니다.
      var lastUser = userText;
      if (lastUser && !state.sending) {
        startGeneration(lastUser, session, {});
      }
    });
    actions.appendChild(retry);

    var cfg = document.createElement('button');
    cfg.type = 'button';
    cfg.className = 'btn small ghost';
    cfg.textContent = '설정 열기';
    cfg.addEventListener('click', function () { openSettings(); });
    actions.appendChild(cfg);

    if (!isDemoMode() && err.code !== 'aborted') {
      var demo = document.createElement('button');
      demo.type = 'button';
      demo.className = 'btn small ghost';
      demo.textContent = '데모로 이어가기';
      demo.addEventListener('click', function () {
        settings.demoMode = true;
        persistSettings();
        updateModeNote();
        updateVoiceButtons();
        note.remove();
        toast('데모 모드로 바꿨어요.');
        if (userText) sendMessage(userText);
      });
      actions.appendChild(demo);
    }

    note.appendChild(actions);
    chat.appendChild(note);
    scrollToBottom(true);
  }

  function updateSendButton(busy) {
    var btn = $('#btnSend');
    if (!btn) return;
    // 답을 만드는 중에도 버튼은 늘 눌러야 합니다 — 누르면 ■로 응답을 멈춥니다.
    btn.disabled = false;
    btn.classList.toggle('busy', !!busy);
    btn.setAttribute('aria-label', busy ? '응답 멈추기' : '보내기');
    btn.innerHTML = busy
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>';
  }

  function stopGeneration() {
    state.gen += 1;
    if (state.abort) {
      try { state.abort.abort(); } catch (e) {}
    }
    if (state.demoSignal) { state.demoSignal.aborted = true; state.demoSignal = null; }
    if (state.cancelGeneration) {
      try { state.cancelGeneration(); } catch (e) {}
      state.cancelGeneration = null;
    }
    state.sending = false;
    updateSendButton(false);
    setOrbState('idle');
    toast('응답을 멈췄어요.');
  }

  /* ------------------------------------------------------------------ */
  /* 음성 출력 (TTS)                                                     */
  /* ------------------------------------------------------------------ */
  var Voice = (function () {
    var synth = window.speechSynthesis;
    var queue = [];
    var timers = [];
    var currentUtterance = null;

    function supported() { return !!synth && typeof window.SpeechSynthesisUtterance === 'function'; }

    function refreshVoices() {
      if (!supported()) return;
      voiceVoices = synth.getVoices() || [];
      populateVoiceSelect();
    }

    function isKorean(v) { return /ko(-|_)?KR/i.test(v.lang || '') || /korean|한국/i.test(v.name || ''); }

    function score(v) {
      var s = 0;
      var n = (v.name || '').toLowerCase();
      if (isKorean(v)) s += 100;
      if (settings.voiceName && v.name === settings.voiceName) s += 500;
      ['yuna', 'heami', 'sora', 'sunhi', 'google'].forEach(function (k, i) { if (n.indexOf(k) !== -1) s += 40 - i * 3; });
      if (/female|여성/.test(n)) s += 12;
      if (v.localService) s += 2;
      return s;
    }

    function pickVoice() {
      if (!voiceVoices.length) return null;
      if (settings.voiceName) {
        for (var i = 0; i < voiceVoices.length; i++) if (voiceVoices[i].name === settings.voiceName) return voiceVoices[i];
      }
      var best = null;
      var bestScore = -1;
      voiceVoices.forEach(function (v) {
        var s = score(v);
        if (s > bestScore) { bestScore = s; best = v; }
      });
      return best && isKorean(best) ? best : best;
    }

    function splitSentences(text) {
      var clean = plainText(text);
      if (!clean) return [];
      var parts = clean.match(/[^.!?。！？\n]+[.!?。！？]?/g) || [clean];
      var out = [];
      var buf = '';
      parts.forEach(function (p) {
        var s = p.trim();
        if (!s) return;
        if ((buf + ' ' + s).length > 110 && buf) { out.push(buf.trim()); buf = s; }
        else buf = buf ? buf + ' ' + s : s;
      });
      if (buf.trim()) out.push(buf.trim());
      return out.slice(0, 14);
    }

    function clearTimers() {
      timers.forEach(function (t) { clearTimeout(t); });
      timers = [];
    }

    function finish() {
      state.speaking = false;
      setOrbState('idle');
      updateSpeakIndicators(false);
    }

    function speakOne(sentence, isLast) {
      var u = new SpeechSynthesisUtterance(sentence);
      currentUtterance = u;
      var v = pickVoice();
      if (v) u.voice = v;
      u.lang = (v && v.lang) || 'ko-KR';
      u.rate = Number(settings.rate) || 0.96;
      u.pitch = Number(settings.pitch) || 0.95;
      u.volume = 1;
      u.onstart = function () {
        state.speaking = true;
        setOrbState('speaking');
        updateSpeakIndicators(true);
      };
      u.onboundary = function (ev) {
        var level = 0.25 + Math.random() * 0.55;
        if (ev && ev.charLength) level = Math.min(0.95, 0.2 + ev.charLength / 18);
        if (orb) orb.setLevel(level);
      };
      u.onend = function () {
        if (isLast) { finish(); return; }
        var t = setTimeout(function () {
          if (!state.speaking) return;
          var next = queue.shift();
          if (next) speakOne(next.text, next.isLast);
          else finish();
        }, 520);
        timers.push(t);
      };
      u.onerror = function () { finish(); };
      synth.speak(u);
      if (synth.paused) synth.resume();
    }

    function speak(text) {
      if (!supported()) return;
      if (state.listening) stopListening();
      synth.cancel();
      clearTimers();
      queue = [];
      var sentences = splitSentences(text);
      if (!sentences.length) return;
      state.speaking = true;
      setOrbState('speaking');
      updateSpeakIndicators(true);
      sentences.forEach(function (s, i) {
        queue.push({ text: s, isLast: i === sentences.length - 1 });
      });
      var first = queue.shift();
      speakOne(first.text, first.isLast);
    }

    function stop() {
      if (!supported()) return;
      clearTimers();
      queue = [];
      try { synth.cancel(); } catch (e) {}
      currentUtterance = null;
      state.speaking = false;
      if (!state.listening) setOrbState('idle');
      updateSpeakIndicators(false);
    }

    function populateVoiceSelect() {
      var sel = $('#setVoice');
      if (!sel) return;
      var ko = voiceVoices.filter(isKorean);
      var list = ko.length ? ko : voiceVoices;
      var current = settings.voiceName;
      sel.innerHTML = '';
      var auto = document.createElement('option');
      auto.value = '';
      auto.textContent = ko.length ? '자동 (차분한 한국어 여성 우선)' : '자동 (사용 가능한 음성)';
      sel.appendChild(auto);
      list.forEach(function (v) {
        var o = document.createElement('option');
        o.value = v.name;
        o.textContent = v.name + ' · ' + (v.lang || '');
        sel.appendChild(o);
      });
      sel.value = current;
    }

    if (supported()) {
      refreshVoices();
      if (typeof synth.onvoiceschanged !== 'undefined') {
        synth.onvoiceschanged = refreshVoices;
      }
      setTimeout(refreshVoices, 600);
      setTimeout(refreshVoices, 1800);
    }

    return {
      supported: supported,
      speak: speak,
      stop: stop,
      refreshVoices: refreshVoices,
      getVoices: function () { return voiceVoices; }
    };
  })();

  function updateSpeakIndicators(on) {
    document.body.classList.toggle('is-speaking', !!on);
    var btn = $('#btnVoice');
    if (btn) btn.classList.toggle('active', !!on && settings.voiceOn);
  }

  function updateVoiceButtons() {
    var btn = $('#btnVoice');
    if (!btn) return;
    btn.setAttribute('aria-pressed', settings.voiceOn ? 'true' : 'false');
    btn.classList.toggle('off', !settings.voiceOn);
    btn.innerHTML = settings.voiceOn
      ? '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4h3l4 3.5v-11L7 10H4z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path d="M18 7a7.2 7.2 0 0 1 0 10"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4h3l4 3.5v-11L7 10H4z"/><path d="M16 9l5 6M21 9l-5 6"/></svg>';
    btn.setAttribute('aria-label', settings.voiceOn ? '음성 끄기' : '음성 켜기');
    btn.title = settings.voiceOn ? '음성 끄기' : '음성 켜기';
  }

  /* ------------------------------------------------------------------ */
  /* 음성 입력 (STT)                                                     */
  /* ------------------------------------------------------------------ */
  function initRecognition() {
    var Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) {
      var mic = $('#btnMic');
      if (mic) {
        mic.disabled = true;
        mic.title = '이 브라우저는 음성 인식을 지원하지 않아요.';
        mic.setAttribute('aria-label', '음성 인식을 지원하지 않음');
      }
      return;
    }
    recognition = new Rec();
    recognition.lang = 'ko-KR';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = function () {
      state.listening = true;
      setOrbState('listening');
      $('#btnMic').classList.add('listening');
      $('#btnMic').setAttribute('aria-pressed', 'true');
    };
    recognition.onresult = function (ev) {
      var text = '';
      for (var i = ev.resultIndex; i < ev.results.length; i++) {
        text += ev.results[i][0].transcript;
      }
      var input = $('#input');
      input.value = text.trim();
      autosize();
    };
    recognition.onerror = function (ev) {
      state.listening = false;
      $('#btnMic').classList.remove('listening');
      $('#btnMic').setAttribute('aria-pressed', 'false');
      setOrbState('idle');
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        toast('마이크 권한이 필요해요. 브라우저 설정에서 허용해 주세요.');
      } else if (ev.error === 'no-speech') {
        toast('소리가 들리지 않았어요. 다시 말씀해 주세요.');
      } else if (ev.error !== 'aborted') {
        toast('음성 인식이 잠깐 멈췄어요.');
      }
    };
    recognition.onend = function () {
      state.listening = false;
      $('#btnMic').classList.remove('listening');
      $('#btnMic').setAttribute('aria-pressed', 'false');
      if (!state.speaking) setOrbState('idle');
      var input = $('#input');
      if (input && input.value.trim()) input.focus();
    };
  }

  function toggleListening() {
    if (!recognition) {
      toast('이 브라우저는 음성 인식을 지원하지 않아요.');
      return;
    }
    if (state.listening) { stopListening(); return; }
    if (state.speaking) Voice.stop();
    try { recognition.start(); }
    catch (e) { toast('음성 인식을 시작하지 못했어요.'); }
  }

  function stopListening() {
    if (recognition && state.listening) {
      try { recognition.stop(); } catch (e) {}
    }
    state.listening = false;
  }

  /* ------------------------------------------------------------------ */
  /* 할 일                                                               */
  /* ------------------------------------------------------------------ */
  function loadTasks() {
    var raw = loadJSON(STORE.tasks, []);
    state.tasks = Array.isArray(raw) ? raw : [];
  }
  function saveTasks() { saveJSON(STORE.tasks, state.tasks); }
  function activeTasks() {
    return state.tasks.filter(function (t) { return !t.done; });
  }

  function renderTasks() {
    var list = $('#taskList');
    var summary = $('#taskSummary');
    if (!list) return;
    var active = state.tasks.filter(function (t) { return !t.done; });
    var done = state.tasks.filter(function (t) { return t.done; });
    summary.textContent = active.length
      ? active.length + '개 남음 · 완료 ' + done.length + '개'
      : '아직 비어 있어요. 오늘 할 한 가지만 적어 보세요.';

    list.innerHTML = '';
    var groups = [
      { key: 'now', label: '오늘' },
      { key: 'week', label: '이번 주' },
      { key: 'later', label: '언젠가' }
    ];
    groups.forEach(function (g) {
      var items = active.filter(function (t) { return (t.priority || 'later') === g.key; });
      if (!items.length) return;
      var groupEl = document.createElement('li');
      groupEl.className = 'task-group-label';
      groupEl.textContent = g.label;
      list.appendChild(groupEl);
      items.forEach(function (t) { list.appendChild(taskEl(t)); });
    });
    if (done.length) {
      var doneLabel = document.createElement('li');
      doneLabel.className = 'task-group-label done-label';
      doneLabel.textContent = '완료';
      list.appendChild(doneLabel);
      done.slice(0, 8).forEach(function (t) { list.appendChild(taskEl(t)); });
    }
    if (!state.tasks.length) {
      var empty = document.createElement('li');
      empty.className = 'task-empty';
      empty.textContent = '예: "이번 주 보고서에서 지울 항목 하나 찾기"';
      list.appendChild(empty);
    }
  }

  function taskEl(t) {
    var li = document.createElement('li');
    li.className = 'task' + (t.done ? ' done' : '');
    li.dataset.id = t.id;

    var check = document.createElement('button');
    check.type = 'button';
    check.className = 'task-check';
    check.setAttribute('aria-label', t.done ? '완료 취소' : '완료 표시');
    check.setAttribute('aria-pressed', t.done ? 'true' : 'false');
    check.innerHTML = t.done ? iconSvg('check') : '';
    check.addEventListener('click', function () {
      t.done = !t.done;
      t.doneAt = t.done ? Date.now() : null;
      saveTasks();
      renderTasks();
    });
    li.appendChild(check);

    var main = document.createElement('div');
    main.className = 'task-main';
    var title = document.createElement('p');
    title.className = 'task-title';
    title.textContent = t.title;
    main.appendChild(title);
    if (t.note) {
      var note = document.createElement('p');
      note.className = 'task-note';
      note.textContent = t.note;
      main.appendChild(note);
    }
    li.appendChild(main);

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'task-del';
    del.setAttribute('aria-label', '삭제');
    del.innerHTML = iconSvg('trash');
    del.addEventListener('click', function () {
      var idx = state.tasks.indexOf(t);
      if (idx !== -1) state.tasks.splice(idx, 1);
      saveTasks();
      renderTasks();
    });
    li.appendChild(del);
    return li;
  }

  function addTask(ev) {
    ev.preventDefault();
    var titleEl = $('#taskTitle');
    var noteEl = $('#taskNote');
    var priorityEl = $('#taskPriority');
    var title = titleEl.value.trim();
    if (!title) return;
    state.tasks.unshift({
      id: uid(),
      title: title,
      note: noteEl.value.trim(),
      priority: priorityEl.value,
      done: false,
      createdAt: Date.now()
    });
    saveTasks();
    titleEl.value = '';
    noteEl.value = '';
    titleEl.focus();
    renderTasks();
    toast('추가했어요.');
  }

  function reviewTasks() {
    if (!activeTasks().length) {
      toast('먼저 할 일을 하나 적어 주세요.');
      return;
    }
    closeDrawer();
    sendMessage('내 할 일 목록을 5단계 알고리즘과 제1원리로 검토해 주세요. 오늘 할 한 가지와 하지 않을 것 한 가지를 정해 주세요.', { forceTasks: true });
  }

  /* ------------------------------------------------------------------ */
  /* 드로어                                                              */
  /* ------------------------------------------------------------------ */
  function openDrawer(tab) {
    var drawer = $('#drawer');
    var scrim = $('#scrim');
    scrim.hidden = false;
    requestAnimationFrame(function () { scrim.classList.add('show'); });
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    $('#btnDrawer').setAttribute('aria-expanded', 'true');
    document.body.classList.add('drawer-open');
    if (tab) switchTab(tab);
    renderTasks();
    renderSessions();
    var focusTarget = tab === 'history' ? $('#sessionList button') : $('#taskTitle');
    if (focusTarget) setTimeout(function () { focusTarget.focus(); }, 240);
  }

  function closeDrawer() {
    var drawer = $('#drawer');
    var scrim = $('#scrim');
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    $('#btnDrawer').setAttribute('aria-expanded', 'false');
    scrim.classList.remove('show');
    document.body.classList.remove('drawer-open');
    setTimeout(function () { scrim.hidden = true; }, 220);
  }

  function switchTab(tab) {
    $$('.tab').forEach(function (b) {
      var on = b.dataset.tab === tab;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.classList.toggle('active', on);
    });
    $('#tab-tasks').hidden = tab !== 'tasks';
    $('#tab-history').hidden = tab !== 'history';
    if (tab === 'history') renderSessions();
  }

  function renderSessions() {
    var list = $('#sessionList');
    if (!list) return;
    list.innerHTML = '';
    if (!state.sessions.length) {
      list.innerHTML = '<li class="task-empty">아직 대화 기록이 없어요.</li>';
      return;
    }
    state.sessions.slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); }).forEach(function (s) {
      var li = document.createElement('li');
      li.className = 'session' + (s.id === state.currentId ? ' active' : '');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'session-btn';
      var title = document.createElement('span');
      title.className = 'session-title';
      title.textContent = s.title || '새 대화';
      var meta = document.createElement('span');
      meta.className = 'session-meta';
      var count = s.messages.filter(function (m) { return m.role === 'user'; }).length;
      meta.textContent = fmtDate(s.updatedAt || s.createdAt) + ' · ' + count + '개 질문';
      btn.appendChild(title);
      btn.appendChild(meta);
      btn.addEventListener('click', function () {
        switchSession(s.id);
      });
      li.appendChild(btn);

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'session-del';
      del.setAttribute('aria-label', '이 대화 삭제');
      del.innerHTML = iconSvg('trash');
      del.addEventListener('click', function (ev) {
        ev.stopPropagation();
        deleteSession(s.id);
      });
      li.appendChild(del);
      list.appendChild(li);
    });
  }

  function switchSession(id) {
    state.currentId = id;
    saveSessions();
    renderChat(true);
    renderSessions();
    closeDrawer();
  }

  function deleteSession(id) {
    var idx = -1;
    for (var i = 0; i < state.sessions.length; i++) if (state.sessions[i].id === id) idx = i;
    if (idx === -1) return;
    if (!confirm('이 대화를 삭제할까요? 되돌릴 수 없어요.')) return;
    state.sessions.splice(idx, 1);
    if (state.currentId === id) {
      if (state.sessions.length) state.currentId = state.sessions[0].id;
      else createSession(true);
    }
    saveSessions();
    renderChat(true);
    renderSessions();
    toast('삭제했어요.');
  }

  function newConversation() {
    var empty = state.sessions.filter(function (s) { return s.messages.length <= 1; })[0];
    var session = empty || createSession(true);
    state.currentId = session.id;
    seedGreeting(session);
    saveSessions();
    renderChat(true);
    closeDrawer();
    toast('새 대화를 시작했어요.');
  }

  /* ------------------------------------------------------------------ */
  /* 내보내기 / 삭제                                                     */
  /* ------------------------------------------------------------------ */
  function exportHistory() {
    if (!state.sessions.length) { toast('내보낼 대화가 없어요.'); return; }
    var lines = [];
    lines.push('# 매트릭(Metric) 대화 기록');
    lines.push('');
    lines.push('내보낸 시각: ' + fmtDate(Date.now()));
    lines.push('');
    state.sessions.slice().sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); }).forEach(function (s) {
      lines.push('---');
      lines.push('');
      lines.push('## ' + (s.title || '새 대화'));
      lines.push('*' + fmtDate(s.createdAt) + ' · ' + s.messages.length + '개 메시지*');
      lines.push('');
      s.messages.forEach(function (m) {
        lines.push('**' + (m.role === 'user' ? '나' : '매트릭') + '** (' + fmtDate(m.ts) + ')');
        lines.push('');
        lines.push(m.text);
        lines.push('');
      });
    });
    var blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var d = new Date();
    a.href = url;
    a.download = 'metric-conversations-' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    toast('대화 기록을 내보냈어요.');
  }

  function clearHistory() {
    if (!confirm('모든 대화 기록을 지울까요? 되돌릴 수 없어요.')) return;
    state.sessions = [];
    createSession(true);
    seedGreeting(currentSession());
    saveSessions();
    renderChat(true);
    renderSessions();
    toast('대화 기록을 지웠어요.');
  }

  function clearAllData() {
    if (!confirm('대화·할 일·설정·API 키를 모두 지울까요? 되돌릴 수 없어요.')) return;
    try {
      Object.keys(STORE).forEach(function (k) { localStorage.removeItem(STORE[k]); });
      localStorage.removeItem('metric.models.v1');
    } catch (e) {}
    settings = merge(DEFAULTS, {});
    state.sessions = [];
    state.tasks = [];
    loadTasks();
    createSession(true);
    seedGreeting(currentSession());
    renderChat(true);
    renderTasks();
    updateModeNote();
    updateVoiceButtons();
    openOnboarding();
    toast('모든 데이터를 지웠어요.');
  }

  /* ------------------------------------------------------------------ */
  /* 설정                                                                */
  /* ------------------------------------------------------------------ */
  function persistSettings() {
    saveJSON(STORE.settings, settings);
  }

  // 설정의 모델 목록: 계정에서 실제로 쓸 수 있는 모델이 우선입니다.
  function populateModelSelect(liveModels) {
    var sel = $('#setModel');
    if (!sel) return;
    var live = !!(liveModels && liveModels.length);
    var models = live ? liveModels.slice() : Gemini.getCachedModels(settings.apiKey);
    if (!models.length) models = Gemini.MODEL_PRESETS.slice();

    // 예전 flash(gemini-2.5-flash)가 잡혀 있으면 지금 쓸 수 있는 더 새로운 flash로 올립니다.
    if (live && settings.model !== 'custom') {
      var upgraded = Gemini.upgradeModel(settings.model, models);
      if (upgraded && upgraded !== settings.model) {
        settings.model = upgraded;
        settings.customModel = '';
        persistSettings();
        updateModeNote();
      }
    }

    if (settings.model !== 'custom' && models.indexOf(settings.model) === -1) {
      if (live) {
        // 저장된 모델을 지금은 쓸 수 없어요: 쓸 수 있는 가장 좋은 모델로 맞춥니다.
        settings.model = models[0];
        settings.customModel = '';
      } else {
        // 목록을 아직 못 받았으면 이름을 잃지 않게 직접 입력으로 옴깁니다.
        settings.customModel = settings.model;
        settings.model = 'custom';
      }
      persistSettings();
      updateModeNote();
    }

    sel.innerHTML = '';
    models.forEach(function (m) {
      var o = document.createElement('option');
      o.value = m;
      o.textContent = m;
      sel.appendChild(o);
    });
    var custom = document.createElement('option');
    custom.value = 'custom';
    custom.textContent = '직접 입력';
    sel.appendChild(custom);
    sel.value = settings.model;
    if (sel.value !== settings.model) sel.value = 'custom';
    $('#customModelWrap').hidden = settings.model !== 'custom';
    $('#setCustomModel').value = settings.customModel || '';
  }

  function refreshModelList() {
    var key = (settings.apiKey || '').trim();
    if (!key) return Promise.resolve(null);
    return Gemini.refreshModels(key).then(function (res) {
      if (res && res.ok && res.models && res.models.length) {
        populateModelSelect(res.models);
        updateModeNote();
      }
      return res;
    });
  }

  function openSettings() {
    var dlg = $('#settings');
    $('#setName').value = firstName(settings.userName);
    $('#setKey').value = settings.apiKey || '';
    $('#keyStatus').textContent = settings.apiKey ? '키가 저장되어 있어요. (이 브라우저에만)' : '아직 키가 없어요. 데모 모드로 동작합니다.';
    $('#keyStatus').className = 'field-note ' + (settings.apiKey ? 'ok' : '');
    populateModelSelect();
    $('#setVoice').value = settings.voiceName || '';
    $('#setVoiceOn').checked = !!settings.voiceOn;
    $('#setStatic').checked = !!settings.staticMode;
    $('#setDemoMode').checked = !!settings.demoMode;
    $('#setRate').value = settings.rate;
    $('#setPitch').value = settings.pitch;
    $('#rateVal').textContent = Number(settings.rate).toFixed(2);
    $('#pitchVal').textContent = Number(settings.pitch).toFixed(2);
    $('#aboutVersion').textContent = 'v' + APP_VERSION + ' · 지식 기준 2026.12';
    Voice.refreshVoices();
    if (!dlg.open) dlg.showModal();
    // 열 때마다 계정의 모델 목록을 조용히 새로 받아 맞춥니다.
    refreshModelList();
  }

  function closeSettings() {
    var dlg = $('#settings');
    if (dlg.open) dlg.close();
  }

  function saveProfileFromSettings() {
    var name = $('#setName').value.trim();
    settings.userName = name ? name + '님' : '규봉님';
    persistSettings();
  }

  function verifyKey() {
    var key = $('#setKey').value.trim();
    var status = $('#keyStatus');
    if (!key) {
      status.textContent = '먼저 API 키를 붙여 넣어 주세요.';
      status.className = 'field-note warn';
      return;
    }
    status.textContent = '확인하는 중…';
    status.className = 'field-note';
    Gemini.verifyKey(key).then(function (res) {
      if (res.ok) {
        settings.apiKey = key;
        settings.demoMode = false;
        $('#setDemoMode').checked = false;
        var before = settings.model;
        if (res.models && res.models.length) populateModelSelect(res.models);
        persistSettings();
        var note = '키가 작동해요. 사용 가능한 모델 ' + res.count + '개를 확인했어요.';
        if (settings.model !== before && settings.model !== 'custom') note += ' 모델은 ' + settings.model + '(으)로 맞췄어요.';
        status.textContent = note;
        status.className = 'field-note ok';
        updateModeNote();
      } else {
        status.textContent = res.message || '키를 확인하지 못했어요.';
        status.className = 'field-note warn';
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 온보딩                                                              */
  /* ------------------------------------------------------------------ */
  var obStep = 1;

  function openOnboarding() {
    var dlg = $('#onboarding');
    $('#obName').value = firstName(settings.userName);
    $('#obKey').value = settings.apiKey || '';
    $('#obStatus').textContent = '';
    $('#obStatus').className = 'field-note';
    showObStep(1);
    if (!dlg.open) dlg.showModal();
  }

  function showObStep(n) {
    obStep = n;
    [1, 2, 3].forEach(function (i) {
      var s = $('#obStep' + i);
      if (s) s.hidden = i !== n;
      var dot = $('.ob-dot[data-step="' + i + '"]');
      if (dot) dot.classList.toggle('active', i === n);
    });
    if (n === 1 && $('#obName')) {
      setTimeout(function () { $('#obName').focus(); }, 120);
    }
  }

  function finishOnboarding(useKey) {
    var name = $('#obName').value.trim();
    settings.userName = name ? name + '님' : '규봉님';
    if (useKey) {
      var key = $('#obKey').value.trim();
      settings.apiKey = key;
      settings.demoMode = !key;
      if (!key) $('#obStatus').textContent = '키가 없어 데모 모드로 시작합니다. 나중에 설정에서 넣을 수 있어요.';
    } else {
      settings.demoMode = true;
    }
    persistSettings();
    saveJSON(STORE.onboarded, true);
    updateModeNote();
    updateVoiceButtons();
    if (settings.apiKey && !settings.demoMode) refreshModelList();
    var dlg = $('#onboarding');
    if (dlg.open) dlg.close();
    var session = currentSession();
    if (session.messages.length <= 1) {
      session.messages = [];
      seedGreeting(session);
      renderChat(true);
    }
    toast(settings.demoMode ? '데모 모드로 시작합니다.' : 'Gemini와 연결했어요.');
  }

  /* ------------------------------------------------------------------ */
  /* 초기화                                                              */
  /* ------------------------------------------------------------------ */
  function bindEvents() {
    $('#composer').addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (state.sending) {
        stopGeneration();
        return;
      }
      sendMessage($('#input').value);
    });

    var input = $('#input');
    input.addEventListener('input', autosize);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        if (!state.sending) sendMessage(input.value);
      }
    });

    $('#btnSend').addEventListener('click', function (ev) {
      if (state.sending) {
        ev.preventDefault();
        stopGeneration();
      }
    });

    $('#btnMic').addEventListener('click', toggleListening);

    $('#btnVoice').addEventListener('click', function () {
      settings.voiceOn = !settings.voiceOn;
      persistSettings();
      updateVoiceButtons();
      if (!settings.voiceOn) Voice.stop();
      toast(settings.voiceOn ? '음성을 켰어요.' : '음성을 껐어요.');
    });

    $('#btnNew').addEventListener('click', newConversation);
    $('#hintMode').addEventListener('click', openSettings);
    $('#btnDrawer').addEventListener('click', function () { openDrawer('tasks'); });
    $('#btnDrawerClose').addEventListener('click', closeDrawer);
    $('#scrim').addEventListener('click', closeDrawer);
    $('#btnSettings').addEventListener('click', openSettings);

    $$('.tab').forEach(function (b) {
      b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    });

    $('#taskForm').addEventListener('submit', addTask);
    $('#btnReviewTasks').addEventListener('click', reviewTasks);
    $('#btnExport').addEventListener('click', exportHistory);
    $('#btnClearHistory').addEventListener('click', clearHistory);

    $$('.quick-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        sendMessage(chip.dataset.prompt || chip.textContent);
      });
    });

    // 설정
    $('#setName').addEventListener('change', saveProfileFromSettings);
    $('#setKey').addEventListener('change', function () {
      settings.apiKey = $('#setKey').value.trim();
      if (settings.apiKey) settings.demoMode = false;
      persistSettings();
      updateModeNote();
      $('#keyStatus').textContent = settings.apiKey ? '키를 저장했어요. (이 브라우저에만)' : '키를 비웠어요. 데모 모드로 동작합니다.';
      $('#keyStatus').className = 'field-note ' + (settings.apiKey ? 'ok' : '');
    });
    $('#btnVerifyKey').addEventListener('click', verifyKey);
    $('#toggleKey').addEventListener('click', function () {
      var f = $('#setKey');
      var show = f.type === 'password';
      f.type = show ? 'text' : 'password';
      $('#toggleKey').textContent = show ? '가리기' : '보기';
    });
    $('#setModel').addEventListener('change', function () {
      settings.model = $('#setModel').value;
      $('#customModelWrap').hidden = settings.model !== 'custom';
      persistSettings();
      updateModeNote();
    });
    $('#setCustomModel').addEventListener('change', function () {
      settings.customModel = $('#setCustomModel').value.trim();
      persistSettings();
      updateModeNote();
    });
    $('#setVoiceOn').addEventListener('change', function () {
      settings.voiceOn = $('#setVoiceOn').checked;
      persistSettings();
      updateVoiceButtons();
      if (!settings.voiceOn) Voice.stop();
    });
    $('#setVoice').addEventListener('change', function () {
      settings.voiceName = $('#setVoice').value;
      persistSettings();
    });
    $('#setRate').addEventListener('input', function () {
      settings.rate = Number($('#setRate').value);
      $('#rateVal').textContent = settings.rate.toFixed(2);
      persistSettings();
    });
    $('#setPitch').addEventListener('input', function () {
      settings.pitch = Number($('#setPitch').value);
      $('#pitchVal').textContent = settings.pitch.toFixed(2);
      persistSettings();
    });
    $('#btnTestVoice').addEventListener('click', function () {
      Voice.speak('안녕하세요, ' + settings.userName + '. 매트릭입니다. 숫자로 보면, 10% 정도예요.');
    });
    $('#setStatic').addEventListener('change', function () {
      settings.staticMode = $('#setStatic').checked;
      persistSettings();
      if (orb) orb.setStaticMode(settings.staticMode);
      toast(settings.staticMode ? '정적 모드예요. 구체가 멈춥니다.' : '구체가 다시 움직여요.');
    });
    $('#setDemoMode').addEventListener('change', function () {
      settings.demoMode = $('#setDemoMode').checked;
      persistSettings();
      updateModeNote();
      toast(settings.demoMode ? '데모 모드로 바꿨어요.' : (settings.apiKey ? 'Gemini로 연결합니다.' : 'API 키가 없어 데모로 동작해요.'));
    });
    $('#btnSetExport').addEventListener('click', exportHistory);
    $('#btnSetClearAll').addEventListener('click', clearAllData);
    $('#btnReplayOnboarding').addEventListener('click', function () { closeSettings(); openOnboarding(); });
    $$('.modal-close').forEach(function (b) {
      b.addEventListener('click', function () {
        var dlg = b.closest('dialog');
        if (dlg) dlg.close();
      });
    });
    $('#settings').addEventListener('close', function () {
      updateModeNote();
      updateVoiceButtons();
    });

    // 온보딩 버튼
    $('#obNext1').addEventListener('click', function () { showObStep(2); });
    $('#obBack2').addEventListener('click', function () { showObStep(1); });
    $('#obNext2').addEventListener('click', function () { showObStep(3); });
    $('#obBack3').addEventListener('click', function () { showObStep(2); });
    $('#obDemo').addEventListener('click', function () { finishOnboarding(false); });
    $('#obFinish').addEventListener('click', function () { finishOnboarding(true); });
    $('#onboarding').addEventListener('cancel', function (ev) {
      // ESC로는 닫히지 않게 합니다. 온보딩은 한 번은 거쳐야 합니다.
      if (!loadJSON(STORE.onboarded, false)) ev.preventDefault();
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && $('#drawer').classList.contains('open')) {
        closeDrawer();
      }
    });

    window.addEventListener('online', updateModeNote);
    window.addEventListener('offline', updateModeNote);
  }

  function init() {
    loadSessions();
    loadTasks();
    seedGreeting(currentSession());

    orb = Orb.create($('#orb'), { staticMode: settings.staticMode });
    setOrbState('idle');
    initRecognition();
    bindEvents();

    renderChat(false);
    renderTasks();
    updateModeNote();
    updateVoiceButtons();
    updateSendButton(false);

    var onboarded = loadJSON(STORE.onboarded, false);
    if (!onboarded) {
      openOnboarding();
    } else if (!settings.apiKey && !settings.demoMode) {
      // 키가 지워진 경우: 조용히 데모로 동작합니다.
      settings.demoMode = true;
      persistSettings();
    }

    // 키가 있으면 시작할 때 계정에서 쓸 수 있는 모델을 조용히 확인합니다.
    if (settings.apiKey && !settings.demoMode) refreshModelList();

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) Voice.stop();
    });
    window.addEventListener('beforeunload', function () {
      if (orb) orb.destroy();
    });

    // 디버그/검증용 (콘솔에서 확인 가능)
    window.MetricApp = {
      version: APP_VERSION,
      settings: function () { return settings; },
      sessions: function () { return state.sessions; },
      tasks: function () { return state.tasks; },
      isDemoMode: isDemoMode,
      send: sendMessage
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
