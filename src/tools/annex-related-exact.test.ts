import { describe, it, expect } from "vitest"
import { filterByRelatedLawName, findMatchingAnnex } from "./annex-select.js"

// 2026-12 시범: get_annexes(lawName="서울특별시 도시계획 조례", bylSeq="000100")가
// 강남구 조례(시행 20270101)의 별표 1 「재상정금지 예외기준」을 돌려줬다.
const list = [
  { 별표번호: "000100", 별표명: "도시계획위원회 재상정금지 예외기준(제8조제3항 관련)", 별표종류: "별표", 관련자치법규명: "서울특별시 강남구 도시계획 조례", 자치법규시행일자: "20270101" },
  { 별표번호: "000100", 별표명: "개발행위허가 기준(제30조 관련)", 별표종류: "별표", 관련자치법규명: "서울특별시 도시계획 조례", 자치법규시행일자: "20260713" },
  { 별표번호: "000100", 별표명: "개발행위허가 접수대장", 별표종류: "서식", 관련자치법규명: "서울특별시 도시계획 조례 시행규칙", 자치법규시행일자: "20241014" },
]

describe("filterByRelatedLawName: 이름이 정확히 같은 법규 우선", () => {
  it("자치구 동명 조례·시행규칙을 걸러 낸다", () => {
    const r = filterByRelatedLawName(list, "서울특별시 도시계획 조례")
    expect(r).toHaveLength(1)
    expect(findMatchingAnnex(r, "000100", "1")?.별표명).toBe("개발행위허가 기준(제30조 관련)")
  })
  it("정확히 같은 이름이 없으면 종전 단어 점수", () => {
    const r = filterByRelatedLawName(list, "서울 도시계획 조례")
    expect(r.length).toBeGreaterThan(1)
  })
})
