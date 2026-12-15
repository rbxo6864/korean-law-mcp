# 규제혁신팀 포크 배포 안내

원 저장소(chrisryugj/korean-law-mcp v4.15.51)를 포크해 자치법규 비교용 수정을 더한 판이다.

## 이 포크에서 바뀐 점

| # | 도구 | 바뀐 점 |
|---|---|---|
| 1 | get_ordinance | 목차에 조번호를 붙인다 (`제19조 배수설비 준공검사`, 삭제조는 `제13조 삭제`) |
| 2 | get_ordinance | `jo` 에 조문 제목을 넣어도 찾는다 (`jo:"개발행위허가의 기준"`). 가운뎃점·띄어쓰기 차이 무시, 여럿 걸리면 후보 안내 |
| 3 | get_linked_ordinance_articles | `jo`(법령 조문)·`region`(지자체) 필터. 연계 목록을 서버가 끝까지 훑어 해당 조문만 한 줄씩 돌려준다 |
| 3 | get_delegated_ordinances | `jo`·`region` 이 있으면 같은 전수 훑기 사용 (종전엔 첫 100건만 봐서 뒤 조문이 늘 0건) |
| 4 | get_annexes | 이름이 정확히 같은 조례의 별표를 우선 (서울시 조례 별표 요청에 강남구 조례 별표가 나오던 문제) |

테스트: `npm test` 1,758건 통과, `npm run build` 성공. 법제처 실 API 확인은 배포 후 아래 "배포 후 점검"으로 한다.

## 1. 포크 만들기 (GitHub 웹)

1. https://github.com/chrisryugj/korean-law-mcp 에서 **Fork**
2. PC에서 포크를 받는다
   ```
   git clone https://github.com/<내 계정>/korean-law-mcp.git
   cd korean-law-mcp
   ```
3. 수정본 적용 (함께 받은 패치 파일)
   ```
   git am kcci-ordinance-fixes.patch
   git push
   ```

## 2. fly.io 배포 (PC 터미널, 처음 한 번)

1. flyctl 설치 — Windows PowerShell: `iwr https://fly.io/install.ps1 -useb | iex`
2. 로그인: `fly auth login` (카드 등록 필요할 수 있음)
3. 앱 만들기: `fly apps create kcci-korean-law-mcp`
   - 이름이 이미 있으면 다른 이름으로 만들고 `fly.kcci.toml` 의 `app` 도 같게 바꾼다
4. 배포: `fly deploy -c fly.kcci.toml`
5. 확인: `https://kcci-korean-law-mcp.fly.dev/health` 가 응답하면 성공

⚠️ `fly secrets set LAW_OC=...` 는 **하지 않는다.** 서버에 키가 없어야 주소를 아는 남이 우리 키를 못 쓴다.

## 3. claude.ai 커넥터 바꾸기

1. claude.ai 설정 → 커넥터 → 기존 `korean-law MCP` 제거
2. 커스텀 커넥터 추가, 주소:
   ```
   https://kcci-korean-law-mcp.fly.dev/mcp?oc=<법제처 OC 키>
   ```
3. 이 주소는 비밀번호처럼 다룬다 (공유 금지)

## 4. 배포 후 점검 (Claude 에게 그대로 시키면 됨)

- `get_ordinance(ordinSeq:"2116731")` → 목차에 `제19조 배수설비 준공검사` 가 보이는가
- `get_ordinance(ordinSeq:"2149501", jo:"개발행위허가의 기준")` → 서울시 도시계획 조례 제30조가 바로 나오는가
- `get_linked_ordinance_articles(query:"하수도법", jo:"제27조")` → 전국 조례 조문이 한 줄씩, "필요한 범위 확인" 표시
- `get_annexes(lawName:"서울특별시 도시계획 조례", query:"개발행위허가 기준")` → 개발행위허가 기준 별표 본문

## 원 저장소 업데이트 따라가기

```
git remote add upstream https://github.com/chrisryugj/korean-law-mcp.git
git fetch upstream && git merge upstream/main
npm test && fly deploy -c fly.kcci.toml
```
충돌이 나면 Claude Code 에게 "upstream 병합 충돌 해결해줘" 로 맡긴다.
