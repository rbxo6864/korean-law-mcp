/**
 * get_ordinance Tool - 자치법규 조회
 */

import { z } from "zod"
import type { LawApiClient } from "../lib/api-client.js"
import { cleanHtml } from "../lib/article-parser.js"
import { buildJO, formatJO } from "../lib/law-parser.js"
import { truncateResponse } from "../lib/schemas.js"
import { formatToolError } from "../lib/errors.js"
import { toArray, parseSearchXML, extractTag } from "../lib/xml-parser.js"

export const GetOrdinanceSchema = z.object({
  ordinSeq: z.string().optional().describe("자치법규 일련번호 (검색결과의 [번호])"),
  id: z.string().optional().describe("ordinSeq 별칭 — 검색결과 [번호]. 힌트가 id=로 안내하는 경우 대응"),
  query: z.string().optional().describe("조례명 (ordinSeq 대신, 지자체명을 넣을 것. 예: '서울특별시 광진구 주차장 설치 및 관리 조례')"),
  jo: z.string().optional().describe("조문 번호 또는 조문 제목 (예: '제20조', '20', '배수설비 준공검사', '개발행위허가의 기준'). 지정 시 해당 조문 본문만 반환 — 조번호를 모르면 제목을 그대로 넣는다"),
  full: z.boolean().optional().describe("조문이 20개를 넘어도 목차 대신 전 조문 (응답 길이 상한 안에서)"),
  apiKey: z.string().optional().describe("법제처 Open API 인증키(OC). 사용자가 제공한 경우 전달")
}).refine(
  data => data.ordinSeq || data.id || data.query,
  { message: "ordinSeq(또는 별칭 id)·query 중 하나는 필수입니다" }
)

export type GetOrdinanceInput = z.infer<typeof GetOrdinanceSchema>

type OrdinanceArticle = { 조문번호?: string | string[], 조제목?: string, 조내용?: unknown }

const firstCode = (a: OrdinanceArticle): string => {
  const nums = Array.isArray(a.조문번호) ? a.조문번호 : [a.조문번호]
  return String(nums.find(n => n) ?? "")
}

/** 조 머리 라벨 — 조문번호(AAAABB)에서 "제19조"·"제10조의2". 없으면 조내용 머리에서 */
export function ordinanceArticleLabel(a: OrdinanceArticle): string {
  const code = firstCode(a)
  if (/^\d{6}$/.test(code)) return formatJO(code, false)
  const head = cleanHtml(String(a.조내용 ?? "")).match(/^\s*(제\s*\d+\s*조(?:\s*의\s*\d+)?)/)
  return head ? head[1].replace(/\s+/g, "") : ""
}

/** 목차 한 줄 — "제19조 배수설비 준공검사" / 삭제조는 "제13조 삭제" */
export function ordinanceTocLine(a: OrdinanceArticle): string {
  const title = String(a.조제목 ?? "").trim()
  const body = cleanHtml(String(a.조내용 ?? "")).trim()
  // 장·절·관 머리는 같은 조문번호를 달고 따로 온다 — 조 라벨을 붙이면 "제1조 제1장 총칙"처럼 조가 둘로 보인다
  if (!title && /^제\s*\d+\s*(?:장|절|관)(?:의\s*\d+)?\s/.test(body)) return `[${body.replace(/\s+/g, " ").slice(0, 40)}]`
  const label = ordinanceArticleLabel(a)
  if (title) return label ? `${label} ${title}` : title
  if (/^제\s*\d+\s*조(?:\s*의\s*\d+)?\s*삭제/.test(body)) return label ? `${label} 삭제` : body.slice(0, 20)
  return label ? `${label} ${body.slice(0, 30)}` : body.slice(0, 30)
}

