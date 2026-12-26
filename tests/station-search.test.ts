/**
 * 駅名の検索の共有の入口（`src/ai/routes/station-search.ts`・2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.4）。
 *
 * 打ったとおりの検索（`search_stations`）と、会社名を読み分けた検索（`search_company_stations`）を合わせる。DB の読み口を差し替えて、
 * 並び・重なり・読み方の選び方・ほかの会社の駅の伝え方・片方が失敗したときを確かめる。検索そのもの（どの駅が当たるか）は、本物の DB で
 * `pipeline/golden_search_test.py` が確かめる。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type CompanyStation } from '@/db/queries'
import { DbError } from '@/db/client'
import { type StationSummary } from '@/shared/api'
import { LEGAL_ROUTES, LINES, OPERATORS } from './fixtures/line-catalog'

const queries = vi.hoisted(() => ({
  searchStations: vi.fn(),
  searchCompanyStations: vi.fn(),
  lineNames: vi.fn(),
  operatorNames: vi.fn(),
  routeNames: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...queries }
})

const { CompanySearchError, findStations } = await import('@/ai/routes/station-search')
const { clearRouteNameCache } = await import('@/ai/routes/catalog')
const { TOOL_SPECS } = await import('@/ai/tool-specs')

function station(stationName: string, index = 0): StationSummary {
  return {
    grp: `${stationName}#${index}`,
    stationName,
    label: stationName,
    prefecture: '東京都',
    lon: 139.7,
    lat: 35.6,
    paxLatest: 100,
  }
}

/** 会社の駅の検索の答え 1 件（ふつうは、その会社の同じ名前の駅）。 */
function found(stationName: string, flags: Partial<CompanyStation> = {}): CompanyStation {
  return { station: station(stationName), sameName: true, ofCompany: true, ...flags }
}

/** 会社の駅の検索の答えを、駅名ごとに決める。 */
function answerCompany(answers: Readonly<Record<string, readonly CompanyStation[]>>): void {
  queries.searchCompanyStations.mockImplementation(async (q: string) => answers[q] ?? [])
}

async function names(q: string): Promise<string[]> {
  return (await findStations(q)).stations.map(({ stationName }) => stationName)
}

beforeEach(() => {
  vi.resetAllMocks()
  clearRouteNameCache()
  queries.lineNames.mockResolvedValue(LINES)
  queries.operatorNames.mockResolvedValue(OPERATORS)
  queries.routeNames.mockResolvedValue(LEGAL_ROUTES)
  queries.searchStations.mockResolvedValue([])
  answerCompany({})
})

/** その会社の、同じ名前の駅・名前に含む駅、同じ名前の、ほかの会社の駅。 */
const same = (name: string): CompanyStation => found(name)
const partial = (name: string): CompanyStation => found(name, { sameName: false })
const other = (name: string): CompanyStation => found(name, { ofCompany: false })

describe('会社名が付いていない言葉', () => {
  it('打ったとおりの検索の答えをそのまま返し、会社の駅は探さない', async () => {
    queries.searchStations.mockResolvedValue([station('東京'), station('西東京')])
    expect(await findStations('東京')).toEqual({
      stations: [station('東京'), station('西東京')],
      outsiders: null,
    })
    expect(queries.searchStations).toHaveBeenCalledWith('東京')
    expect(queries.searchCompanyStations).not.toHaveBeenCalled()
  })

  it('前後の空白を除き、長すぎる言葉は 100 字で切る（空白だけの長い言葉で、読み分けが遅くならない）', async () => {
    await findStations('  東京 ')
    expect(queries.searchStations).toHaveBeenLastCalledWith('東京')
    await findStations(`あ${' '.repeat(60_000)}い`)
    expect(queries.searchStations).toHaveBeenLastCalledWith(`あ${' '.repeat(99)}`)
  })

  it('100 字目が 2 つ組の字（𠮷・絵文字）でも、途中で切らない（切ると、DB に渡せない字になって失敗する）', async () => {
    await findStations(`${'あ'.repeat(99)}𠮷野`)
    expect(queries.searchStations).toHaveBeenLastCalledWith(`${'あ'.repeat(99)}𠮷`)
  })
})

