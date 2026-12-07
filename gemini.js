/* ==========================================================================
   매트릭 (Metric) — Gemini API 클라이언트
   - 사용자의 API 키로 브라우저에서 직접 호출합니다. 키는 서버로 가지 않습니다.
   - 스트리밍(SSE) 우선, 실패하면 일반 생성으로 자동 전환합니다.
   - 요청마다 시간 제한이 있습니다. 스트림이 첫 글자를 못 주면 같은 모델로
     일반 생성을 시도하고, 그것도 안 되면 다음 모델로 넘어간 뒤 분명한 오류를
     돌려줍니다. 그래서 화면이 '생각하는 중'에서 영영 멈추지 않습니다.
   - 시작할 때(또는 키를 확인할 때) 계정에서 실제로 쓸 수 있는 모델 목록을 받아옵니다.
   - 모델이 사라졌으면(404) 목록을 다시 받아 지금 쓸 수 있는 모델로 자동 재시도합니다.
   ========================================================================== */
(function (root) {
  'use strict';

  var API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
  var DEFAULT_MODEL = 'gemini-2.5-flash';
  // 계정에서 받아온 목록을 못 쓸 때만 쓰는 최후의 후보입니다.
  var FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
  // 모델 이름은 하드코딩하지 않습니다. 계정에서 받은 목록이 우선입니다.
  var MODEL_CACHE_STORAGE = 'metric.models.v1';
  var EXCLUDED_MODEL = /embedding|aqa|imagen|veo|\btts\b|native-audio|\blive\b|\bimage\b|computer-use/i;

  // 요청 시간 제한 (밀리초)
  var MODELS_MS = 10000;         // 모델 목록 받기
  var STREAM_FIRST_MS = 15000;   // 스트림: 응답 헤더(첫 바이트)까지
  var STREAM_IDLE_MS = 25000;    // 스트림: 다음 조각까지
  var ONCE_MS = 25000;           // 일반 생성: 요청 전체
  var TOTAL_BUDGET_MS = 50000;   // 한 번의 답변에 쓰는 전체 시간 (이 뒤에는 반드시 끝냅니다)

  function buildContents(messages) {
    var cleaned = [];
    (messages || []).forEach(function (m) {
      if (!m || !m.text) return;
      var role = m.role === 'assistant' || m.role === 'model' ? 'model' : 'user';
      var text = String(m.text).trim();
      if (!text) return;
      if (cleaned.length && cleaned[cleaned.length - 1].role === role) {
        cleaned[cleaned.length - 1].parts[0].text += '\n\n' + text;
      } else {
        cleaned.push({ role: role, parts: [{ text: text }] });
      }
    });
    // Gemini는 첫 턴이 user여야 합니다.
    while (cleaned.length && cleaned[0].role === 'model') cleaned.shift();
    return cleaned.slice(-16);
  }

  function requestBody(system, messages) {
    var body = {
      contents: buildContents(messages),
      generationConfig: {
        temperature: 0.85,
        topP: 0.95,
        maxOutputTokens: 2048
      },
      safetySettings: [
        { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
        { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
        { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_ONLY_HIGH' },
        { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' }
      ]
    };
    // REST의 정식 필드 이름은 systemInstruction입니다. (system_instruction 아님)
    if (system) body.systemInstruction = { parts: [{ text: String(system) }] };
    return body;
  }

  function friendlyError(status, payload) {
    var message = '';
    var reason = '';
    if (payload && payload.error) {
      message = payload.error.message || '';
      reason = payload.error.status || '';
    }
    if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(message + ' ' + reason)) {
      return { code: 'bad_key', message: 'API 키가 유효하지 않은 것 같아요. 설정에서 키를 다시 확인해 주세요.' };
    }
    if (status === 403) {
      return { code: 'forbidden', message: '이 키로는 요청이 거부됐어요. 키의 권한과 결제 상태를 확인해 주세요.' };
    }
    if (status === 429) {
      return { code: 'quota', message: '무료 한도를 잠깐 넘었어요. 1분 뒤에 다시 시도하거나 다른 모델을 골라 주세요.' };
    }
    if (status === 404) {
      return { code: 'model_not_found', message: '이 모델 이름을 찾지 못했어요. 설정에서 모델을 바꿔 주세요.' };
    }
    if (status >= 500) {
      return { code: 'server', message: 'Gemini 쪽에 일시적인 문제가 있는 것 같아요. 잠시 뒤에 다시 시도해 주세요.' };
    }
    if (!navigator.onLine) {
      return { code: 'offline', message: '지금 오프라인이라 Gemini에 닿지 않아요. 연결을 확인하거나 데모로 이어가 주세요.' };
    }
    return { code: 'unknown', message: '요청이 실패했어요. ' + (message ? message.slice(0, 160) : '알 수 없는 오류입니다.') };
  }

  /* ------------------------------------------------------------------ */
  /* 요청 시간 제한 도구                                                  */
  /* ------------------------------------------------------------------ */
  function timeoutError() {
    var e = new Error('timeout');
    e.code = 'timeout';
    e.message = 'Gemini 응답이 제때 오지 않아 요청을 멈췄어요. 잠시 뒤에 다시 시도해 주세요.';
    return e;
  }

  function abortError() {
    var e = new Error('aborted');
    e.code = 'aborted';
    return e;
  }

  // 바깥(사용자의 멈춤 버튼) 신호와 이 요청의 시간 제한을 함께 다루는 컨트롤러입니다.
  function requestGuard(signal) {
    var Ctor = root.AbortController || (typeof AbortController !== 'undefined' ? AbortController : null);
    var guard = { ctl: null, timedOut: false, onAbort: null };
    if (Ctor) {
      try { guard.ctl = new Ctor(); } catch (e) { guard.ctl = null; }
    }
    guard.signal = guard.ctl ? guard.ctl.signal : (signal || null);
    guard.abort = function () {
      if (guard.ctl) { try { guard.ctl.abort(); } catch (e) {} }
    };
    guard.stop = function () {
      if (signal && signal.removeEventListener && guard.onAbort) {
        try { signal.removeEventListener('abort', guard.onAbort); } catch (e) {}
      }
      guard.onAbort = null;
    };
    if (signal) {
      if (signal.aborted) {
        guard.abort();
      } else if (signal.addEventListener) {
        guard.onAbort = function () { guard.abort(); };
        try { signal.addEventListener('abort', guard.onAbort); } catch (e) {}
      }
    }
    return guard;
  }

  // ms 안에 끝나지 않으면 요청을 끊고 timeout 오류로 거절합니다.
  function deadline(promise, ms, guard) {
    if (!(ms > 0) || typeof setTimeout !== 'function') return promise;
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        if (guard) { guard.timedOut = true; guard.abort(); }
        reject(timeoutError());
      }, ms);
      promise.then(function (value) {
        if (settled) return;
        settled = true;
        if (typeof clearTimeout === 'function') clearTimeout(timer);
        resolve(value);
      }, function (err) {
        if (settled) return;
        settled = true;
        if (typeof clearTimeout === 'function') clearTimeout(timer);
        reject(err);
      });
    });
  }

  function mapAbort(err, guard) {
    if (err && err.code === 'timeout') return err;
    if (guard && guard.timedOut) return timeoutError();
    if (err && (err.name === 'AbortError' || err.code === 'aborted')) return abortError();
    return err;
  }

  /* ------------------------------------------------------------------ */
  /* 모델 목록: 계정에서 실제로 쓸 수 있는 것만 받아옵니다               */
  /* ------------------------------------------------------------------ */
  function keyFingerprint(apiKey) {
    var s = String(apiKey || '');
    var h = 0;
    for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return 'k' + (h >>> 0).toString(36);
  }

  function modelVersion(name) {
    var m = /^gemini-(\d+(?:\.\d+)?)/.exec(String(name || ''));
    return m ? parseFloat(m[1]) : 0;
  }

  function modelScore(name) {
    var n = String(name || '');
    var ver = modelVersion(n);
    var family = /flash-lite/.test(n) ? 30 : /flash/.test(n) ? 10 : /hydrogen/.test(n) ? 15 : /pro/.test(n) ? 40 : 60;
    var score = family - ver * 5;
    if (/preview|exp|experimental/.test(n)) score += 3;
    if (/latest$/.test(n)) score -= 1;
    return score;
  }

  function rankModels(names) {
    return names.slice().sort(function (a, b) {
      var d = modelScore(a) - modelScore(b);
      return d !== 0 ? d : a.localeCompare(b);
    });
  }

  function bestModel(names) {
    var list = rankModels(names || []);
    return list.length ? list[0] : '';
  }

  // 저장된 모델이 예전 flash라면 지금 쓸 수 있는 더 새로운 flash로 올립니다.
  var PLAIN_FLASH = /^gemini-(\d+(?:\.\d+)?)-flash$/;
  function upgradeModel(current, models) {
    var cur = String(current || '');
    if (!models || !models.length) return cur;
    var cm = PLAIN_FLASH.exec(cur);
    if (!cm) return cur;
    var curVer = parseFloat(cm[1]);
    for (var i = 0; i < models.length; i++) {
      var m = PLAIN_FLASH.exec(String(models[i] || ''));
      if (!m) continue;
      if (parseFloat(m[1]) > curVer) return models[i];
    }
    return cur;
  }

  function readModelCache(apiKey) {
    try {
      var raw = root.localStorage && root.localStorage.getItem(MODEL_CACHE_STORAGE);
      if (!raw) return [];
      var obj = JSON.parse(raw);
      if (obj && obj.key === keyFingerprint(apiKey) && Array.isArray(obj.models)) {
        return obj.models.filter(function (m) { return typeof m === 'string' && m; });
      }
    } catch (e) {}
    return [];
  }

  function writeModelCache(apiKey, models) {
    try {
      if (root.localStorage) {
        root.localStorage.setItem(MODEL_CACHE_STORAGE, JSON.stringify({
          key: keyFingerprint(apiKey),
          at: Date.now(),
          models: models
        }));
      }
    } catch (e) {}
  }

  function getCachedModels(apiKey) {
    return readModelCache(apiKey);
  }

  function isChatModel(m) {
    var methods = (m && m.supportedGenerationMethods) || [];
    if (methods.indexOf('generateContent') === -1) return false;
    var name = String(m.name || '').replace(/^models\//, '');
    if (!name || EXCLUDED_MODEL.test(name)) return false;
    return true;
  }

  function refreshModels(apiKey) {
    var key = (apiKey || '').trim();
    if (!key) return Promise.resolve({ ok: false, message: 'API 키가 없어요.', models: [] });
    var url = API_BASE + '/models?pageSize=1000&key=' + encodeURIComponent(key);
    var guard = requestGuard(null);
    var request;
    try {
      request = fetch(url, { signal: guard.signal });
    } catch (e) {
      guard.stop();
      return Promise.resolve({ ok: false, message: '모델 목록을 불러오지 못했어요. 네트워크 연결을 확인해 주세요.', models: [] });
    }
    return deadline(request, MODELS_MS, guard).then(function (res) {
      return res.json().then(function (json) {
        if (!res.ok) {
          var err = friendlyError(res.status, json);
          return { ok: false, message: err.message, models: [] };
        }
        var names = (json.models || []).filter(isChatModel).map(function (m) {
          return String(m.name || '').replace(/^models\//, '');
        });
        names = rankModels(names);
        if (names.length) writeModelCache(key, names);
        return { ok: true, models: names, count: names.length, sample: names.slice(0, 6) };
      });
    }).catch(function () {
      return { ok: false, message: '모델 목록을 불러오지 못했어요. 네트워크 연결을 확인해 주세요.', models: [] };
    }).then(function (out) {
      guard.stop();
      return out;
    });
  }

  function readError(res) {
    return res.text().then(function (t) {
      try { return JSON.parse(t); } catch (e) { return { error: { message: t.slice(0, 300) } }; }
    });
  }

  function extractText(json) {
    if (!json) return '';
    var cand = json.candidates && json.candidates[0];
    if (!cand || !cand.content || !cand.content.parts) return '';
    return cand.content.parts.map(function (p) { return p.text || ''; }).join('');
  }

  function finishReason(json) {
    var cand = json && json.candidates && json.candidates[0];
    return cand ? cand.finishReason : '';
  }

  /* ------------------------------------------------------------------ */
  /* 스트리밍(SSE)                                                       */
  /* ------------------------------------------------------------------ */
  function postStream(model, apiKey, body, onToken, signal, maxMs) {
    var url = API_BASE + '/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse&key=' + encodeURIComponent(apiKey);
    var guard = requestGuard(signal);
    var firstMs = maxMs > 0 ? Math.min(STREAM_FIRST_MS, maxMs) : STREAM_FIRST_MS;
    var idleMs = maxMs > 0 ? Math.min(STREAM_IDLE_MS, maxMs) : STREAM_IDLE_MS;
    var full = '';
    var fr = '';
    var buffer = '';
    var gotChunk = false;

    function handleFrame(frame) {
      var lines = String(frame || '').split('\n');
      for (var j = 0; j < lines.length; j++) {
        var line = lines[j];
        if (line.indexOf('data:') !== 0) continue;
        var data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        var json = null;
        try { json = JSON.parse(data); } catch (e) { continue; } // 잘린 조각은 다음 청크에서 다시 시도
        if (json && json.error) throw friendlyError(json.error.code || 500, json);
        var piece = extractText(json);
        if (piece) {
          full += piece;
          onToken(piece);
        }
        var r = finishReason(json);
        if (r) fr = r;
      }
    }

    function consume(text, flush) {
      buffer += text;
      // SSE는 \r\n / \r / \n 어느 줄바꿈도 씁니다. 먼저 \n으로 맞춥니다.
      buffer = buffer.replace(/\r\n?/g, '\n');
      var parts = buffer.split('\n\n');
      if (flush) {
        buffer = '';
      } else {
        buffer = parts.pop();
      }
      for (var i = 0; i < parts.length; i++) {
        if (parts[i]) handleFrame(parts[i]);
      }
    }

    function readAll(res) {
      var reader = res.body.getReader();
      var decoder = new TextDecoder('utf-8');
      function pump() {
        return deadline(reader.read(), gotChunk ? idleMs : firstMs, guard).then(function (chunk) {
          if (!chunk || chunk.done) {
            // 스트림이 끝나면 남은 buffer도 반드시 한 번 더 읽습니다.
            var tail = '';
            try { tail = decoder.decode(); } catch (e) { tail = ''; }
            consume(tail || '', true);
            return { text: full, finishReason: fr };
          }
          gotChunk = true;
          consume(decoder.decode(chunk.value, { stream: true }), false);
          return pump();
        });
      }
      return pump();
    }

    var response;
    try {
      response = fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: guard.signal
      });
    } catch (e) {
      guard.stop();
      return Promise.reject(e);
    }

    return deadline(response, firstMs, guard).then(function (res) {
      if (!res.ok) {
        return deadline(readError(res), firstMs, guard).then(function (payload) {
          var err = friendlyError(res.status, payload);
          err.status = res.status;
          throw err;
        });
      }
      if (!res.body || !res.body.getReader) {
        return deadline(res.json(), firstMs, guard).then(function (json) {
          var text = extractText(json);
          if (text) {
            full = text;
            onToken(text);
          }
          return { text: full, finishReason: finishReason(json) };
        });
      }
      return readAll(res);
    }).then(function (result) {
      guard.stop();
      return result;
    }, function (err) {
      guard.stop();
      var mapped = mapAbort(err, guard);
      if (mapped.code === 'aborted') throw mapped;
      // 이미 받은 글자가 있으면 부분 응답으로 돌려줍니다 (화면에 남깁니다).
      if (full && full.trim()) return { text: full, finishReason: fr, partial: true };
      throw mapped;
    });
  }

  function postOnce(model, apiKey, body, signal, maxMs) {
    var url = API_BASE + '/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(apiKey);
    var guard = requestGuard(signal);
    var limit = maxMs > 0 ? Math.min(ONCE_MS, maxMs) : ONCE_MS;
    var response;
    try {
      response = fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: guard.signal
      });
    } catch (e) {
      guard.stop();
      return Promise.reject(e);
    }

    var chain = response.then(function (res) {
      if (!res.ok) {
        return readError(res).then(function (payload) {
          var err = friendlyError(res.status, payload);
          err.status = res.status;
          throw err;
        });
      }
      return res.json().then(function (json) {
        var pf = json && json.promptFeedback;
        if (pf && pf.blockReason) {
          var e = new Error('blocked');
          e.code = 'blocked';
          throw e;
        }
        return { text: extractText(json), finishReason: finishReason(json) };
      });
    });

    return deadline(chain, limit, guard).then(function (result) {
      guard.stop();
      return result;
    }, function (err) {
      guard.stop();
      throw mapAbort(err, guard);
    });
  }

  function shouldTryNextModel(err) {
    if (!err) return false;
    if (err.code === 'model_not_found') return true;
    return err.status === 404;
  }

  function buildQueue(requested, available) {
    var out = [requested];
    (available || []).forEach(function (m) { if (m && out.indexOf(m) === -1) out.push(m); });
    FALLBACK_MODELS.forEach(function (m) { if (out.indexOf(m) === -1) out.push(m); });
    return out.slice(0, 10);
  }

  function send(options) {
    var apiKey = (options.apiKey || '').trim();
    var requested = (options.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    if (!apiKey) return Promise.reject({ code: 'no_key', message: 'API 키가 없어요. 설정에서 키를 넣거나 데모 모드로 이어가 주세요.' });

    var models = buildQueue(requested, getCachedModels(apiKey));
    var body = requestBody(options.system || '', options.messages || []);
    var onToken = options.onToken || function () {};
    var signal = options.signal;
    var index = 0;
    var usedStream = true;
    var emitted = '';
    var modelMissing = false;
    var listRefreshed = false;
    var startedAt = Date.now();

    function remainingMs() {
      return TOTAL_BUDGET_MS - (Date.now() - startedAt);
    }

    function attempt() {
      var model = models[index];
      if (signal && signal.aborted) return Promise.reject(abortError());
      var budget = remainingMs();
      if (budget < 800) return Promise.reject(timeoutError());
      var wrappedToken = function (piece) { emitted += piece; onToken(piece); };

      var run = usedStream
        ? postStream(model, apiKey, body, wrappedToken, signal, budget)
        : postOnce(model, apiKey, body, signal, budget).then(function (r) {
          if (r.text) wrappedToken(r.text);
          return r;
        });

      return run.then(function (result) {
        if (!result.text || !result.text.trim()) {
          var empty = new Error('empty');
          empty.code = 'empty';
          throw empty;
        }
        return { text: result.text, model: model, fallback: model !== requested, finishReason: result.finishReason, partial: !!result.partial };
      }).catch(function (err) {
        if (!err) err = {};
        if (signal && signal.aborted) throw abortError();
        if (err.code === 'aborted' || err.name === 'AbortError') throw abortError();

        // 1) 스트림이 시간 안에 첫 글자를 못 주거나 실패/빈 응답이면
        //    같은 모델로 일반 생성(:generateContent)을 바로 시도합니다.
        if (usedStream && !emitted &&
            (err.code === 'timeout' || err.code === 'empty' || err.status === 400 || err.status === 405 || err.status === 501)) {
          usedStream = false;
          return attempt();
        }

        // 2) 모델이 사라졌으면(404) 계정의 실제 목록을 받아 그걸로 다시 시도합니다.
        if (shouldTryNextModel(err)) {
          if (index === 0) modelMissing = true;
          if (!listRefreshed) {
            listRefreshed = true;
            return refreshModels(apiKey).then(function (res) {
              if (res && res.ok && res.models && res.models.length) {
                models = buildQueue(requested, res.models);
              }
              var at = models.indexOf(requested);
              index = at > 0 ? at + 1 : Math.max(index + 1, 1);
              emitted = '';
              usedStream = true;
              if (index >= models.length) throw err;
              return attempt();
            }, function () {
              index += 1;
              emitted = '';
              usedStream = true;
              if (index >= models.length) throw err;
              return attempt();
            });
          }
          if (index < models.length - 1) {
            index += 1;
            emitted = '';
            usedStream = true;
            return attempt();
          }
        }

        // 3) 일반 생성도 시간 초과/빈 응답이면 다음 모델로 넘어갑니다.
        if ((err.code === 'timeout' || err.code === 'empty') && index < models.length - 1) {
          index += 1;
          emitted = '';
          usedStream = true;
          return attempt();
        }
        throw err;
      });
    }

    return attempt().then(function (result) {
      result.attempted = models.slice(0, index + 1);
      result.requested = requested;
      result.modelMissing = modelMissing;
      return result;
    }).catch(function (err) {
      if (err && err.code) throw err;
      throw { code: 'network', message: '네트워크 요청이 실패했어요. 연결을 확인해 주세요. (' + (err && err.message ? err.message.slice(0, 80) : '오류') + ')' };
    });
  }

  function verifyKey(apiKey) {
    return refreshModels(apiKey).then(function (res) {
      if (!res.ok) return { ok: false, message: res.message, models: [] };
      return { ok: true, count: res.count, sample: res.sample, models: res.models };
    });
  }

  var api = {
    API_BASE: API_BASE,
    DEFAULT_MODEL: DEFAULT_MODEL,
    FALLBACK_MODELS: FALLBACK_MODELS,
    MODEL_PRESETS: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    send: send,
    verifyKey: verifyKey,
    refreshModels: refreshModels,
    getCachedModels: getCachedModels,
    bestModel: bestModel,
    rankModels: rankModels,
    upgradeModel: upgradeModel,
    buildContents: buildContents,
    requestBody: requestBody,
    friendlyError: friendlyError
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MetricGemini = api;
})(typeof window !== 'undefined' ? window : this);
