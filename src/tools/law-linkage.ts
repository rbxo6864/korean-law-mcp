/**
 * 법령-자치법규 연계(Linkage) 도구 4종
 * - get_linked_ordinances: 자치법규와 연계된 법령 식별 목록
 * - get_linked_ordinance_articles: 법령-자치법규 조문 연계
 * - get_delegated_laws: 위임 연계 자치법규 (조회 페이지 안에서 필터)
 * - get_linked_laws_from_ordinance: 법령과 연계된 자치법규 식별 목록
 */

import { z } from "zod"
import type { LawApiClient } from "../lib/api-client.js"
import { truncateResponse } from "../lib/schemas.js"
import { extractTag } from "../lib/xml-parser.js"
import { formatToolError } from "../lib/errors.js"

// === 스키마 ===

const baseLinkageSchema = z.object({
  query: z.string().describe("검색 키워드"),
  display: z.number().min(1).max(100).default(20).describe("결과 개수 (기본:20, 최대:100)"),
  page: z.number().min(1).default(1).describe("페이지 번호 (기본:1)"),
  apiKey: z.string().optional().describe("법제처 Open API 인증키(OC)")
})

export const LinkedOrdinancesSchema = baseLinkageSchema.extend({
  query: z.string().describe("법령명 (예: '국민건강보험법')")
})
export const LinkedOrdinanceArticlesSchema = baseLinkageSchema.extend({
  query: z.string().describe("법령명 (예: '국민건강보험법')"),
  jo: z.string().optional().describe("이 법령 조문에 연결된 조례 조문만 (예: '제27조', '제10조의2'). 지정하면 연계 목록 전체를 서버에서 훑어 거른다"),
  region: z.string().optional().describe("자치법규명에 이 지자체명이 든 것만 (예: '수원시', '서울특별시')"),
  compact: z.boolean().optional().describe("한 행 한 줄 요약 (조례명·조문 ← 법령 조문·시행일·일련번호). jo·region 지정 시 기본 true"),
})
export const DelegatedLawsSchema = baseLinkageSchema.extend({
  // 실측: lnkDep은 서버측 검색 필터가 없다(query 무시, 전체 덤프+페이징만).
  // 조회 페이지 내 클라이언트 필터만 가능 — 법령 기준 연계는 get_linked_ordinance_articles 권장.
  query: z.string().describe("필터 키워드(법령명 등) — ⚠️ 법제처가 이 목록의 서버측 검색을 지원하지 않아 조회 페이지 내 부분 필터만 됩니다. 법령 기준 자치법규 연계는 get_linked_ordinance_articles 사용 권장")
})
export const LinkedLawsFromOrdinanceSchema = baseLinkageSchema.extend({
  query: z.string().describe("자치법규명 (예: '서울특별시 주차장 설치 및 관리 조례')")
})

// === 범용 XML 파서 (응답 구조 미확정 대응) ===

export function parseLinkageXML(xml: string, rootTag: string, itemTag: string) {
  // 루트 태그는 대소문자 무시로 매칭 — 실측상 lnkDepSearch·lnkOrdJoSearch처럼
  // 소문자로 시작해, 대문자 시작을 가정한 종전 코드는 3/4 타깃에서 루트 매칭에
  // 실패해 매 호출 0건(NOT_FOUND)이었다.
  const rootRegex = new RegExp(`<${rootTag}[^>]*>([\\s\\S]*?)<\\/${rootTag}>`, "i")
  const rootMatch = xml.match(rootRegex)
  if (!rootMatch) return { totalCnt: 0, page: 1, items: [] as Record<string, string>[] }

  const content = rootMatch[1]
  const totalCnt = parseInt(extractTag(content, "totalCnt") || "0", 10)
  const page = parseInt(extractTag(content, "page") || "1", 10)

  const itemRegex = new RegExp(`<${itemTag}[^>]*>([\\s\\S]*?)<\\/${itemTag}>`, "g")
  const items: Record<string, string>[] = []
  let match
  while ((match = itemRegex.exec(content)) !== null) {
    const fields: Record<string, string> = {}
    // 일반 태그
    const fieldRe = /<([^/>\s]+)>([^<]*)<\/\1>/g
    let fm
    while ((fm = fieldRe.exec(match[1])) !== null) fields[fm[1]] = fm[2].trim()
    // CDATA
    const cdataRe = /<([^/>\s]+)><!\[CDATA\[([\s\S]*?)\]\]><\/\1>/g
    while ((fm = cdataRe.exec(match[1])) !== null) fields[fm[1]] = fm[2].trim()
    if (Object.keys(fields).length > 0) items.push(fields)
  }
  return { totalCnt, page, items }
}