describe('会社名が付いた言葉', () => {
  it('「JR東京」：JR の「東京」を返す（打ったとおりの検索も、同じ言葉でする）', async () => {
    answerCompany({ 東京: [same('東京')] })
    expect(await findStations('JR東京')).toEqual({ stations: [station('東京')], outsiders: null })
    expect(queries.searchStations).toHaveBeenCalledWith('JR東京')
    expect(queries.searchCompanyStations).toHaveBeenCalledWith(
      '東京',
      expect.arrayContaining(['東日本旅客鉄道', '西日本旅客鉄道']),
      ['じぇいあーる'],
    )
  })

  it('打ったとおりの名前の駅が先、その会社の同じ名前の駅が次（「JR小倉」→ JR小倉・小倉）', async () => {
    queries.searchStations.mockResolvedValue([station('JR小倉')])
    answerCompany({ 小倉: [same('小倉'), partial('南小倉'), partial('JR小倉')] })
    expect(await names('JR小倉')).toEqual(['JR小倉', '小倉'])
    answerCompany({ 小倉駅: [same('小倉')], 小倉驛: [same('小倉')] })
    expect(await names('JR小倉駅')).toEqual(['JR小倉', '小倉'])
    expect(await names('JR小倉驛')).toEqual(['JR小倉', '小倉'])
  })

  it('一覧の文字（「近鉄奈良（奈良県）」）を貼り付けても、打ったとおりの名前の駅だけ。登録名の別名の括弧も見ない', async () => {
    queries.searchStations.mockResolvedValue([station('近鉄奈良')])
    answerCompany({ '奈良（奈良県）': [partial('学研奈良登美ヶ丘'), other('奈良')] })
    expect(await findStations('近鉄奈良（奈良県）')).toEqual({
      stations: [station('近鉄奈良')],
      outsiders: null,
    })
    queries.searchStations.mockResolvedValue([station('近鉄奈良（別名）')])
    answerCompany({ 奈良駅: [partial('学研奈良登美ヶ丘')] })
    expect(await names('近鉄奈良駅')).toEqual(['近鉄奈良（別名）'])
  })

  it('名前に会社名を含むだけの駅は、その会社の同じ名前の駅のあと（「JR松山」→ 松山・JR松山駅前）', async () => {
    queries.searchStations.mockResolvedValue([station('JR松山駅前')])
    answerCompany({ 松山: [same('松山'), partial('松山町')] })
    expect(await names('JR松山')).toEqual(['松山', 'JR松山駅前', '松山町'])
  })

  it('打っている途中（「JR河内」）：名前に会社名が入っている駅と、その会社の駅。ほかの会社の駅は足さない', async () => {
    queries.searchStations.mockResolvedValue([station('JR河内永和')])
    answerCompany({ 河内: [partial('河内磐船'), other('河内')] })
    expect(await findStations('JR河内')).toEqual({
      stations: [station('JR河内永和'), station('河内磐船')],
      outsiders: null,
    })
  })

  it('会社の検索で見つかった、名前に会社名が入っている駅も先に（「京急 川崎」→ 京急川崎・川崎大師）', async () => {
    answerCompany({ 川崎: [partial('川崎大師'), partial('京急川崎'), other('川崎')] })
    expect(await findStations('京急 川崎')).toEqual({
      stations: [station('京急川崎'), station('川崎大師'), station('川崎')],
      outsiders: { company: '京急', stations: [station('川崎')] },
    })
  })

  it('かなで打った残りは、DB の並びのまま（「JRふち」→ 淵野辺・JR藤森。会社名が入っているだけの駅を先に出さない）', async () => {
    answerCompany({ ふち: [partial('淵野辺'), partial('JR藤森')] })
    expect(await names('JRふち')).toEqual(['淵野辺', 'JR藤森'])
  })

  it('会社名を正式な名前で打っても、駅名に入っている会社名を先に（「京急電鉄 川崎」→ 京急川崎・川崎大師）', async () => {
    answerCompany({ 川崎: [partial('川崎大師'), partial('京急川崎')] })
    expect(await names('京急電鉄 川崎')).toEqual(['京急川崎', '川崎大師'])
  })

  it('会社名と駅名をつないだ名前の駅が、名前に会社名を含むほかの駅より先（「蒲田（京急）」→ 京急蒲田・京急蒲田西）', async () => {
    const kamata = [partial('京急蒲田西'), partial('京急蒲田')]
    answerCompany({ 蒲田: kamata, 蒲田駅: kamata })
    expect(await names('蒲田（京急）')).toEqual(['京急蒲田', '京急蒲田西'])
    expect(await names('蒲田駅（京急）')).toEqual(['京急蒲田', '京急蒲田西'])
    const nagase = [partial('北長瀬'), partial('JR長瀬東'), partial('JR長瀬'), other('長瀬')]
    answerCompany({ 長瀬: nagase })
    expect(await names('JR西日本長瀬')).toEqual(['JR長瀬', 'JR長瀬東', '北長瀬', '長瀬'])
    answerCompany({ 小倉: [same('小倉'), partial('JR小倉')] }) // 会社名と分けて打った「小倉」は、その名前の駅が先
    expect(await names('小倉（JR）')).toEqual(['小倉', 'JR小倉'])
  })

  it('同じ名前の駅より前の駅は、DB の並びのまま（「JRしんじ」→ 新宿・宍道〔しんじ〕・新庄）', async () => {
    answerCompany({ しんじ: [partial('新宿'), same('宍道'), partial('新庄')] })
    expect(await names('JRしんじ')).toEqual(['新宿', '宍道', '新庄'])
  })

  it('正しい駅名を打ったときに、ほかの会社の駅や、名前に含むだけの駅を足さない（「京急川崎」）', async () => {
    queries.searchStations.mockResolvedValue([station('京急川崎')])
    answerCompany({ 川崎: [partial('川崎大師'), other('川崎')] })
    expect(await findStations('京急川崎')).toEqual({
      stations: [station('京急川崎')],
      outsiders: null,
    })
  })

  it('会社や県の名前だけで当たった駅は、会社の駅のあと（重なりは 1 回）', async () => {
    queries.searchStations.mockResolvedValue([station('比良'), station('東京')])
    answerCompany({ 東京: [partial('東京'), partial('東京貨物')] })
    expect(await names('JR東京')).toEqual(['東京', '東京貨物', '比良'])
  })

  it('10 件まで（打ったとおりの検索の答えも合わせて）', async () => {
    queries.searchStations.mockResolvedValue([station('比良')])
    answerCompany({ 大崎: Array.from({ length: 10 }, (_, i) => partial(`大崎${i}`)) })
    expect(await names('JR大崎')).toEqual(Array.from({ length: 10 }, (_, i) => `大崎${i}`))
  })
})

