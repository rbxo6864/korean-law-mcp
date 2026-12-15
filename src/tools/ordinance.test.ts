import { describe, it, expect } from "vitest"
import { getOrdinance, GetOrdinanceSchema } from "./ordinance.js"
import type { LawApiClient } from "../lib/api-client.js"

// 2026-09-23 리뷰 D11: 실측 자치법규 본문(target=ordin, MST=1589887) 축약. 자치법규기본정보는 원문 그대로다.
// 공포일자는 최신 공포본(일부개정)의 날짜인데 "제정일"로 찍혀 제정일을 잘못 알렸다.
const ORDIN_JSON = JSON.stringify({
  LawService: {
    자치법규기본정보: {
      자치법규명: "서울특별시 강남구 민영주차장 설치자금 융자 및 보조금 시행규칙",
      지자체기관명: "서울특별시 강남구",
      시행일자: "20210416",
      제개정정보: "일부개정",
      담당부서명: "교통행정과 주차시설팀",
      공포일자: "20210416",
    },
    조문: {
      조: [
        { 조문번호: ["000100", "000100"], 조제목: "목적", 조내용: "제1조(목적) 이 규칙은 …" },
        { 조문번호: ["000200", "000200"], 조제목: "심의위원회 구성", 조내용: "제2조(심의위원회 구성) …" },
      ],
    },
  },
})

describe("getOrdinance: 공포일자를 제정일로 표기하지 않는다 (D11)", () => {
  it("공포일과 제개정 구분을 함께 싣는다", async () => {
    const client = { getOrdinance: async () => ORDIN_JSON } as unknown as LawApiClient
    const r = await getOrdinance(client, GetOrdinanceSchema.parse({ ordinSeq: "1589887" }))
    const t = r.content[0].text
    expect(t).toContain("공포일: 20210416")
    expect(t).toContain("제개정: 일부개정")
    expect(t).not.toContain("제정일:")
  })
})

describe("getOrdinance: 조례명·숫자 조 번호", () => {
  it("query 로 찾아 같은 이름의 일련번호로 받고, jo='2' 도 받는다", async () => {
    const asked: string[] = []
    const client = {
      searchOrdinance: async () => `<OrdinSearch><totalCnt>2</totalCnt><law><자치법규일련번호>111</자치법규일련번호><자치법규명>서울특별시 강남구 민영주차장 설치자금 융자 및 보조금 지원 조례</자치법규명></law><law><자치법규일련번호>1589887</자치법규일련번호><자치법규명>서울특별시 강남구 민영주차장 설치자금 융자 및 보조금 시행규칙</자치법규명></law></OrdinSearch>`,
      getOrdinance: async (seq: string) => { asked.push(seq); return ORDIN_JSON },
    } as unknown as LawApiClient
    const r = await getOrdinance(client, GetOrdinanceSchema.parse({ query: "서울특별시 강남구 민영주차장 설치자금 융자 및 보조금 시행규칙", jo: "2" }))
    expect(asked[0]).toBe("1589887")
    expect(r.content[0].text).toContain("심의위원회 구성")
    expect(r.content[0].text).not.toContain("제1조(목적)")
  })
})