export function formatItems(items: Record<string, string>[]): string {
  return items.map((item, i) => {
    const lines = Object.entries(item).filter(([, v]) => v).map(([k, v]) => `  ${k}: ${v}`)
    return `${i + 1}. ${lines.join('\n')}`
  }).join('\n\n')
}

// === 조문 연계 전수 훑기 (lnkLsOrdJo) ===
// 실측(2026-12): query=하수도법 → 2,736건, 법령조번호 오름차순. 서버측 조문 필터가 없어
// 첫 페이지만 보면 앞 조문(제7조·제15조)만 보이고 제27조 연계는 영영 안 보였다.

/** "제27조"·"제10조의2" → 2700·1002. 해석 불가면 undefined */
export function articleKey(label: string | undefined): number | undefined {
  const m = String(label ?? "").replace(/\s+/g, "").match(/^(?:제)?(\d+)(?:조)?(?:의(\d+))?/)
  return m ? Number(m[1]) * 100 + (m[2] ? Number(m[2]) : 0) : undefined
}

export interface LinkScanOptions {
  lawName: string
  jo?: string
  region?: string
  apiKey?: string
  /** 최대 페이지(100건/페이지). 기본 LINK_SCAN_MAX_PAGES 또는 30 */
  maxPages?: number
}

export interface LinkScanResult {
  rows: Record<string, string>[]
  totalCnt: number
  pagesFetched: number
  /** 대상 범위를 끝까지 봤는가 (false 면 상한에서 끊김) */
  complete: boolean
}

export async function scanLinkedOrdinanceArticles(apiClient: LawApiClient, opt: LinkScanOptions): Promise<LinkScanResult> {
  const envMax = Number(process.env.LINK_SCAN_MAX_PAGES)
  const maxPages = opt.maxPages ?? (Number.isInteger(envMax) && envMax > 0 ? envMax : 30)
  const target = opt.jo ? articleKey(opt.jo) : undefined
  const regionKey = opt.region?.replace(/\s+/g, "")
  const rows: Record<string, string>[] = []
  let totalCnt = 0
  let pagesFetched = 0
  let complete = false
  // 연계 목록에는 법률·시행령·시행규칙 행이 섞여 온다 (실측: '국토의 계획 및 이용에 관한 법률' 17,970건).
  // 조 번호 정렬도 법령별이다 — 법률 제58조를 지났다고 멈추면 시행령 행을 못 본 채 '없음'이 된다.
  // 그래서 (1) jo 가 있으면 법령명이 질의와 정확히 같은 행만 고르고 (2) 조기 종료는 그 법령 행만으로 판단한다.
  const squash = (s: string) => s.replace(/\s+/g, "")
  const wantLaw = squash(opt.lawName)
  let sawExactLaw = false
  let ascending = true
  let lastKey = -1

  for (let page = 1; page <= maxPages; page++) {
    const xml = await apiClient.fetchApi({
      endpoint: "lawSearch.do",
      target: "lnkLsOrdJo",
      extraParams: { query: opt.lawName, display: "100", page: String(page) },
      apiKey: opt.apiKey,
    })
    let parsed = parseLinkageXML(xml, "lnkOrdJoSearch", "law")
    if (parsed.totalCnt === 0 && parsed.items.length === 0) parsed = parseLinkageXML(xml, "LawSearch", "law")
    pagesFetched = page
    totalCnt = parsed.totalCnt
    if (parsed.items.length === 0) { complete = true; break }

    let passedTarget = false
    for (const it of parsed.items) {
      const isExactLaw = squash(String(it.법령명한글 ?? "")) === wantLaw
      if (isExactLaw) sawExactLaw = true
      const k = articleKey(it.법령조번호)
      if (isExactLaw && k !== undefined) {
        if (k < lastKey) ascending = false
        lastKey = Math.max(lastKey, k)
        if (target !== undefined && k > target) passedTarget = true
      }
      if (target !== undefined && (k !== target || !isExactLaw)) continue
      if (regionKey && !String(it.자치법규명 ?? "").replace(/\s+/g, "").includes(regionKey)) continue
      rows.push(it)
    }
    if (page * 100 >= totalCnt) { complete = true; break }
    // 질의 법령의 행이 오름차순이고 이 페이지에서 대상 조를 넘었으면 뒤에는 그 법령의 대상 조가 없다
    if (target !== undefined && sawExactLaw && ascending && passedTarget) { complete = true; break }
  }
  return { rows, totalCnt, pagesFetched, complete }
}