describe('読み方が 2 つある言葉（「JR東日本橋」＝ JR の東日本橋・JR東日本の「橋」）', () => {
  it('その会社に同じ名前の駅がある読み方を、いちばん先に使う', async () => {
    answerCompany({ 東海大学前: [other('東海大学前')], 大学前: [same('大学前')] })
    expect(await names('JR東海大学前')).toEqual(['大学前'])
    answerCompany({ 東海大学前: [same('東海大学前')], 大学前: [same('大学前')] })
    expect(await names('JR東海大学前')).toEqual(['東海大学前'])
  })

  it('その会社に同じ名前の駅が無ければ、駅名を長く読むほう（東日本橋は都営。JR東日本の新橋ではない）', async () => {
    answerCompany({ 東日本橋: [other('東日本橋')], 橋: [partial('新橋'), partial('西船橋')] })
    expect(await findStations('JR 東日本橋')).toEqual({
      stations: [station('東日本橋')],
      outsiders: { company: 'JR', stations: [station('東日本橋')] },
    })
    answerCompany({ 東日本大通り: [other('東日本大通り')], 大通り: [partial('大通り公園')] })
    expect(await names('JR東日本大通り')).toEqual(['東日本大通り'])
  })

  it('長く読んで何も見つからなければ、短く読むほう（打っている途中の「JR東海御殿」→ 御殿場）', async () => {
    answerCompany({ 御殿: [partial('御殿場')] })
    expect(await names('JR東海御殿')).toEqual(['御殿場'])
  })
})

describe('会社名もかなで打った言葉（「はんきゅううめだ」・漢字に変換する前）', () => {
  it('打ったとおりでは見つからないときだけ、会社名の読みで分けて探す', async () => {
    answerCompany({ うめだ: [partial('大阪梅田')] })
    expect(await names('はんきゅううめだ')).toEqual(['大阪梅田'])
    expect(queries.searchCompanyStations).toHaveBeenCalledWith(
      'うめだ',
      ['阪急電鉄'],
      ['はんきゅう'],
    )
  })

  it('打ったとおりで見つかれば、分けない（「けいきゅうかわさき」は、京急川崎の読みそのもの）', async () => {
    queries.searchStations.mockResolvedValue([station('京急川崎')])
    expect(await names('けいきゅうかわさき')).toEqual(['京急川崎'])
    expect(queries.searchCompanyStations).not.toHaveBeenCalled()
  })

  it('そのための検索が失敗したら、失敗と伝える', async () => {
    queries.searchCompanyStations.mockRejectedValue(new DbError('時間切れ', '57014'))
    await expect(findStations('はんきゅううめだ')).rejects.toThrow('時間切れ')
  })
})

