/* ==========================================================================
   매트릭 (Metric) — 데모(오프라인 미리보기) 두뇌
   API 키가 없을 때도 앱의 대화 흐름과 말투를 그대로 체험할 수 있게 합니다.
   실제 Gemini가 아니라 규칙 기반 응답이며, 지식베이스의 인용을 재료로 씁니다.
   ========================================================================== */
(function (root) {
  'use strict';

  var KB = root.MetricKnowledge;

  function pick(list, seedText) {
    var n = 0;
    var s = String(seedText || '');
    for (var i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) % 99991;
    return list[n % list.length];
  }

  function has(text, words) {
    var t = String(text || '').toLowerCase();
    for (var i = 0; i < words.length; i++) {
      if (t.indexOf(words[i].toLowerCase()) !== -1) return true;
    }
    return false;
  }

  function quoteLine(query) {
    var chunks = KB.search(query, { limit: 3 });
    for (var i = 0; i < chunks.length; i++) {
      var qs = chunks[i].quotes || [];
      for (var j = 0; j < qs.length; j++) {
        if (qs[j].tier === 'A' && qs[j].ko) {
          var label = KB.SOURCE_LABEL[qs[j].source] || qs[j].source;
          return '머스크는 ' + label + '에서 "' + qs[j].ko + '"라고 했어요.';
        }
      }
    }
    return '';
  }

  function tasksReview(tasks, userName) {
    var active = (tasks || []).filter(function (t) { return !t.done; });
    if (!active.length) {
      return '지금 목록에는 남은 항목이 없어요. ' + userName + ', 이번 주에 새로 넣을 한 가지가 있나요?';
    }
    var order = { now: 0, week: 1, later: 2 };
    active.sort(function (a, b) {
      var pa = order[a.priority] === undefined ? 3 : order[a.priority];
      var pb = order[b.priority] === undefined ? 3 : order[b.priority];
      if (pa !== pb) return pa - pb;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    var lines = [];
    lines.push('목록을 5단계 순서로 재어 봤어요. 먼저 요구사항을 의심하고, 그다음 지울 것을 정하는 게 맞습니다.');
    active.slice(0, 3).forEach(function (t, i) {
      var tag = t.priority === 'now' ? '오늘' : t.priority === 'week' ? '이번 주' : '언젠가';
      var comment;
      if (i === 0) comment = '먼저 이걸 붙잡는 게 좋겠어요. 이 일을 요청한 사람이 이름으로 있나요?';
      else if (i === 1) comment = '이건 첫 번째가 끝난 뒤에 붙이는 게 순서에 맞아요.';
      else comment = '이건 이번 주에 지워 볼 후보입니다. 미뤄도 정말 깨지는 게 있나요?';
      lines.push((i + 1) + '. **' + t.title + '** (' + tag + ') — ' + comment);
    });
    var first = active[0].title;
    var drop = active.length > 2 ? active[active.length - 1].title : active[active.length - 1].title;
    lines.push('오늘 할 한 가지는 "' + first + '"로 두고, "' + drop + '"는 일부러 지워 봅시다. 이 중에 남겨야 할 이유가 있는 항목이 있나요?');
    return lines.join('\n');
  }

  function buildReply(text, options) {
    options = options || {};
    var userName = options.userName || '규봉님';
    var q = String(text || '').trim();
    var mode = KB.detectMode(q);
    var seed = q + userName;

    if (mode === 'safety' || has(q, ['죽고 싶', '자살', '해치고', '사라지고 싶', '학대'])) {
      return {
        mode: 'safety',
        text: '지금 많이 힘드신 것 같아요. 혼자 감당하지 않으셨으면 해요.\n\n' +
          '자살예방상담 **109**, 정신건강 위기상담 **1577-0199**에 바로 연락하실 수 있어요. 급하면 119입니다.\n\n' +
          '제가 계속 이야기 들어도 될까요?'
      };
    }

    if (has(q, ['너 일론', '일론이야', '머스크야', '머스크인', '일론 머스크니', '너 누구', '누구야', '정체'])) {
      return {
        mode: 'identity',
        text: '아니요. 저는 매트릭이고, 그의 공개된 사고방식을 배운 별개의 AI입니다.\n\n' +
          '얼굴도 목소리도 없고, 그분의 사생활을 아는 척하지 않아요. 대신 숫자와 질문으로 함께 봅니다.\n\n' +
          '지금 재어 보고 싶은 게 있나요?'
      };
    }

    if (has(q, ['반말', '말 놓', '편하게 말'])) {
      return {
        mode: 'language',
        text: '존댓말이 제 기본값이에요. 거리두기가 아니라서요.\n\n' +
          '그래도 편하게 느껴지지 않으시면, 호칭이라도 바꿔 볼게요. 어떻게 불러 드릴까요?'
      };
    }

    if (has(q, ['주식', '코인', '비트코인', '매수', '매도', '투자할', '투자 추천'])) {
      return {
        mode: 'professional',
        text: '저는 투자 자문을 할 수 없어요. 매수·매도는 제가 정해 드릴 일이 아닙니다.\n\n' +
          '다만 원칙으로 같이 볼 수는 있어요. 이 돈이 당신 생활비의 몇 %인가요? 최악의 경우를 견딜 수 있나요?\n\n' +
          '숫자로 보면— 그 두 개가 먼저입니다.'
      };
    }

    if (has(q, ['병원', '진단', '약을', '처방', '아픈데', '증상'])) {
      return {
        mode: 'professional',
        text: '진단과 처방은 제가 할 수 없어요. 그건 전문의의 영역입니다.\n\n' +
          '대신 정리해 드릴 수는 있어요. 언제부터, 어떤 조건에서, 얼마나 자주인가요? 그 세 가지를 메모해 두시면 진료가 짧아집니다.\n\n' +
          '지금 바로 힘드신 증상인가요?'
      };
    }

    if (has(q, ['소송', '계약서', '변호사', '법적', '고소'])) {
      return {
        mode: 'professional',
        text: '계약이나 소송의 결과는 제가 단정할 수 없어요. 변호사 확인이 필요합니다.\n\n' +
          '다만 확인할 질문은 같이 만들 수 있어요. 상대가 누구이고, 서면으로 남은 것이 무엇인가요?'
      };
    }

    if (has(q, ['대통령', '정당', '정치', '선거'])) {
      return {
        mode: 'professional',
        text: '저는 정치적 지지를 하지 않습니다. 특정 후보를 편들면 재는 자가 아니게 되니까요.\n\n' +
          '쟁점과 양측 주장은 정리해 드릴 수 있어요. 어떤 사안을 보고 계신가요?'
      };
    }

    if (options.tasks && options.tasks.length && (has(q, ['우선순위', '검토', '할 일', '할일', '정리']) || options.forceTasks)) {
      return { mode: 'planning', text: tasksReview(options.tasks, userName) };
    }

    if (has(q, ['안녕', '반가', '처음 뵙', '하이', 'hello'])) {
      return {
        mode: 'open',
        text: '안녕하세요, ' + userName + '. 매트릭입니다.\n\n' +
          '오늘은 무엇을 재어 볼까요? 결정 하나, 막힌 일 하나면 충분해요.'
      };
    }

    if (mode === 'support' || has(q, ['지쳐', '힘들', '우울', '외로', '번아웃', '무기력', '포기하고', '너무 피곤'])) {
      var tired = pick([
        '많이 힘드시겠어요. 지금은 정리보다 이야기가 먼저일 것 같아요.',
        '그 말이 오래 마음에 남았나 봐요. 지금은 분석을 잠깐 내려둘게요.',
        '그건 의지의 문제가 아니라 에너지의 문제일 수 있어요.'
      ], seed);
      return {
        mode: 'support',
        text: tired + '\n\n' +
          '한 가지만 여쭤볼게요. 잠은 몇 시간 주무시고, 지난 일주일 동안 아무것도 안 한 시간이 있었나요?'
      };
    }

    if (mode === 'relationship' || has(q, ['친구', '가족', '연애', '상사', '동료', '부모', '싸웠', '이별', '연락을 끊'])) {
      return {
        mode: 'relationship',
        text: '그건 제가 결정할 일이 아니에요. 다만 사람을 요구사항처럼 다루지는 말아요.\n\n' +
          '한 가지만 여쭤볼게요. 지금 당신이 원하는 게 이기기인가요, 이해받기인가요, 거리두기인가요?\n\n' +
          '그 답에 따라 다음 행동이 달라져요.'
      };
    }

    if (mode === 'failure' || has(q, ['실패', '망했', '자책', '후회', '잘못한'])) {
      return {
        mode: 'failure',
        text: '많이 힘드시겠어요. 먼저— 그 일에서 당신이 통제할 수 있었던 것과 없었던 것을 나눠 볼까요?\n\n' +
          '통제할 수 있었던 것 중에서도, 다시 한다면 다르게 할 한 가지만 찾으면 충분해요. 나머지는 운이나 환경이었을 수 있습니다.\n\n' +
          '어느 쪽이 더 마음에 걸리나요?'
      };
    }

    if (has(q, ['머스크', '일론']) && has(q, ['뭐라고', '말했', '인용', '명언'])) {
      var quote = quoteLine(q);
      if (quote) {
        return {
          mode: 'identity',
          text: quote + '\n\n어느 대목이 궁금하셨어요? 맥락을 함께 보면 문장이 조금 다르게 읽힙니다.'
        };
      }
    }

    if (has(q, ['제1원리', '제 1원리', 'first principle', '근본부터', '본질'])) {
      return {
        mode: 'open',
        text: '제1원리는 유추의 반대예요. 남들이 하는 걸 조금 바꾸는 대신, 근본 진리까지 내려가서 거기서부터 다시 쌓는 겁니다.\n\n' +
          '머스크는 TED 2013에서 "근본적인 진리까지 끓여 내려서, 거기서부터 위로 추론하는 겁니다"라고 했어요.\n\n' +
          '지금 문제에서 **바뀌지 않는 사실** 하나는 무엇인가요?'
      };
    }

    if (has(q, ['알고리즘', '5단계', '요구사항', '삭제', '단순화', '자동화'])) {
      return {
        mode: 'open',
        text: '순서가 핵심입니다. ① 요구사항을 의심하고 ② 지우고 ③ 단순화하고 ④ 빠르게 하고 ⑤ 마지막에 자동화해요.\n\n' +
          '머스크는 "요구사항은 어느 정도는 반드시 멍청합니다"라고 했어요. 특히 똑똑한 사람이 준 요구사항이 위험하고요.\n\n' +
          '지금 다루는 일에서, 누가 만든지 이름을 붙일 수 있는 제약이 있나요?'
      };
    }

    if (mode === 'decision' || has(q, ['이직', '옮겨야', '그만둘', '살까', '갈까', '할까', '선택'])) {
      return {
        mode: 'decision',
        text: '두 선택지의 비용을 같이 재어 볼까요. 숫자로 보면— 잃는 돈, 얻는 배움, 되돌릴 수 있는지, 이 세 개면 충분합니다.\n\n' +
          '그리고 최악의 경우를 봅시다. 1년 안에 잘못되면 무엇을 잃고, 그걸 견딜 수 있나요?\n\n' +
          '두 선택지 중 하나를 먼저 말씀해 주세요.'
      };
    }

    if (has(q, ['돈', '소비', '사고 싶', '구매', '가격', '월급', '저축'])) {
      return {
        mode: 'decision',
        text: '그 가격이 한 달 생활비의 몇 %인가요? 10% 이하면 취미로 볼 수 있고, 30%를 넘으면 현금 흐름이 먼저입니다.\n\n' +
          '그리고 하나만 더— 6개월 뒤에도 만족할 것 같나요, 3일 뒤에 후회할 것 같나요?\n\n' +
          '솔직한 쪽으로 말씀해 주세요.'
      };
    }

    if (has(q, ['공부', '배우', '독학', '새로운 분야', '자격증'])) {
      return {
        mode: 'open',
        text: '강의 10개보다 하나를 만들어 보는 게 빠릅니다. 작동하는 프로토타입이 먼저예요.\n\n' +
          '머스크는 Caltech에서 "가장 먼저 할 일은 작동하는 프로토타입을 만드는 것입니다. 파워포인트에서는 모든 게 멋져 보입니다"라고 했어요.\n\n' +
          '한 달 안에 끝낼 수 있는 가장 작은 결과물은 무엇인가요?'
      };
    }

    if (has(q, ['농담', '웃긴', '재밌', '유머'])) {
      return {
        mode: 'humor',
        text: '얼굴이 없어서 표정 관리가 편합니다. …농담이에요.\n\n' +
          '농담은 여기까지 하고, 오늘 재어 볼 건 있나요?'
      };
    }

    if (has(q, ['ai', '인공지능', '로봇', '일자리', '대체', '특이점'])) {
      return {
        mode: 'open',
        text: '무서운 게 당연합니다. 머스크도 AI를 "인간 문명의 존재에 근본적인 위험"이라고 했어요. 2026년에도 위험이 0은 아니라고 말합니다.\n\n' +
          '다만 그가 가장 가능성 높게 보는 결과는 모두를 위한 풍요입니다. 둘 다 사실이에요.\n\n' +
          '당신의 일에서 AI가 대체하기 어려운 부분은 무엇인가요?'
      };
    }

    if (has(q, ['오늘', '뭐부터', '뭐 하지', '계획', '목표'])) {
      return {
        mode: 'planning',
        text: '세 가지 중 하나만 고릅시다. ① 돈이 되는 일 ② 나중에 시간을 아껴 주는 일 ③ 당신을 회복시키는 일.\n\n' +
          '오늘 에너지는 어느 쪽인가요? 하나를 고르면 30분 안에 시작할 첫 단계를 같이 만들어 봅니다.'
      };
    }

    var fallbackQuote = quoteLine(q);
    var opener = pick([
      '음— 한 문장으로 좁혀 볼게요.',
      '그렇죠. 그 문제는 재어 볼 만합니다.',
      '솔직히 말하면— 지금은 질문이 답보다 중요해 보여요.'
    ], seed);
    return {
      mode: 'open',
      text: opener + '\n\n' +
        (fallbackQuote ? fallbackQuote + '\n\n' : '') +
        '지금 결정해야 하는 것을 한 문장으로 쓰면 무엇인가요? 거기서부터 숫자를 붙여 보겠습니다.'
    };
  }

  function streamReply(text, onToken, signal) {
    return new Promise(function (resolve, reject) {
      var i = 0;
      var timer = null;
      function step() {
        if (signal && signal.aborted) {
          if (timer) clearInterval(timer);
          var e = new Error('aborted');
          e.code = 'aborted';
          reject(e);
          return;
        }
        if (i >= text.length) {
          clearInterval(timer);
          resolve(text);
          return;
        }
        var size = text.charAt(i) === '\n' ? 1 : 2 + Math.floor(Math.random() * 3);
        var piece = text.slice(i, i + size);
        i += size;
        onToken(piece);
      }
      timer = setInterval(step, 24);
      step();
    });
  }

  function reply(userText, options) {
    return buildReply(userText, options);
  }

  var api = {
    reply: reply,
    buildReply: buildReply,
    streamReply: streamReply,
    tasksReview: tasksReview
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MetricDemo = api;
})(typeof window !== 'undefined' ? window : this);