// 2026-12 자치법규 비교 시범(서울특별시 하수도 사용 조례 ordinSeq 2116731)에서 확인:
// 목차에 조번호가 없어 '배수설비 준공검사'가 몇 조인지 추측 호출을 7번 했다.
const BIG_JSON = JSON.stringify({
  LawService: {
    자치법규기본정보: { 자치법규명: "서울특별시 하수도 사용 조례", 지자체기관명: "서울특별시", 공포일자: "20260330", 시행일자: "20260330" },
    조문: {
      조: [
        ...Array.from({ length: 12 }, (_, i) => ({ 조문번호: [`00${String(i + 1).padStart(2, "0")}00`], 조제목: `조문${i + 1}`, 조내용: `제${i + 1}조(조문${i + 1}) …` })),
        { 조문번호: ["001300"], 조내용: "제13조 삭제 <2012.5.22>" },
        { 조문번호: ["001400"], 조내용: "제3장 배수설비의 설치ㆍ관리" },
        { 조문번호: ["001400"], 조제목: "배수설비의 설치", 조내용: "제14조(배수설비의 설치) …" },
        { 조문번호: ["001900"], 조제목: "배수설비 준공검사", 조내용: "제19조(배수설비 준공검사) ① 법 제27조제5항에 따라 …" },
        { 조문번호: ["002000"], 조제목: "배수설비의 유지ㆍ관리", 조내용: "제20조(배수설비의 유지ㆍ관리) …" },
        { 조문번호: ["002002"], 조제목: "사용개시 등의 신고", 조내용: "제20조의2(사용개시 등의 신고) …" },
        ...Array.from({ length: 6 }, (_, i) => ({ 조문번호: [`00${30 + i}00`], 조제목: `기타${i}`, 조내용: `제${30 + i}조(기타${i}) …` })),
      ],
    },
  },
})

describe("getOrdinance: 목차 조번호·조문 제목 조회", () => {
  const asked: Array<string | undefined> = []
  const client = { getOrdinance: async (_s: string, jo?: string) => { asked.push(jo); return BIG_JSON } } as unknown as LawApiClient

  it("목차 각 줄에 조번호를 붙이고 삭제조도 번호로 남긴다", async () => {
    const t = (await getOrdinance(client, GetOrdinanceSchema.parse({ ordinSeq: "2116731" }))).content[0].text
    expect(t).toContain("제19조 배수설비 준공검사")
    expect(t).toContain("제20조의2 사용개시 등의 신고")
    expect(t).toContain("제13조 삭제")
    expect(t).toContain("[제3장 배수설비의 설치ㆍ관리]")
    expect(t).not.toContain("제14조 제3장")
  })

  it("jo 에 조문 제목을 주면 그 조를 돌려주고, 제목은 API JO 로 넘기지 않는다", async () => {
    asked.length = 0
    const t = (await getOrdinance(client, GetOrdinanceSchema.parse({ ordinSeq: "2116731", jo: "배수설비 준공검사" }))).content[0].text
    expect(asked[0]).toBeUndefined()
    expect(t).toContain("제19조(배수설비 준공검사) ① 법 제27조제5항")
    expect(t).not.toContain("제14조(배수설비의 설치)")
  })

  it("가운뎃점·띄어쓰기 표기가 달라도 제목으로 찾는다", async () => {
    const t = (await getOrdinance(client, GetOrdinanceSchema.parse({ ordinSeq: "2116731", jo: "배수설비의 유지·관리" }))).content[0].text
    expect(t).toContain("제20조(배수설비의 유지ㆍ관리)")
  })

  it("'제19조(배수설비 준공검사)'처럼 번호+제목이면 번호로 찾는다", async () => {
    asked.length = 0
    const t = (await getOrdinance(client, GetOrdinanceSchema.parse({ ordinSeq: "2116731", jo: "제19조(배수설비 준공검사)" }))).content[0].text
    expect(asked[0]).toBe("001900")
    expect(t).toContain("제19조(배수설비 준공검사)")
  })

  it("제목 부분 일치가 여럿이면 후보를 알리고 모두 싣는다", async () => {
    const t = (await getOrdinance(client, GetOrdinanceSchema.parse({ ordinSeq: "2116731", jo: "배수설비" }))).content[0].text
    expect(t).toContain("3개 조문이 걸렸습니다")
    expect(t).toContain("제14조(배수설비의 설치)")
  })

  it("없는 제목이면 번호 붙은 목차를 준다", async () => {
    const t = (await getOrdinance(client, GetOrdinanceSchema.parse({ ordinSeq: "2116731", jo: "주차장 설치" }))).content[0].text
    expect(t).toContain("조문을 찾을 수 없습니다")
    expect(t).toContain("제19조 배수설비 준공검사")
  })
})