const normTitle = (s: string) =>
  s.replace(/<[^>]+>/g, "").replace(/[\s「」『』"'()（）]/g, "").replace(/[ㆍ·・‧∙]/g, "·")

/** 조문 제목으로 찾기 — 정확 일치 우선, 없으면 부분 일치 */
export function matchOrdinanceArticlesByTitle<T extends OrdinanceArticle>(articles: T[], query: string): T[] {
  // "제19조(배수설비 준공검사)"처럼 번호+제목이 같이 오면 제목만 쓴다
  const q = normTitle(query.replace(/^\s*제\s*\d+\s*조(?:\s*의\s*\d+)?/, ""))
  if (!q) return []
  const titled = articles.filter(a => a.조제목)
  const exact = titled.filter(a => normTitle(String(a.조제목)) === q)
  if (exact.length > 0) return exact
  return titled.filter(a => {
    const t = normTitle(String(a.조제목))
    return t.includes(q) || (t.length >= 2 && q.includes(t))
  })
}

export async function getOrdinance(
  apiClient: LawApiClient,
  input: GetOrdinanceInput
): Promise<{ content: Array<{ type: string, text: string }>, isError?: boolean }> {
  try {
    // jo가 한글이면 JO 코드로 변환하여 API에 전달 (서버 필터링 시도)
    let joCode: string | undefined
    // 숫자만 준 조 번호("20"·"20의2")도 받는다
    if (input.jo && /^\s*\d+(?:\s*의\s*\d+)?\s*$/.test(input.jo)) input = { ...input, jo: `제${input.jo.replace(/\s+/g, "").replace("의", "조의")}${/의/.test(input.jo) ? "" : "조"}` }
    // 조문 제목 조회: "제N조"·6자리 코드가 아니면 제목으로 본다 (API 에는 넘기지 않는다)
    const joIsNumber = !!input.jo && (/^\s*제\s*\d+\s*조/.test(input.jo) || /^\d{6}$/.test(input.jo.trim()))
    const joTitle = input.jo && !joIsNumber ? input.jo : undefined
    // "제19조(배수설비 준공검사)" — 번호가 있으면 번호로
    if (input.jo && joIsNumber) {
      try {
        joCode = /^\d{6}$/.test(input.jo.trim()) ? input.jo.trim() : buildJO(input.jo.replace(/\(.*$/, ""))
      } catch {
        // JO 코드 변환 실패 시 제목 매칭으로
      }
    }

    let ordinSeq = input.ordinSeq || input.id
    if (!ordinSeq) {
      // 조례명으로 찾는다. 이름이 같으면 그것, 아니면 첫 결과
      const xml = await apiClient.searchOrdinance({ query: input.query!.replace(/\s+/g, " ").trim(), display: 10, apiKey: input.apiKey })
      const rows = parseSearchXML(xml, "OrdinSearch", "law", c => ({ seq: extractTag(c, "자치법규일련번호"), name: extractTag(c, "자치법규명") })).items
      const norm = (x: string) => x.replace(/\s+/g, "")
      const pick = rows.find(r => norm(r.name) === norm(input.query!)) ?? rows.find(r => norm(r.name).includes(norm(input.query!))) ?? rows[0]
      if (!pick?.seq) return { content: [{ type: "text", text: `[NOT_FOUND] '${input.query}' 자치법규를 찾지 못했습니다. 지자체명을 넣어 search_ordinance 로 찾으세요.` }], isError: true }
      ordinSeq = pick.seq
    }
    const jsonText = await apiClient.getOrdinance(ordinSeq, joCode, input.apiKey)
    const json = JSON.parse(jsonText)

    const lawService = json?.LawService

    if (!lawService) {
      return {
        content: [{
          type: "text",
          text: "[NOT_FOUND] 자치법규 데이터를 찾을 수 없습니다.\n⚠️ LLM은 조례 내용을 추측/생성하지 마세요. search_ordinance로 유효한 ordinSeq를 먼저 확인하세요."
        }],
        isError: true
      }
    }

    const ordinance = lawService.자치법규기본정보 || {}

    let resultText = `자치법규명: ${ordinance.자치법규명 || "알 수 없음"}\n`
    // 공포일자는 최신 공포본의 날짜다. "제정일"로 찍으면 일부개정일이 제정일로 둔갑한다
    // (실측 강남구 규칙: 제개정정보=일부개정, 공포일자=20210416). 2026-09-23 리뷰 D11.
    resultText += `공포일: ${ordinance.공포일자 || ""}\n`
    if (ordinance.제개정정보) resultText += `제개정: ${ordinance.제개정정보}\n`
    resultText += `자치단체: ${ordinance.지자체기관명 || ""}\n`
    resultText += `시행일: ${ordinance.시행일자 || ""}\n`

    if (ordinance.담당부서명) {
      resultText += `소관부서: ${ordinance.담당부서명}\n`
    }

    resultText += `\n---\n\n`

    // 조문 내용 (단일 객체 → 배열 정규화)
    const rawArticles = lawService.조문?.조
    const articles = toArray(rawArticles)

    if (articles.length > 0) {
      // jo 파라미터가 있으면 해당 조문만 필터링
      // 목차는 조번호를 붙여 낸다 — 번호 없는 제목 목록은 호출자가 조번호를 추측 호출하게 만든다
      const toc = () => articles.map(a => ordinanceTocLine(a)).filter(Boolean).join("\n")
      if (input.jo) {
        let matched = joCode
          ? articles.filter(a => {
            // 조문번호 배열 또는 문자열 — JO 코드와 비교
            const nums = Array.isArray(a.조문번호) ? a.조문번호 : [a.조문번호]
            return nums.some((n: string) => n === joCode)
          })
          : []
        let byTitle = false
        if (matched.length === 0) {
          matched = matchOrdinanceArticlesByTitle(articles, joTitle ?? input.jo)
          byTitle = matched.length > 0
        }

        if (matched.length === 0) {
          resultText += `'${input.jo}' 조문을 찾을 수 없습니다.\n\n`
          resultText += `목차 (총 ${articles.length}개 조문)\n\n`
          resultText += toc()
        } else {
          if (byTitle && matched.length > 1) {
            resultText += `ℹ️ 제목 '${input.jo}' 에 ${matched.length}개 조문이 걸렸습니다: ${matched.map(a => ordinanceTocLine(a)).join(" · ")}\n\n`
          }
          for (const article of matched) {
            if (article.조제목) resultText += `${ordinanceTocLine(article)}\n`
            if (article.조내용) resultText += `${cleanHtml(String(article.조내용))}\n\n`
          }
        }
      } else if (articles.length > 20 && !input.full) {
        // 대형 조례(20개 초과): TOC 반환 (law-text.ts 패턴)
        resultText += `목차 (총 ${articles.length}개 조문)\n\n`
        resultText += toc()
        resultText += `\n\n특정 조문 조회: execute_tool(tool_name="get_ordinance", params={ordinSeq:"${ordinSeq}", jo:"제XX조" 또는 조문 제목}) · 전 조문: params 에 full:true`
      } else {
        for (const article of articles) {
          if (article.조제목) {
            resultText += `${article.조제목}\n`
          }
          if (article.조내용) {
            resultText += `${cleanHtml(String(article.조내용))}\n\n`
          }
        }
      }
    }

    return {
      content: [{
        type: "text",
        text: truncateResponse(resultText)
      }]
    }
  } catch (error) {
    return formatToolError(error, "get_ordinance")
  }
}
