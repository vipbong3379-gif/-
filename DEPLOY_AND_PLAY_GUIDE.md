# 매트릭(Metric) 배포 & 플레이 가이드

이 문서는 `/workspace/metric-app/`을 HTTPS에 올리고, 크롬에 설치하고, Google Play에 TWA로 등록하는 최소 경로를 담고 있습니다.

---

## 1. 폴더 구성

```
metric-app/
├─ index.html            앱 셸
├─ manifest.json         PWA 매니페스트 (standalone, 아이콘 4종)
├─ sw.js                 서비스 워커(오프라인 셸 캐시)
├─ styles.css            딥 그라파이트 + 웜 앰버 테마
├─ app.js                온보딩·대화·할 일·설정 로직
├─ knowledge.js          일론 머스크 사고방식 지식베이스 + 키워드 검색(RAG)
├─ gemini.js             Gemini API 클라이언트(스트리밍, 모델 폴백)
├─ demo.js               API 키 없이 체험하는 데모(오프라인 미리보기) 두뇌
├─ orb.js                얼굴 없는 앰버 구체(Canvas, 4가지 상태 애니메이션)
├─ icon.svg / icon-192.png / icon-512.png / icon-maskable-512.png
├─ apple-touch-icon.png / favicon-64.png
└─ tools/                아이콘 생성·검증 스크립트 (배포에 불필요)
```

`tools/` 폴더와 이 문서는 배포에 포함하지 않아도 됩니다. **필수 파일은 위 목록의 루트 파일들뿐**입니다.

---

## 2. 로컬에서 먼저 확인

```bash
cd metric-app
python3 -m http.server 8080
# 브라우저에서 http://localhost:8080
```

- 첫 화면에서 온보딩 3단계가 나옵니다. 키 없이 "지금은 데모로 둘러볼게요"를 누르면 바로 대화를 체험할 수 있습니다.
- 실제 대화: <https://aistudio.google.com/apikey>에서 무료 키를 발급해 설정에 넣습니다.
  - 키는 브라우저 `localStorage`에만 저장되고 어느 서버로도 전송되지 않습니다.
  - Gemini API Free Tier 무료 한도로 충분히 쓸 수 있고, Google AI Pro 구독 크레딧도 사용 가능합니다.

> **음성 인식(STT)은 HTTPS에서만 동작합니다.** `localhost`는 예외적으로 허용됩니다. 그래서 3장 이상의 배포가 필요합니다.

---

## 3. HTTPS 배포 — 가장 빠른 두 가지

### 방법 A. Netlify Drop (드래그 한 번, 로그인만 하면 무료)

1. <https://app.netlify.com/drop> 접속 → 로그인.
2. `metric-app` 폴더를 통째로 드래그(단, `tools/`는 빼도 됩니다).
3. 배포가 끝나면 `https://랜덤이름.netlify.app` 주소가 나옵니다.
4. 필요하면 Site settings → Change site name으로 이름 변경(예: `metric-app.netlify.app`).
5. 이후 코드를 고치면 다시 드래그하거나, GitHub 연동으로 자동 배포를 걸 수 있습니다.

### 방법 B. GitHub Pages

```bash
cd metric-app
git init && git add . && git commit -m "매트릭 v1"
git branch -M main
git remote add origin https://github.com/<계정>/metric-app.git
git push -u origin main
```

- GitHub 저장소 → Settings → Pages → Source: `main` / 브랜치 루트(/) → Save.
- 1~2분 뒤 `https://<계정>.github.io/metric-app/`에서 접속됩니다.
- `manifest.json`의 `start_url: "./index.html"`과 `scope: "./"`은 하위 폴더 배포와 호환됩니다.

---

## 4. 크롬에 앱처럼 설치 (PWA)

배포 주소에서:

- **데스크톱 크롬**: 주소창 오른쪽 설치 아이콘 → "매트릭 설치". 독립 창으로 열립니다.
- **안드로이드 크롬**: 메뉴(⋮) → "앱 추가". 홈 화면에 standalone 앱으로 설치됩니다.