describe('ほかの会社の駅', () => {
  it('その会社に無い名前なら、同じ名前の、ほかの会社の駅を返し、そのことを伝える（「JR武生」）', async () => {
    answerCompany({ 武生: [other('武生')] })
    expect(await findStations('ＪＲ武生')).toEqual({
      stations: [station('武生')],
      outsiders: { company: 'ＪＲ', stations: [station('武生')] },
    })
  })

  it('その会社の駅に混ざっているときも、どれがほかの会社の駅かを伝える（「近鉄なんば」→ 大阪難波・難波）', async () => {
    answerCompany({ なんば: [partial('大阪難波'), other('難波')] })
    expect(await findStations('近鉄なんば')).toEqual({
      stations: [station('大阪難波'), station('難波')],
      outsiders: { company: '近鉄', stations: [station('難波')] },
    })
  })

  it('10 件に入らなかった駅は、伝えない', async () => {
    const many = Array.from({ length: 10 }, (_, i) => partial(`黒部${i}`))
    answerCompany({ 黒部: [...many, other('黒部')] })
    expect((await findStations('JR黒部')).outsiders).toBeNull()
  })

  it('会社や県の名前だけで当たった駅しか無いときも、足して、伝える', async () => {
    queries.searchStations.mockResolvedValue([station('比良')])
    answerCompany({ 武生: [other('武生')] })
    expect(await findStations('JR武生')).toEqual({
      stations: [station('武生'), station('比良')],
      outsiders: { company: 'JR', stations: [station('武生')] },
    })
  })

  it('何も見つからなければ、空で、伝えることも無い', async () => {
    expect(await findStations('JRほげほげ')).toEqual({ stations: [], outsiders: null })
  })
})

describe('片方が失敗したとき', () => {
  it('会社の検索が失敗しても、打ったとおりの検索の答えがあれば返す', async () => {
    queries.searchStations.mockResolvedValue([station('京急川崎')])
    queries.searchCompanyStations.mockRejectedValue(new DbError('時間切れ', '57014'))
    expect(await names('京急川崎')).toEqual(['京急川崎'])
  })

  it('会社の一覧が読めなくても、打ったとおりの検索の答えがあれば返す', async () => {
    queries.lineNames.mockRejectedValue(new DbError('読めない'))
    queries.searchStations.mockResolvedValue([station('東京')])
    expect(await names('東京')).toEqual(['東京'])
  })

  it('打ったとおりの答えが無いのに会社の検索が失敗したら、失敗と伝える（「該当なし」と言わない）', async () => {
    queries.searchCompanyStations.mockRejectedValue(new DbError('時間切れ', '57014'))
    await expect(findStations('JR東京')).rejects.toBeInstanceOf(CompanySearchError)
    await expect(findStations('はんきゅううめだ')).rejects.toBeInstanceOf(CompanySearchError)
    await expect(findStations('JR東京')).rejects.toThrow('時間切れ') // もとの理由も残す
  })

  it('打ったとおりの検索の失敗は、会社の駅が見つかっていても、その失敗のまま伝える', async () => {
    const failure = new DbError('読めない')
    queries.searchStations.mockRejectedValue(failure)
    answerCompany({ 東京: [same('東京')] })
    await expect(findStations('JR東京')).rejects.toBe(failure)
  })
})

describe('AI の道具 searchStations', () => {
  async function run(query: string) {
    return (await TOOL_SPECS.searchStations.run({ query }, { origin: '', viewport: null })).forLlm
  }

  it('ほかの会社の駅を、nameNotes で名指しする（その会社の駅だけなら、付けない）', async () => {
    answerCompany({ なんば: [partial('大阪難波'), other('難波')], 東京: [same('東京')] })
    expect(await run('近鉄なんば')).toMatchObject({
      count: 2,
      candidates: [{ grp: '大阪難波#0' }, { grp: '難波#0' }],
      nameNotes: ['次の駅は「近鉄」の駅ではなく、同じ名前の、ほかの会社の駅です：難波'],
    })
    expect(await run('JR東京')).not.toHaveProperty('nameNotes')
  })

  it('名指しは、県や会社の付いた名前で（同じ名前の駅が 2 つあるとき、どちらのことか分かるように）', async () => {
    const label = '府中（京王電鉄・東京都）'
    answerCompany({
      府中: [{ ...other('府中'), station: { ...station('府中'), searchLabel: label } }],
    })
    expect(await run('JR府中')).toMatchObject({
      candidates: [{ name: label }],
      nameNotes: [`次の駅は「JR」の駅ではなく、同じ名前の、ほかの会社の駅です：${label}`],
    })
  })

  it('候補（先頭の 8 件）に入らなかった駅は、名指ししない', async () => {
    const many = Array.from({ length: 8 }, (_, i) => partial(`黒部${i}`))
    answerCompany({ 黒部: [...many, other('黒部')] })
    const result = await run('JR黒部')
    expect(result.count).toBe(9)
    expect(result).not.toHaveProperty('nameNotes')
  })
})
