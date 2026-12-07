/* ==========================================================================
   매트릭 (Metric) — Gemini API 클라이언트
   - 사용자의 API 키로 브라우저에서 직접 호출합니다. 키는 서버로 가지 않습니다.
   - 스트리밍(SSE) 우선, 실패하면 일반 생성으로 자동 전환합니다.
   - 모델을 찾지 못하면 대체 모델을 순서대로 시도합니다.
   ========================================================================== */
(function (root) {
  'use strict';

  var API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
  var DEFAULT_MODEL = 'gemini-2.5-flash';
  var FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];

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
    return {
      system_instruction: { parts: [{ text: system }] },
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

  function postStream(model, apiKey, body, onToken) {
    var url = API_BASE + '/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse&key=' + encodeURIComponent(apiKey);
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) {
        return readError(res).then(function (payload) {
          var err = friendlyError(res.status, payload);
          err.status = res.status;
          throw err;
        });
      }
      if (!res.body || !res.body.getReader) {
        return res.json().then(function (json) {
          var text = extractText(json);
          if (text) onToken(text);
          return { text: text, finishReason: finishReason(json) };
        });
      }
      var reader = res.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var buffer = '';
      var full = '';
      var done = false;
      var fr = '';

      function pump() {
        return reader.read().then(function (chunk) {
          if (chunk.done) return;
          buffer += decoder.decode(chunk.value, { stream: true });
          var parts = buffer.split('\n\n');
          buffer = parts.pop();
          for (var i = 0; i < parts.length; i++) {
            var lines = parts[i].split('\n');
            for (var j = 0; j < lines.length; j++) {
              var line = lines[j];
              if (line.indexOf('data:') !== 0) continue;
              var data = line.slice(5).trim();
              if (!data || data === '[DONE]') continue;
              try {
                var json = JSON.parse(data);
                var piece = extractText(json);
                if (piece) {
                  full += piece;
                  onToken(piece);
                }
                if (finishReason(json)) fr = finishReason(json);
                if (json.error) throw friendlyError(json.error.code || 500, json);
              } catch (e) {
                if (e && e.code) throw e;
                // 잘린 JSON 조각은 다음 청크에서 다시 시도합니다.
              }
            }
          }
          return pump();
        });
      }

      return pump().then(function () { done = true; return { text: full, finishReason: fr }; })
        .catch(function (e) { if (full) return { text: full, finishReason: fr, partial: true }; throw e; });
    });
  }

  function postOnce(model, apiKey, body) {
    var url = API_BASE + '/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(apiKey);
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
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
  }

  function shouldTryNextModel(err) {
    if (!err) return false;
    if (err.code === 'model_not_found') return true;
    return err.status === 404;
  }

  function send(options) {
    var apiKey = (options.apiKey || '').trim();
    var requested = (options.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    if (!apiKey) return Promise.reject({ code: 'no_key', message: 'API 키가 없어요. 설정에서 키를 넣거나 데모 모드로 이어가 주세요.' });

    var models = [requested].concat(FALLBACK_MODELS.filter(function (m) { return m !== requested; }));
    var body = requestBody(options.system || '', options.messages || []);
    var onToken = options.onToken || function () {};
    var signal = options.signal;
    var index = 0;
    var usedStream = true;
    var emitted = '';

    function attempt() {
      var model = models[index];
      if (signal && signal.aborted) {
        var abortErr = new Error('aborted');
        abortErr.code = 'aborted';
        return Promise.reject(abortErr);
      }
      var wrappedToken = function (piece) { emitted += piece; onToken(piece); };

      var run = usedStream
        ? postStream(model, apiKey, body, wrappedToken)
        : postOnce(model, apiKey, body).then(function (r) { if (r.text) wrappedToken(r.text); return r; });

      return run.then(function (result) {
        if (!result.text || !result.text.trim()) {
          var empty = new Error('empty');
          empty.code = 'empty';
          throw empty;
        }
        return { text: result.text, model: model, fallback: model !== requested, finishReason: result.finishReason, partial: !!result.partial };
      }).catch(function (err) {
        if (err && err.name === 'AbortError') {
          var a = new Error('aborted'); a.code = 'aborted'; throw a;
        }
        // 스트리밍이 막히면 같은 모델로 일반 생성을 한 번 더 시도합니다.
        if (usedStream && err && (err.status === 400 || err.status === 405 || err.status === 501) && !emitted) {
          usedStream = false;
          return attempt();
        }
        if (shouldTryNextModel(err) && index < models.length - 1) {
          index += 1;
          emitted = '';
          usedStream = true;
          return attempt();
        }
        if (err && err.code === 'empty' && index < models.length - 1) {
          index += 1;
          return attempt();
        }
        throw err;
      });
    }

    return attempt().then(function (result) {
      result.attempted = models.slice(0, index + 1);
      return result;
    }).catch(function (err) {
      if (err && err.code) throw err;
      throw { code: 'network', message: '네트워크 요청이 실패했어요. 연결을 확인해 주세요. (' + (err && err.message ? err.message.slice(0, 80) : '오류') + ')' };
    });
  }

  function verifyKey(apiKey) {
    var url = API_BASE + '/models?key=' + encodeURIComponent((apiKey || '').trim());
    return fetch(url).then(function (res) {
      return res.json().then(function (json) {
        if (!res.ok) {
          var err = friendlyError(res.status, json);
          return { ok: false, message: err.message };
        }
        var models = (json.models || []).filter(function (m) {
          return (m.supportedGenerationMethods || []).indexOf('generateContent') !== -1;
        });
        return {
          ok: true,
          count: models.length,
          sample: models.slice(0, 6).map(function (m) { return (m.name || '').replace('models/', ''); })
        };
      });
    }).catch(function () {
      return { ok: false, message: '키를 확인하지 못했어요. 네트워크 연결을 확인해 주세요.' };
    });
  }

  var api = {
    API_BASE: API_BASE,
    DEFAULT_MODEL: DEFAULT_MODEL,
    FALLBACK_MODELS: FALLBACK_MODELS,
    MODEL_PRESETS: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    send: send,
    verifyKey: verifyKey,
    buildContents: buildContents,
    friendlyError: friendlyError
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MetricGemini = api;
})(typeof window !== 'undefined' ? window : this);