설치하면 서비스 워커가 셸을 캐시해 오프라인에서도 앱이 켜지고, 대화·할 일·설정은 기기에 그대로 남습니다(데모 두뇌로 계속 대화 가능).

---

## 5. Google Play에 .aab로 올리기 (Bubblewrap / TWA)

TWA(Trusted Web Activity)는 웹앱을 그대로 Play 스토어 앱으로 포장하는 공식 방법입니다.

### 5.1 준비물

- Node.js 18+ 가 설치된 PC
- 배포된 HTTPS 주소 (위 3장)
- Java JDK 17 (`bubblewrap`이 요구)

### 5.2 설치와 초기화

```bash
npm i -g @bubblewrap/cli
bubblewrap init --manifest https://<배포주소>/manifest.json
```

`init`이 `manifest.json`을 읽고 앱 이름(매트릭), 아이콘(icon-512.png / icon-maskable-512.png), 테마 색(#0E1015)을 자동으로 채웁니다. 질문에는 대략 이렇게 답합니다:

| 질문 | 답 |
|---|---|
| Package name | `com.<본인아이디>.metric` |
| Display mode | `standalone` (매니페스트에서 자동) |
| Splash screen / icon | 매니페스트 값 사용(Enter) |
| Signing key | 새로 만들기(스토어 키) — 비밀번호는 안전하게 보관 |

### 5.3 빌드와 테스트

```bash
bubblewrap build          # app-release-bundle.aab + APK 생성
bubblewrap validate       # assetlinks.json 확인 방법 안내
```

### 5.4 디지털 자산 링크(앱이 주소창 없이 열리게)

빌드 마지막에 `assetlinks.json` 내용을 줍니다. 이를 아래 주소에 업로드:

- Netlify: `webroot/`에 `.well-known/assetlinks.json` 두고 재배포
- GitHub Pages: 저장소 루트에 `.well-known/assetlinks.json` 커밋

`bubblewrap validate`가 올라왔는지 확인해 줍니다.

### 5.5 Play Console 등록

1. <https://play.google.com/console> → 앱 만들기(개인 계정도 가능, 등록비 $25 일회).
2. **앱 서명 키**: Play 앱 서명 사용(기본값).
3. **프로덕션 → 새 출시**: `app-release-bundle.aab` 업로드.
4. 스토어 등록정보: 앱 이름 "매트릭", 짧은 설명은 `metric_persona_spec.md` §11.1의 카피를 쓰면 됩니다.
5. 개인정보 처리방침 URL과 데이터 안전 설문(이 앱은 서버가 없고 대화는 기기에만 저장됩니다)을 작성.

> **심사 팁**: "일론 머스크가 아닙니다" 고지가 앱 안(온보딩)과 스토어 설명에 모두 있으면 사칭 관련 지적을 예방할 수 있습니다.

---

## 6. 자주 묻는 것들

- **API 키가 노출되나요?** 키는 각 사용자의 브라우저에만 있고, 앱에는 서버가 없습니다. 각자 자기 키로 자기 대화를 돌리는 구조입니다.
- **대화 기록은 어디에?** 브라우저 `localStorage`. 설정 → "모든 데이터 지우기"로 완전 삭제되고, "기록 내보내기"로 `.md` 파일로 백업됩니다.
- **모델을 바꾸고 싶다면?** 설정 → 모델에서 `gemini-2.5-flash` 기본, `flash-lite`/`pro`/직접 입력을 지원합니다. 요청한 모델을 못 찾으면 자동으로 폴백하고 토스트로 알려줍니다.
- **음성이 나오지 않아요?** 안드로이드 크롬은 Google TTS(한국어)가 기기에 있어야 합니다. 설정 → 목소리에서 설치된 한국어 음성을 고르고 "미리 듣기"로 확인하세요.
- **오프라인에서?** 셸과 마지막 대화는 남고, 실제 Gemini 호출은 네트워크가 필요합니다. 끊기면 데모 모드로 이어갈 수 있게 안내합니다.