/** 조례 하나에 한 줄: "- 수원시 하수도 사용 조례 제5조·제14조·제15조 ← 하수도법 제27조 (시행 20240716) [1957083]"
 *  실측(하수도법 제27조): 420행이 조례 146개로 묶여 응답이 1/3로 준다. */
export function formatLinkRowsCompact(rows: Record<string, string>[]): string {
  const groups = new Map<string, { r: Record<string, string>, ordJos: string[], lawJos: string[] }>()
  for (const r of rows) {
    const key = r.자치법규일련번호 || `${r.자치법규명}|${r.시행일자}`
    const g = groups.get(key) ?? { r, ordJos: [], lawJos: [] }
    if (r.자치법규조번호 && !g.ordJos.includes(r.자치법규조번호)) g.ordJos.push(r.자치법규조번호)
    if (r.법령조번호 && !g.lawJos.includes(r.법령조번호)) g.lawJos.push(r.법령조번호)
    groups.set(key, g)
  }
  return [...groups.values()].map(({ r, ordJos, lawJos }) => {
    const law = [r.법령명한글, lawJos.join("·")].filter(Boolean).join(" ")
    const ord = [r.자치법규명, ordJos.join("·")].filter(Boolean).join(" ")
    const meta = [r.시행일자 ? `시행 ${r.시행일자}` : "", r.제개정구분명].filter(Boolean).join(", ")
    return `- ${ord} ← ${law}${meta ? ` (${meta})` : ""}${r.자치법규일련번호 ? ` [${r.자치법규일련번호}]` : ""}`
  }).join("\n")
}

/** 묶인 조례 수 (일련번호 기준) */
export function countLinkedOrdinances(rows: Record<string, string>[]): number {
  return new Set(rows.map(r => r.자치법규일련번호 || `${r.자치법규명}|${r.시행일자}`)).size
}

// === 공통 핸들러 ===

interface LinkageConfig {
  target: string
  primaryRoot: string
  fallbackRoot: string
  title: string
  emptyMsg: string
  scopeNote?: string
  /** 서버가 query 필터를 지원하지 않는 전체 덤프 타깃 (실측: lnkDep 총 10만+건, query 무시) */
  serverFilterless?: boolean
}

type LinkageInput = z.infer<typeof baseLinkageSchema>

