import { describe, it, expect } from "vitest"
import { getLinkedOrdinanceArticles, LinkedOrdinanceArticlesSchema, articleKey, scanLinkedOrdinanceArticles } from "./law-linkage.js"
import type { LawApiClient } from "../lib/api-client.js"

// 실측 모양: lnkOrdJoSearch, 법령조번호 오름차순, 100건/페이지. 하수도법 2,736건에서
// 첫 페이지는 제7조·제15조뿐이라 제27조 연계가 안 보였다 (2026-12 자치법규 비교 시범).
function row(lawJo: string, ordName: string, ordJo: string, seq: string) {
  return `<law><법령조번호>${lawJo}</법령조번호><자치법규일련번호>${seq}</자치법규일련번호><자치법규조번호>${ordJo}</자치법규조번호><시행일자>20260101</시행일자><법령명한글>하수도법</법령명한글><자치법규명>${ordName}</자치법규명></law>`
}
const pages: string[][] = [
  Array.from({ length: 100 }, (_, i) => row(i < 2 ? "제7조" : "제15조", `시${i} 하수도 사용 조례`, "제2조", String(1000 + i))),
  [
    ...Array.from({ length: 98 }, (_, i) => row("제15조", `군${i} 하수도 사용 조례`, "제2조", String(2000 + i))),
    row("제27조", "수원시 하수도 사용 조례", "제14조", "1957083"),
    row("제27조", "강릉시 하수도 사용 조례", "제12조", "2082013"),
  ],
  [
    row("제27조", "가평군 하수도 사용 조례", "제13조", "1697523"),
    row("제27조의2", "가평군 하수도 사용 조례", "제14조", "1697523"),
    ...Array.from({ length: 98 }, (_, i) => row("제61조", `구${i} 하수도 사용 조례`, "제20조", String(3000 + i))),
  ],
  Array.from({ length: 100 }, (_, i) => row("제65조", `도${i} 하수도 사용 조례`, "제16조", String(4000 + i))),
]
function client(calls: number[]) {
  return {
    fetchApi: async ({ extraParams }: { extraParams: { page: string } }) => {
      const p = Number(extraParams.page)
      calls.push(p)
      return `<lnkOrdJoSearch><totalCnt>400</totalCnt><page>${p}</page>${(pages[p - 1] ?? []).join("")}</lnkOrdJoSearch>`
    },
  } as unknown as LawApiClient
}

describe("articleKey", () => {
  it("조·가지 번호를 정렬 키로", () => {
    expect(articleKey("제27조")).toBe(2700)
    expect(articleKey("제27조의2")).toBe(2702)
    expect(articleKey("27")).toBe(2700)
    expect(articleKey("")).toBeUndefined()
  })
})

describe("scanLinkedOrdinanceArticles", () => {
  it("뒤 페이지의 대상 조만 모으고, 오름차순에서 대상을 지나면 멈춘다", async () => {
    const calls: number[] = []
    const r = await scanLinkedOrdinanceArticles(client(calls), { lawName: "하수도법", jo: "제27조" })
    expect(r.rows.map(x => x.자치법규일련번호)).toEqual(["1957083", "2082013", "1697523"])
    expect(r.complete).toBe(true)
    expect(calls).toEqual([1, 2, 3]) // 4페이지(제65조)는 안 받는다
  })
  it("제27조의2 는 제27조와 구분한다", async () => {
    const r = await scanLinkedOrdinanceArticles(client([]), { lawName: "하수도법", jo: "제27조의2" })
    expect(r.rows).toHaveLength(1)
  })
  it("region 으로 자치법규명을 거른다", async () => {
    const r = await scanLinkedOrdinanceArticles(client([]), { lawName: "하수도법", jo: "제27조", region: "가평군" })
    expect(r.rows.map(x => x.자치법규조번호)).toEqual(["제13조"])
  })
  it("상한에서 끊기면 complete=false", async () => {
    const r = await scanLinkedOrdinanceArticles(client([]), { lawName: "하수도법", jo: "제65조", maxPages: 2 })
    expect(r.complete).toBe(false)
  })
})

