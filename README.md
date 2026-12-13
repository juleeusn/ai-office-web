# AI 비서실 대시보드 (Public · GitHub Pages)

정적 파일 세 개와 설정 파일 하나로 도는 화면입니다. 빌드 없음, 비밀값 없음.

```
index.html   화면 뼈대(로그인 게이트 · 탭 2개)
styles.css   레이아웃(390px 모바일까지)
app.js       로그인·폴링·말풍선 렌더링
config.js    공개 값만: GOOGLE_CLIENT_ID, RELAY_URL
```

## 처음 한 번만

1. `config.js` 를 고칩니다.
   ```js
   GOOGLE_CLIENT_ID: "1234-abcd.apps.googleusercontent.com",
   RELAY_URL: "https://ai-office-relay.onrender.com",
   ```
2. Google Cloud > API 및 서비스 > 사용자 인증 정보 > OAuth 클라이언트(웹 애플리케이션)에
   **승인된 JavaScript 원본**으로 출처만 넣습니다(경로 제외).
   `https://juleeusn.github.io`   ← 대시보드 주소는 `https://juleeusn.github.io/ai-office-web/`
3. 릴레이의 `ALLOWED_ORIGINS` 도 같은 출처로 맞춥니다(기본값은 `*` 이며, 운영 시 `https://juleeusn.github.io` 로 좁힙니다).
4. `ALLOWED_EMAILS` 에 로그인할 구글 계정을 넣습니다.

## 동작

- **로그인 게이트**: Google ID 토큰을 `POST /api/auth/google` 로 보내 세션 토큰(24시간)을 받고
  `sessionStorage` 에만 저장합니다. 401 이 오면 즉시 로그아웃 화면으로 돌아갑니다.
- **탭 1 · 비서실 지시**: 대상 선택(메타 뮤즈/피클 AI) → 1회 질문. 25초마다 폴링하고,
  답이 화면에 뜨면 바로 `ack` 를 보냅니다. `🤝 자동 회의` 를 켜면 4·6·8턴 알약이 나오고
  (기본 4턴, `sessionStorage` 에 기억) 안내 문구·placeholder 가 턴 수에 맞춰 바뀝니다.
- **탭 2 · 에이전트 채팅방**: 28초마다 `GET /api/agent-chat/feed` 로 동기화.
  `정리`/`되돌리기` 는 화면에서만 감추고 되돌립니다(서버 기록은 그대로).
- **3인 구분**: 나는 오른쪽 노랑(`#FEE500`), 피클 AI는 왼쪽 민트, 메타 뮤즈는 왼쪽 연보라.
  아바타·이름표·말풍선이 같이 구분됩니다.
- **회의 표시**: 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 주제만 보여 줍니다.
  2턴 이후 중계문은 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클 AI에게 전달 중` 으로 접힙니다. 메시지마다 `회의 n/N` 배지가 붙고,
  상태줄에는 `다음 답변을 기다려요` 가 표시됩니다.
- **미리보기**: `?preview=1` 을 붙이면 데모 데이터로 화면만 확인합니다(서버 호출 없음).
  OAuth 설정 전에 레이아웃을 볼 때 씁니다.

## 주의

- `config.js` 는 공개 파일입니다. `RELAY_SHARED_KEY` 같은 비밀값은 절대 넣지 마세요.
  브라우저는 세션 토큰(Bearer)만 씁니다.
- GitHub Pages 는 HTTPS 만 제공하므로 `RELAY_URL` 도 HTTPS(Render)여야 합니다.