async function handleLinkage(apiClient: LawApiClient, input: LinkageInput, cfg: LinkageConfig) {
  try {
    const xml = await apiClient.fetchApi({
      endpoint: "lawSearch.do",
      target: cfg.target,
      extraParams: {
        query: String(input.query),
        // 필터 미지원 타깃은 클라이언트 필터 풀을 최대로 (API 상한 100)
        display: cfg.serverFilterless ? "100" : String(input.display || 20),
        page: String(input.page || 1),
      },
      apiKey: input.apiKey,
    })

    let result = parseLinkageXML(xml, cfg.primaryRoot, "law")
    if (result.totalCnt === 0 && result.items.length === 0) {
      result = parseLinkageXML(xml, cfg.fallbackRoot, "law")
    }

    if (result.items.length === 0) {
      return {
        content: [{ type: "text", text: truncateResponse(`[NOT_FOUND] '${input.query}' ${cfg.emptyMsg}\n⚠️ LLM은 연계 정보를 추측/생성하지 마세요.`) }],
        isError: true
      }
    }

    if (cfg.serverFilterless) {
      // 서버가 query를 무시하고 전체 목록을 돌려주는 타깃 — 조회분을 그대로 내보내면
      // 무관한 행들이 "검색 결과"로 위장된다. 조회 페이지 내 클라이언트 필터 + 한계 명시.
      const qKey = String(input.query).replace(/\s+/g, "")
      const fetched = result.items.length
      const matched = qKey
        ? result.items.filter(it => Object.values(it).some(v => v.replace(/\s+/g, "").includes(qKey)))
        : result.items

      const scopeNote = `⚠️ 법제처가 이 목록(서버 전체 ${result.totalCnt}건)의 검색 필터를 지원하지 않아, 조회한 ${result.page}페이지(${fetched}건) 안에서만 '${input.query}'를 필터했습니다 — 전수 결과가 아닙니다.\n` +
        `💡 법령 기준 자치법규 연계는 서버 필터가 지원되는 execute_tool(tool_name="get_linked_ordinance_articles", params={query:"법령명"})를 사용하세요.`

      if (matched.length === 0) {
        return {
          content: [{ type: "text", text: truncateResponse(`[NOT_FOUND] 조회한 ${result.page}페이지(${fetched}건) 내 '${input.query}' 매칭 없음.\n${scopeNote}`) }],
          isError: true
        }
      }
      let output = `${cfg.title} (조회 ${result.page}페이지 ${fetched}건 중 '${input.query}' 매칭 ${matched.length}건)\n\n`
      output += formatItems(matched)
      output += `\n\n${scopeNote}`
      return { content: [{ type: "text", text: truncateResponse(output) }] }
    }

    let output = `${cfg.title} (총 ${result.totalCnt}건, ${result.page}페이지)\n`
    output += `검색어: ${input.query}\n`
    if (cfg.scopeNote) output += `${cfg.scopeNote}\n`
    output += "\n"
    output += formatItems(result.items)
    return { content: [{ type: "text", text: truncateResponse(output) }] }
  } catch (error) {
    return formatToolError(error, cfg.title)
  }
}

// === 도구 함수 ===

export const getLinkedOrdinances = (apiClient: LawApiClient, input: LinkageInput) =>
  handleLinkage(apiClient, input, {
    target: "lnkLs", primaryRoot: "LawSearch", fallbackRoot: "LnkLsSearch",
    title: "자치법규와 연계된 법령 목록", emptyMsg: "연계 법령 목록이 없습니다.",
    scopeNote: "ℹ️ 이 목록은 연계된 법령의 식별정보입니다. 조례명·조문 대응은 execute_tool(tool_name=\"get_linked_ordinance_articles\", params={query:\"법령명\"})로 확인하세요."
  })

type LinkedArticlesInput = z.infer<typeof LinkedOrdinanceArticlesSchema>