describe("get_linked_ordinance_articles: jo 지정", () => {
  it("한 줄 요약으로 싣는다", async () => {
    const r = await getLinkedOrdinanceArticles(client([]), LinkedOrdinanceArticlesSchema.parse({ query: "하수도법", jo: "제27조" }))
    const t = r.content[0].text
    expect(t).toContain("→ 조례 3개 (조문 연계 3건)")
    expect(t).toContain("- 수원시 하수도 사용 조례 제14조 ← 하수도법 제27조 (시행 20260101) [1957083]")
    expect(t).not.toContain("제15조")
  })
  it("jo 없으면 종전처럼 한 페이지", async () => {
    const calls: number[] = []
    const r = await getLinkedOrdinanceArticles(client(calls), LinkedOrdinanceArticlesSchema.parse({ query: "하수도법" }))
    expect(calls).toEqual([1])
    expect(r.content[0].text).toContain("총 400건")
  })
})

describe("formatLinkRowsCompact: 조례 하나에 한 줄", () => {
  it("같은 일련번호의 조문을 묶는다", async () => {
    const { formatLinkRowsCompact } = await import("./law-linkage.js")
    const t = formatLinkRowsCompact([
      { 법령명한글: "하수도법", 법령조번호: "제27조", 자치법규명: "수원시 하수도 사용 조례", 자치법규조번호: "제14조", 자치법규일련번호: "1957083", 시행일자: "20240716" },
      { 법령명한글: "하수도법", 법령조번호: "제27조", 자치법규명: "수원시 하수도 사용 조례", 자치법규조번호: "제15조", 자치법규일련번호: "1957083", 시행일자: "20240716" },
    ])
    expect(t).toBe("- 수원시 하수도 사용 조례 제14조·제15조 ← 하수도법 제27조 (시행 20240716) [1957083]")
  })
})

describe("scanLinkedOrdinanceArticles: 법률·시행령 행이 섞인 목록", () => {
  // 법률 행(제1~99조)이 먼저 오고 시행령 행이 뒤에 오는 모양
  function lawRow(law: string, jo: string, ord: string, seq: string) {
    return `<law><법령조번호>${jo}</법령조번호><자치법규일련번호>${seq}</자치법규일련번호><자치법규조번호>제22조</자치법규조번호><법령명한글>${law}</법령명한글><자치법규명>${ord}</자치법규명></law>`
  }
  const L = "국토의 계획 및 이용에 관한 법률", R = "국토의 계획 및 이용에 관한 법률 시행령"
  const mixed = [
    [...Array.from({ length: 99 }, (_, i) => lawRow(L, `제${i + 1}조`, `시${i} 도시계획 조례`, String(i))), lawRow(L, "제56조", "강릉시 도시계획 조례", "999")],
    [lawRow(R, "제55조", "강릉시 도시계획 조례", "2102673"), lawRow(R, "제56조", "강릉시 도시계획 조례", "2102673"), lawRow(R, "제57조", "수원시 도시계획 조례", "2102141")],
  ]
  const c = {
    fetchApi: async ({ extraParams }: { extraParams: { page: string } }) =>
      `<lnkOrdJoSearch><totalCnt>103</totalCnt>${(mixed[Number(extraParams.page) - 1] ?? []).join("")}</lnkOrdJoSearch>`,
  } as unknown as LawApiClient
  it("시행령을 물으면 법률 행이 대상 조를 지나도 멈추지 않고, 법률 행은 섞지 않는다", async () => {
    const r = await scanLinkedOrdinanceArticles(c, { lawName: R, jo: "제56조" })
    expect(r.rows.map(x => x.자치법규일련번호)).toEqual(["2102673"])
    expect(r.complete).toBe(true)
  })
  it("법률을 물으면 법률 제56조만", async () => {
    const r = await scanLinkedOrdinanceArticles(c, { lawName: L, jo: "제56조" })
    expect(r.rows.map(x => x.자치법규일련번호)).toEqual(["55", "999"])
  })
})