async function getLinkedOrdinanceArticlesFiltered(apiClient: LawApiClient, input: LinkedArticlesInput) {
  try {
    const r = await scanLinkedOrdinanceArticles(apiClient, { lawName: input.query, jo: input.jo, region: input.region, apiKey: input.apiKey })
    const scope = [input.jo, input.region].filter(Boolean).join(" · ")
    const coverage = r.complete
      ? `연계 목록 ${r.totalCnt}건 중 필요한 범위(${r.pagesFetched}페이지)를 모두 확인`
      : `⚠️ 연계 목록 ${r.totalCnt}건 중 앞 ${r.pagesFetched * 100}건까지만 확인 (상한) — 전수 결과가 아닙니다`
    if (r.rows.length === 0) {
      return {
        content: [{ type: "text", text: `[${r.complete ? "NOT_FOUND" : "UNCONFIRMED"}] '${input.query}' ${scope} 에 연결된 조례 조문이 없습니다.\n${coverage}\nℹ️ 법제처 연계 DB에 없는 지자체도 있다 — 없다고 단정하기 전 search_ordinance 로 조례를 직접 확인할 것.` }],
        isError: true,
      }
    }
    const compact = input.compact ?? true
    const page = input.page || 1
    const size = input.display || 20
    const shown = compact ? r.rows : r.rows.slice((page - 1) * size, page * size)
    let out = `법령-자치법규 조문 연계: ${input.query} ${scope} → 조례 ${countLinkedOrdinances(r.rows)}개 (조문 연계 ${r.rows.length}건)\n${coverage}\n\n`
    out += compact ? formatLinkRowsCompact(shown) : formatItems(shown)
    out += `\n\n💡 조문 본문: execute_tool(tool_name="get_ordinance", params={ordinSeq:"[ ] 안 번호", jo:"조문번호 또는 제목"})`
    return { content: [{ type: "text", text: truncateResponse(out) }] }
  } catch (error) {
    return formatToolError(error, "법령-자치법규 조문 연계")
  }
}

export const getLinkedOrdinanceArticles = (apiClient: LawApiClient, input: LinkageInput | LinkedArticlesInput) =>
  ("jo" in input && input.jo) || ("region" in input && input.region) || ("compact" in input && input.compact)
    ? getLinkedOrdinanceArticlesFiltered(apiClient, input as LinkedArticlesInput)
    : handleLinkage(apiClient, input, {
    // 실측 루트는 lnkOrdJoSearch (LnkLsOrdJoSearch 아님 — 이름 자체가 달랐다)
    target: "lnkLsOrdJo", primaryRoot: "lnkOrdJoSearch", fallbackRoot: "LawSearch",
    title: "법령-자치법규 조문 연계", emptyMsg: "조문 연계 결과가 없습니다."
  })

export const getDelegatedLaws = (apiClient: LawApiClient, input: LinkageInput) =>
  handleLinkage(apiClient, input, {
    // 실측 루트는 lnkDepSearch — 종전 대문자 가정(LnkDepSearch)으로 매 호출 0건이었다
    target: "lnkDep", primaryRoot: "lnkDepSearch", fallbackRoot: "LawSearch",
    title: "위임 연계 자치법규 목록", emptyMsg: "위임 연계 자치법규가 없습니다.",
    serverFilterless: true
  })

export const getLinkedLawsFromOrdinance = (apiClient: LawApiClient, input: LinkageInput) =>
  handleLinkage(apiClient, input, {
    // 실측 루트는 OrdinSearch (LnkOrdSearch 아님)
    target: "lnkOrd", primaryRoot: "OrdinSearch", fallbackRoot: "LawSearch",
    title: "법령과 연계된 자치법규 목록", emptyMsg: "연계 자치법규 목록이 없습니다.",
    scopeNote: "ℹ️ 이 목록은 연계된 자치법규의 식별정보입니다. 근거 법령은 execute_tool(tool_name=\"get_ordinance\", params={ordinSeq:\"자치법규일련번호\"}) 본문에서 확인하세요."
  })
