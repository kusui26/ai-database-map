import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { baseMetricDetail } from '@/ai/catalog-digest'
import { resolveDatasetColumns } from '@/ai/dataset/columns'
import { MCP_TOOL_CONFIGS } from '@/ai/mcp-tools'
import { TOOL_SPEC_NAMES } from '@/ai/tool-specs'
import { FUTURE_LEAD_YEAR } from '@/domain/area-summary/totals'
import { PROFILE_SECTIONS } from '@/domain/profile/items'
import { DEFAULT_RANKING_KEY } from '@/domain/metrics'
import { entries, requireEntry } from '@/shared/catalog'

/**
 * **Claude Code プラグイン**（`docs/260828_research_claude_auth.md` §4.5 PR-3）。
 *
 * 固定するのは、①マニフェスト類が壊れていないこと、②スキル・エージェントが参照する
 * **ツール名が実在すること**（完全修飾名も、本文の短い名前も——打ち間違いは実行時に
 * 「tool not found」で静かに壊れる）、③知識型スキルが claude.ai/Cowork でハードエラーに
 * なる Claude Code 専用フィールドを使っていないこと、④**母艦（Canvas）対応の作法**が
 * 明文化されていること（PR-14・`docs/260912_gui_chat_protocol.md` §4.5）、⑤スキルが書く
 * **指標の名前がカタログに実在すること**（打ち間違いは実行時に候補が返るだけで、答えが静かに崩れる・
 * 2026-11-25 人口の年齢 PR-4）。
 * マニフェストの網羅的な検証は CI の `claude plugin validate --strict` が担う。
 */

const ROOT = 'plugins/ai-database-map'
const SERVER_KEY = 'station-data'
const PLUGIN_NAME = 'ai-database-map'

function frontmatterOf(path: string): Record<string, string> {
  const source = readFileSync(path, 'utf-8')
  const match = source.match(/^---\n([\s\S]*?)\n---/)
  if (match === null || match[1] === undefined) throw new Error(`frontmatter が無い: ${path}`)
  const entries = match[1]
    .split('\n')
    .filter((line) => /^[a-z-]+:/.test(line))
    .map((line) => {
      const at = line.indexOf(':')
      return [line.slice(0, at), line.slice(at + 1).trim()]
    })
  return Object.fromEntries(entries)
}

describe('マニフェスト', () => {
  it('marketplace.json：source のディレクトリが実在し、名前が一致する', () => {
    const marketplace: unknown = JSON.parse(
      readFileSync('.claude-plugin/marketplace.json', 'utf-8'),
    )
    if (typeof marketplace !== 'object' || marketplace === null) throw new Error('形式不正')
    const plugins = 'plugins' in marketplace ? marketplace.plugins : undefined
    if (!Array.isArray(plugins)) throw new Error('plugins が配列でない')
    expect(plugins.length).toBe(1)
    const entry: unknown = plugins[0]
    if (typeof entry !== 'object' || entry === null) throw new Error('plugin entry 不正')
    const source = 'source' in entry && typeof entry.source === 'string' ? entry.source : ''
    expect(source).toBe(`./${ROOT}`)
    expect(statSync(source.replace('./', '')).isDirectory()).toBe(true)
  })

  it('plugin.json：名前・版・MCP 参照が正しい', () => {
    const plugin: unknown = JSON.parse(readFileSync(`${ROOT}/.claude-plugin/plugin.json`, 'utf-8'))
    if (typeof plugin !== 'object' || plugin === null) throw new Error('形式不正')
    const name = 'name' in plugin && typeof plugin.name === 'string' ? plugin.name : ''
    const version = 'version' in plugin && typeof plugin.version === 'string' ? plugin.version : ''
    const mcp =
      'mcpServers' in plugin && typeof plugin.mcpServers === 'string' ? plugin.mcpServers : ''
    expect(name).toBe(PLUGIN_NAME)
    expect(version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(mcp).toBe('./.mcp.json')
    expect(statSync(`${ROOT}/.mcp.json`).isFile()).toBe(true)
  })

  it('.mcp.json：station-data が remote http で、本番 /api/mcp を既定にする', () => {
    const config: unknown = JSON.parse(readFileSync(`${ROOT}/.mcp.json`, 'utf-8'))
    if (typeof config !== 'object' || config === null || !('mcpServers' in config))
      throw new Error('形式不正')
    const servers: unknown = config.mcpServers
    if (typeof servers !== 'object' || servers === null || !(SERVER_KEY in servers))
      throw new Error(`${SERVER_KEY} が無い`)
    // `in` ナローイングで Record<'station-data', unknown> に絞る（as キャスト禁止）。
    const server: unknown = servers[SERVER_KEY]
    if (typeof server !== 'object' || server === null) throw new Error('server 不正')
    const type = 'type' in server && typeof server.type === 'string' ? server.type : ''
    const url = 'url' in server && typeof server.url === 'string' ? server.url : ''
    expect(type).toBe('http')
    expect(url).toContain('https://ai-database-map.vercel.app/api/mcp')
  })

  it('CHANGELOG の先頭の版は plugin.json の版と同じ（版を上げたら、変わったことを書く）', () => {
    const plugin: unknown = JSON.parse(readFileSync(`${ROOT}/.claude-plugin/plugin.json`, 'utf-8'))
    const version =
      typeof plugin === 'object' && plugin !== null && 'version' in plugin
        ? String(plugin.version)
        : ''
    const changelog = readFileSync(`${ROOT}/CHANGELOG.md`, 'utf-8')
    expect(changelog.match(/^## (\d+\.\d+\.\d+) — /m)?.[1]).toBe(version)
  })
})

/** 実在する MCP ツール名（短い綴り）。 */
const validNames = new Set(TOOL_SPEC_NAMES.map((key) => MCP_TOOL_CONFIGS[key].mcpName))
/** プラグイン導入時の完全修飾接頭辞。 */
const prefix = `mcp__plugin_${PLUGIN_NAME}_${SERVER_KEY}__`

function pluginTextFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(md|json|sh)$/.test(entry.name))
    .map((entry) => `${entry.parentPath}/${entry.name}`)
}

describe('完全修飾ツール名（打ち間違いは静かに壊れる）', () => {
  it('スキル・エージェントが参照するツール名は、すべて実在の MCP 名', () => {
    const referenced = new Set<string>()
    for (const path of pluginTextFiles(ROOT)) {
      const source = readFileSync(path, 'utf-8')
      for (const match of source.matchAll(/mcp__plugin_[a-z0-9-]+_[a-z0-9-]+__([a-z0-9_]+)/g)) {
        const whole = match[0]
        const tool = match[1] ?? ''
        expect(whole.startsWith(prefix), `${path}: ${whole}`).toBe(true)
        expect(validNames.has(tool), `${path}: ${tool}`).toBe(true)
        referenced.add(tool)
      }
    }
    // 主要ツールはどこかから参照されている（導線の欠落を検知）。
    for (const key of [
      'search_stations',
      'rank_stations',
      'get_metrics_catalog',
      'build_dataset',
      'get_hazard_summary',
    ]) {
      expect(referenced.has(key), key).toBe(true)
    }
  })

  it('本文の短い名前も実在する（接頭辞は環境で変わるので短い名前で書く）', () => {
    // 当アプリのツールらしい綴り（`get_` などの動詞接頭辞＋snake_case）だけを拾う。
    const looksLikeTool = /^(?:search|list|build|render|rank|compare|find|get)_[a-z0-9_]+$/
    const mentioned = new Set<string>()
    for (const path of pluginTextFiles(`${ROOT}/skills`)) {
      const source = readFileSync(path, 'utf-8')
      for (const match of source.matchAll(/`([a-z][a-z0-9_]*)`/g)) {
        const token = match[1] ?? ''
        if (!looksLikeTool.test(token)) continue
        expect(validNames.has(token), `${path}: ${token}`).toBe(true)
        mentioned.add(token)
      }
    }
    // 骨格が主要ツールを短い名前で案内している。
    for (const key of ['list_stations', 'build_dataset', 'render_map', 'get_metrics_catalog']) {
      expect(mentioned.has(key), key).toBe(true)
    }
  })

  it('サブエージェントの tools は全ツール × 2 綴り（プラグイン導入と mcp add の両方で効く）', () => {
    const front = frontmatterOf(`${ROOT}/agents/data-analyst.md`)
    const tools = (front['tools'] ?? '').split(',').map((name) => name.trim())
    for (const name of validNames) {
      expect(tools).toContain(`${prefix}${name}`)
      expect(tools).toContain(`mcp__${SERVER_KEY}__${name}`)
    }
    expect(tools.filter((name) => name.startsWith('mcp__')).length).toBe(TOOL_SPEC_NAMES.length * 2)
    // CSV をローカルで分析すると本文が言う以上、その道具が要る（tools: を書くと
    // ここに無いものは使えない）。図は親のセッションに返す＝プレゼンタは列挙しない。
    for (const name of ['Bash', 'Read', 'Write']) {
      expect(tools).toContain(name)
    }
    const body = readFileSync(`${ROOT}/agents/data-analyst.md`, 'utf-8')
    expect(body).toContain('図はこのサブエージェントでは出さない')
    // 親はこの報告をそのまま使う。限界・出典・正規化の脚注が無いと、親の答えから消える。
    expect(body).toContain('限界と出典・正規化の脚注は要約しない')
  })
})

/** カタログのキーとファミリ名（指標の名前の唯一の真実）。 */
const CATALOG_KEYS: ReadonlySet<string> = new Set(entries.map((entry) => entry.key))
const CATALOG_FAMILIES: ReadonlySet<string> = new Set(entries.map((entry) => entry.baseMetric))

/** スキル・エージェント・参照の Markdown（evals は採点の文なので除く）。 */
function skillMarkdowns(): readonly { readonly path: string; readonly text: string }[] {
  return pluginTextFiles(ROOT)
    .filter((path) => path.endsWith('.md') && !path.includes('/evals/'))
    .map((path) => ({ path, text: readFileSync(path, 'utf-8') }))
}

/** 文字列の配列として読める JSON だけを返す（README の CSP の設定などは指標ではない）。 */
function stringArrayOf(json: string): readonly string[] {
  try {
    const value: unknown = JSON.parse(json)
    if (!Array.isArray(value)) return []
    return value.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

/** 半径・年まで決まったキー（`pop65_share_2020_1km`・駅の値の `"pax_2011"`）。 */
function fullKeysIn(text: string): readonly string[] {
  const radius = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:500m|1km|2km|5km|10km|20km)\b/g
  const yearly = /`"?([a-z][a-z0-9]*(?:_[a-z0-9]+)*_\d{4})"?`/g
  return [
    ...[...text.matchAll(radius)].map((match) => match[0]),
    ...[...text.matchAll(yearly)].map((match) => match[1] ?? ''),
  ]
}

/** 道具に渡す指標の名前（`metrics` の配列・`x: "…"` などの引数）。キーかファミリのどちらか。 */
function metricNamesIn(text: string): readonly string[] {
  const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => match[1] ?? '')
  const inline = [...text.matchAll(/`(\[\s*"[^`]*\])`/g)].map((match) => match[1] ?? '')
  const args = [...text.matchAll(/\b(?:x|y|metric|colorBy):\s*"([a-z][a-z0-9_]*)"/g)]
  return [...[...blocks, ...inline].flatMap(stringArrayOf), ...args.map((match) => match[1] ?? '')]
}

describe('指標の名前（カタログが唯一の真実・打ち間違いは候補が返るだけで静かに崩れる）', () => {
  it('スキルが書くキー（半径・年まで決まった名前）は、すべてカタログにある', () => {
    const found = skillMarkdowns().flatMap(({ path, text }) =>
      fullKeysIn(text).map((key) => ({ path, key })),
    )
    for (const { path, key } of found) expect(CATALOG_KEYS.has(key), `${path}: ${key}`).toBe(true)
    // 人口の年齢の 2 つ（輸送計画のプリセット）を拾えている。
    expect(found.map(({ key }) => key)).toEqual(
      expect.arrayContaining([
        'pop15_64_gr_pred_2024_2040_1km',
        'pop65_share_2020_1km',
        'pax_2011',
      ]),
    )
  })

  it('道具に渡す指標の名前（metrics の配列・x / y / metric）は、カタログのキーかファミリ', () => {
    const found = skillMarkdowns().flatMap(({ path, text }) =>
      metricNamesIn(text).map((name) => ({ path, name })),
    )
    for (const { path, name } of found) {
      expect(CATALOG_KEYS.has(name) || CATALOG_FAMILIES.has(name), `${path}: ${name}`).toBe(true)
    }
    expect(found.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['pop15_64_gr_pred', 'pop65_gr_pred', 'pop65_share']),
    )
  })

  it('指標の規約のファミリの表は、すべてカタログのファミリかキー（`rate_covid` は駅の値のキー）', () => {
    const table = readFileSync(`${ROOT}/skills/station-analysis/references/metrics.md`, 'utf-8')
    const names = [...table.matchAll(/^\|\s*`([a-z][a-z0-9_]*)`\s*\|/gm)].map(
      (match) => match[1] ?? '',
    )
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      expect(CATALOG_FAMILIES.has(name) || CATALOG_KEYS.has(name), name).toBe(true)
    }
    expect(names).toEqual(expect.arrayContaining(['pop15_64', 'pop65_share', 'pop15_64_gr_pred']))
  })
})

describe('人口の年齢（計画書 261122 PR-4）', () => {
  it('輸送計画の方法論に、年齢の読み方と限界が明文化されている', () => {
    const skill = readFileSync(`${ROOT}/skills/transport-planning/SKILL.md`, 'utf-8')
    expect(skill).toContain('乗降客数の予測ではない')
    expect(skill).toContain('範囲が小さいほど幅が大きい')
    expect(skill).toContain('pop_ageunk_')
    expect(skill).toContain('通勤者数・定期の乗降・混雑に言い換える')
  })

  it('乗降の時系列は年ごとのキーで取る（`years` は全部の指標にかかり、その年の無い指標で作られない）', () => {
    const skill = readFileSync(`${ROOT}/skills/transport-planning/SKILL.md`, 'utf-8')
    expect(skill).toContain('`"pax_2011"` … `"pax_2024"`')
    expect(skill).not.toMatch(/`"pax"`\s*＋\s*`years`/)
  })

  it('沿線全体の年齢は get_area_summary（line）で、駅の値を足さない（PR-5b）', () => {
    for (const name of ['transport-planning', 'demand', 'station-analysis']) {
      const skill = readFileSync(`${ROOT}/skills/${name}/SKILL.md`, 'utf-8')
      expect(skill, name).toContain('get_area_summary')
      expect(skill, name).toMatch(/生産年齢人口[^\n]*\n?[^\n]*高齢化率/)
      expect(skill, name).toMatch(/駅の値を足[しさ]/)
    }
  })

  it('年齢不詳の注意は、順位の印（noticed・⚠ と別・除外しない）と CSV での見方が書いてある', () => {
    const metrics = readFileSync(`${ROOT}/skills/station-analysis/references/metrics.md`, 'utf-8')
    const csv = readFileSync(`${ROOT}/skills/analyze-csv/SKILL.md`, 'utf-8')
    expect(metrics).toContain('`noticed: true`')
    expect(metrics).toContain('除外はされない')
    expect(csv).toContain('pop_ageunk_*')
  })

  it('スキルが書く将来推計の既定の年は、解決器の既定（FUTURE_LEAD_YEAR）と同じ', () => {
    // CHANGELOG は昔の振る舞いも書く履歴なので見ない。スキルとエージェントだけ。
    const guides = skillMarkdowns().filter(
      ({ path }) => path.includes('/skills/') || path.includes('/agents/'),
    )
    const stated = guides.flatMap(({ path, text }) =>
      [...text.matchAll(/`pop_gr_pred`[^。\n]*?2020→(\d{4})/g)].map((match) => ({
        path,
        year: Number(match[1]),
      })),
    )
    expect(stated.length).toBeGreaterThanOrEqual(3)
    for (const { path, year } of stated) expect(year, path).toBe(FUTURE_LEAD_YEAR)
    // 0.8.16 から既定は 2050 年。「短期スパンに解決される」は古い説明（station-recommendation にあった）。
    for (const { path, text } of guides) expect(text, path).not.toContain('短期スパン')
  })

  it('`/station` の説明は、駅周辺のプロフィールの高齢化率に触れる（概要は 12 項目）', () => {
    const aging = PROFILE_SECTIONS.flatMap((section) => section.items).find(
      (item) => item.id === 'agingRate',
    )
    expect(aging).toBeDefined()
    const description = frontmatterOf(`${ROOT}/skills/station/SKILL.md`)['description'] ?? ''
    expect(description).toContain(aging?.labelJa ?? '高齢化率')
  })
})

describe('2025 年の人口（計画書 261222 PR-3・0.8.29）', () => {
  const read = (path: string): string => readFileSync(`${ROOT}/skills/${path}`, 'utf-8')
  const metrics = read('station-analysis/references/metrics.md')
  const csv = read('analyze-csv/SKILL.md')

  it('例に出す人口の増減率のキーは、いちばん新しい年の組（モデルは例の年をそのまま写す）', () => {
    for (const { path, text } of skillMarkdowns().filter(
      (each) => !each.path.endsWith('CHANGELOG.md'),
    )) {
      for (const key of fullKeysIn(text).filter((each) => /^pop_gr_\d{4}_/.test(each))) {
        expect(key, path).toMatch(/^pop_gr_2025_2020_/)
      }
    }
    expect(fullKeysIn(read('station-analysis/SKILL.md'))).toContain(DEFAULT_RANKING_KEY)
    expect(fullKeysIn(metrics)).toContain(DEFAULT_RANKING_KEY)
  })

  it('駅の周りの 2025 年は当サイトで割り振った値だと言い、推計・公表値と区別する', () => {
    for (const text of [read('station-analysis/SKILL.md'), metrics]) {
      expect(text).toContain('国勢調査の小地域の人口を当サイトで割り振った値')
      expect(text).toContain('推計')
      expect(text).toContain('市区町村・都道府県の全体は公表値')
    }
    expect(csv).toContain(requireEntry('pop_2025_1km').provisionalJa)
  })

  // 「作り方を 1 回言う」と書くだけでは、黄金テストの 8 回中 3 回しか書かなかった。そのまま使う 1 文は書かれる（0.8.28 の限界の文と同じ）
  it('人口を使う方法論は、限界に「そのまま使う 1 文」を持つ（型の⑧にも同じ文）', () => {
    const sentence =
      '「2025年の人口は、国勢調査の小地域の人口を AI Database Map が割り振った値（国の公表値ではない）」'
    for (const skill of [
      'station-analysis',
      'station-recommendation',
      'market-analysis',
      'transport-planning',
    ]) {
      const text = read(`${skill}/SKILL.md`)
      const [before = ''] = text.split(sentence)
      expect(text, skill).toContain(sentence)
      expect(before, skill).toMatch(/\*\*この推奨文(?:も|を)そのまま\*\*使う：\s*$/)
    }
  })

  it('参考値の印は、2025 年の pop を頼んだときだけ CSV に付く（pop_gr だけでは付かない——文書もそう言う）', () => {
    const columnsOf = (metric: string): readonly string[] => {
      const resolved = resolveDatasetColumns([metric], 1000, undefined)
      return resolved.ok ? resolved.columns.map(({ key }) => key) : []
    }
    expect(columnsOf('pop')).toContain('pop_pooled_2025_1km')
    expect(columnsOf('pop_gr')).not.toContain('pop_pooled_2025_1km')
    expect(metrics).toContain('増減率 `pop_gr` だけの')
  })

  it('フラグは 2 種類（除外の flag・注意だけの noticeFlag）を列メタで見分け、注意だけの行は除外しない', () => {
    expect(csv).toContain('`noticeFlag`＝注意だけ。値は使えるので**除外せず**')
    expect(csv).toContain('`flag` も 1 の行は、そちらに従う')
    // meta.json の値の列は、除外と注意が同じフラグでも両方の名前を持つ（見分けは、フラグの列の noticeOnly）
    expect(csv).toContain('注意だけのフラグの列に `noticeOnly: true` が付く')
    expect(metrics).toContain('meta.json では、そのフラグの列に `noticeOnly: true`')
    // 名前の形では見分けられない（`flag_covid` は注意だけ・`flag_covid_lown` は除外）
    expect(csv).not.toContain('フラグ列（`flag_*`')
  })

  it('カタログの注意だけのフラグは、どれも指標の規約に書いてある（足したら、ここで落ちる）', () => {
    const noticeOnly = entries.flatMap(({ noticeFlagKey, reliabilityFlagKey }) =>
      noticeFlagKey === null || noticeFlagKey === reliabilityFlagKey ? [] : [noticeFlagKey],
    )
    // 半径を除いた名前（`pop_pooled_2025`・`pop_ageunk_2020`・`flag_covid`・`inc_city_only`）
    const names = [...new Set(noticeOnly.map((key) => key.replace(/_(500m|\d+km)$/, '')))]
    expect(names.length).toBeGreaterThanOrEqual(4)
    for (const name of names) {
      const family = name.replace(/_\d{4}$/, '')
      expect(metrics.includes(`\`${name}`) || metrics.includes(`\`${family}_{年}`), name).toBe(true)
    }
  })
})

/**
 * Canvas（図を出せる環境）で、図・地図・文書のどれかを出さずに終わる回があった（黄金テスト 8 回中 4 回・2026-12-24）。落ちた回はどれも、
 * 分析の始めに一部の道具だけを読み込んでいて、読み込まなかった道具を最後まで使わなかった（4 つとも読み込んだ 4 回は、全部出した）。
 */
describe('Canvas の道具は、分析の始めに 4 つともまとめて読み込む（0.8.30）', () => {
  const CANVAS_TOOLS = '`render_map`・`presentChart`・`presentHtml`・`presentDocument`'
  const read = (path: string): string => readFileSync(`${ROOT}/skills/${path}`, 'utf-8')
  /** 「まとめて読み込む」と言う段（空行で区切られた 1 段か、箇条書きの 1 項目）。 */
  const loadingParts = (text: string): readonly string[] =>
    text.split(/\n\s*\n|\n(?=- )/).filter((part) => part.includes('まとめて読み込'))

  it.each([
    'station-recommendation/SKILL.md',
    'transport-planning/SKILL.md',
    'market-analysis/SKILL.md',
    'station-analysis/SKILL.md',
    'station-analysis/references/canvas.md',
    'recommend/SKILL.md',
    'market/SKILL.md',
    'demand/SKILL.md',
  ])('%s：4 つの名前を並べて、始めに読み込ませる', (path) => {
    const [part = ''] = loadingParts(read(path))
    expect(part).toContain(CANVAS_TOOLS)
    expect(part).toMatch(/分析を始めるときに|要件が揃ったときに/)
  })

  it('図・地図・文書の 3 つを出してから、最後の答えを書かせる（手順書とコマンドは言い切り、型は確かめさせる）', () => {
    for (const name of [
      'station-recommendation',
      'transport-planning',
      'market-analysis',
      'recommend',
      'market',
      'demand',
    ]) {
      expect(read(`${name}/SKILL.md`), name).toMatch(
        /図・地図・文書の 3 つとも(?:\*\*)?出してから最後の答えを書く/,
      )
    }
    expect(read('station-analysis/SKILL.md')).toContain('図・地図・文書の 3 つを出したか確かめる')
    expect(read('station-analysis/references/canvas.md')).toContain('の 3 つを出したか確かめる')
  })

  it('スキルが読み込まれない回に唯一残る SessionStart の案内と、README にも、文書の道具までの 4 つがある', () => {
    // 落ちた回の 1 つは、この案内に名前のあった 3 つ（文書の無い頃の文）だけを、スキルを読む前に読み込んでいた
    const script = readFileSync(`${ROOT}/scripts/session-context.sh`, 'utf-8')
    expect(script).toContain(`始めに ${CANVAS_TOOLS.replaceAll('`', '')} をまとめて読み込み`)
    expect(script).toContain('文書（結論・限界・出典）の 3 つを出す')
    // 図の道具が無い環境（ふつうの Claude Code）で、無い道具を読み込もうとした（黄金テスト 3 回中 3 回・前の文では 0/14）
    expect(script).toContain(
      '道具の一覧に presentChart などの名前がある環境だけ（無ければ探さない）：要件は presentForm 1 枚',
    )
    expect(readFileSync(`${ROOT}/README.md`, 'utf-8')).toContain(
      '`presentChart` / `presentForm` / `presentHtml` / `presentDocument` を持つホスト',
    )
  })

  it('3 つを出すのは、型に沿う分析だけ（1 つの値や順位の質問にまで求めない）。図の道具の無い環境には求めない', () => {
    const analysis = read('station-analysis/SKILL.md')
    expect(analysis).toContain(
      '上の型に沿う分析（おすすめ・比較・分類）では、図・地図・文書の 3 つを出す',
    )
    expect(analysis).toMatch(/1 つの値や順位だけの質問では、\s*答えに要る図だけでよい/)
    for (const name of ['station-recommendation', 'transport-planning', 'market-analysis']) {
      expect(read(`${name}/SKILL.md`), name).toMatch(
        /道具の一覧に `presentChart` などの名前が無ければ、図を出せない\s*環境なので、探さずに進む/,
      )
    }
  })
})

describe('将来推計人口の空欄と 0 の読み方（計画書 261222 §21・0.8.33）', () => {
  it('CSV の前処理で、推計の無い駅の空欄を 0 で埋めさせない（駅の名前は notes にある）。0 は推計の値', () => {
    const csv = readFileSync(`${ROOT}/skills/analyze-csv/SKILL.md`, 'utf-8').replace(/\n\s*/g, '')
    expect(csv).toContain('将来推計人口（`pop_pred_*`）の空欄は、推計が無い駅')
    expect(csv).toContain('`notes` に名前が載る')
    expect(csv).toContain('0 で埋めると「0 人になる」という推計になるので、外す')
    expect(csv).toContain('空欄でない 0 は推計の値')
  })
})

describe('起点の駅（near）と対象の場所（計画書 261001 §6.9.1・0.8.31）', () => {
  it('指標の規約に、起点は対象の市区町村・都道府県の外でよいと、例つきで書いてある', () => {
    const metrics = readFileSync(`${ROOT}/skills/station-analysis/references/metrics.md`, 'utf-8')
    expect(metrics).toContain('起点の駅は、対象の市区町村・都道府県の外でよい')
    expect(metrics).toMatch(
      /`municipality: "横浜市"` と\s*`near: \{station: "東京", withinM: 40000\}`/,
    )
  })
})

describe('スキルの互換性（claude.ai / Cowork でハードエラーにしない）', () => {
  const STANDARD_KEYS = new Set([
    'name',
    'description',
    'license',
    'compatibility',
    'metadata',
    'allowed-tools',
  ])

  it('知識型スキルは標準フィールドだけ（アップロード互換）', () => {
    for (const skill of [
      'station-analysis',
      'hazard-reading',
      'analyze-csv',
      'station-recommendation',
      'transport-planning',
      'market-analysis',
    ]) {
      const front = frontmatterOf(`${ROOT}/skills/${skill}/SKILL.md`)
      for (const key of Object.keys(front)) {
        expect(STANDARD_KEYS.has(key), `${skill}: ${key}`).toBe(true)
      }
      expect(front['name']).toBe(skill)
      expect((front['description'] ?? '').length).toBeGreaterThan(20)
    }
  })

  it('コマンド型スキルは argument-hint を持ち、name がディレクトリ名と一致', () => {
    for (const skill of ['station', 'rank', 'recommend', 'demand', 'market']) {
      const front = frontmatterOf(`${ROOT}/skills/${skill}/SKILL.md`)
      expect(front['name']).toBe(skill)
      expect((front['argument-hint'] ?? '').length).toBeGreaterThan(0)
    }
  })

  it('引ける範囲が決まるコマンドだけ allowed-tools を持ち、2 綴りを並べる', () => {
    for (const skill of ['station', 'rank']) {
      const allowed = frontmatterOf(`${ROOT}/skills/${skill}/SKILL.md`)['allowed-tools'] ?? ''
      const names = allowed.split(',').map((name) => name.trim())
      expect(names.length, skill).toBeGreaterThan(1)
      // 同じツールが 2 通りの綴りで並ぶ（プラグイン導入と `claude mcp add` の両方）。
      const shorts = names.map((name) => name.replace(/^mcp__.*?__/, ''))
      expect(new Set(shorts).size * 2, skill).toBe(names.length)
      for (const short of new Set(shorts)) expect(validNames.has(short), short).toBe(true)
    }
  })

  it('分析コマンドは allowed-tools を持たない（Bash と母艦のプレゼンタが要る）', () => {
    // 母艦のツール名（mcp__mt__presentChart など）は環境依存で事前に列挙できず、
    // ローカル解析（Bash）も要る。列挙すると**動かないコマンド**になるので持たせない。
    for (const skill of ['recommend', 'demand', 'market']) {
      expect(
        frontmatterOf(`${ROOT}/skills/${skill}/SKILL.md`)['allowed-tools'],
        skill,
      ).toBeUndefined()
    }
  })

  it('分析の型（共通骨格）が station-analysis に一枚岩で明文化されている', () => {
    const skill = readFileSync(`${ROOT}/skills/station-analysis/SKILL.md`, 'utf-8')
    expect(skill).toContain('分析の型')
    expect(skill).toContain('ツールより先')
    expect(skill).toContain('既定を宣言して')
    expect(skill).toContain('正規化')
    expect(skill).toContain('線形加点しない')
    expect(skill).toContain('±20%')
    expect(skill).toContain('代表点')
    expect(skill).toContain('出典')
    expect(skill).toContain('preview')
  })

  it('用途レシピは型のダイジェストを持つ（骨格が読み込まれなくても崩れない）', () => {
    for (const skill of ['station-recommendation', 'transport-planning', 'market-analysis']) {
      const source = readFileSync(`${ROOT}/skills/${skill}/SKILL.md`, 'utf-8')
      expect(source, skill).toContain('分析の型')
      expect(source, skill).toContain('既定を宣言して')
      expect(source, skill).toContain('±20%')
      expect(source, skill).toContain('出典')
    }
  })

  it('おすすめ駅の方法論に §11 チェックリストの核が明文化されている', () => {
    const skill = readFileSync(`${ROOT}/skills/station-recommendation/SKILL.md`, 'utf-8')
    // ①好みを先に聞く ④正規化 ⑤ハザード非線形・「安全」禁止 ⑥敏感度 ⑦限界（代理・代表点）と出典
    expect(skill).toContain('ツールより先')
    expect(skill).toContain('正規化')
    expect(skill).toContain('線形')
    expect(skill).toContain('「安全です」とは書かない')
    expect(skill).toContain('±20%')
    expect(skill).toContain('マンション価格そのものではない')
    expect(skill).toContain('代表点')
    expect(skill).toContain('出典')
    expect(skill).toContain('uncovered')
  })

  // 2026-12-13：型⑦の「各対象に効いた要因と弱点」が、住まいでは 3 回に 1 回、観点（予算）の話に流れて 5 駅の一部を
  // 飛ばした（黄金テストの c7・main でも同じ）。言い方ではなく 1 駅 1 行の形で渡す。
  it('おすすめ駅の答えは、上位 5 駅を 1 駅 1 行（要因と弱点）で書き、観点の話はそのあと', () => {
    const skill = readFileSync(`${ROOT}/skills/station-recommendation/SKILL.md`, 'utf-8')
    expect(skill).toContain('上位 5 駅を順位の順に 1 駅 1 行')
    expect(skill).toContain('——効いた要因：◯◯（値・単位）、◯◯（値・単位）。弱点：◯◯（値・単位）')
    expect(skill).toContain('この 5 行の**あと**に書く')
    expect(skill).toContain('`presentDocument` の本文に入れる')
  })

  // 2026-12-13：build_dataset の stations は list_stations と同じセレクタで、件数・truncated・0 件の案内も同じものが
  // 返る（src/ai/tool-specs.ts）。list_stations を飛ばして 1 回で済ませる道を、型とレシピに書く。
  it('対象集合は list_stations か、同じ条件を build_dataset の stations に（型②・住まいのレシピ）', () => {
    const analysis = readFileSync(`${ROOT}/skills/station-analysis/SKILL.md`, 'utf-8')
    expect(analysis).toContain('同じ条件を `build_dataset` の `stations` に渡すだけでよい')
    expect(analysis).toContain('`list_stations` を先に呼ばなくてよい')
    const recommendation = readFileSync(`${ROOT}/skills/station-recommendation/SKILL.md`, 'utf-8')
    expect(recommendation).toContain(
      '`build_dataset` の `stations` に渡せば、`list_stations` を別に呼ばなくてよい',
    )
    expect(recommendation).toContain('路線ごとに呼び直さない')
  })

  // 2026-12-13（0.8.28）：0.8.25 で型と住まいのレシピは「build_dataset の stations で足りる」にしたが、コマンド
  // （/demand・/recommend・/market）と CSV の作法の手順は、list_stations を先に呼ぶままだった。データセットを必ず作る
  // 手順では、list_stations を書くところに「先に呼ばなくてよい」か「同じセレクタ」を並べる。
  it('データセットを作るコマンドと CSV の作法も、対象集合は build_dataset の stations で（list_stations を先に呼ばない）', () => {
    for (const name of ['demand', 'recommend', 'market', 'analyze-csv']) {
      const skill = readFileSync(`${ROOT}/skills/${name}/SKILL.md`, 'utf-8')
      expect(skill, name).toContain('`list_stations` を先に呼ばなくてよい')
    }
    for (const name of ['demand', 'recommend', 'market', 'market-analysis', 'analyze-csv']) {
      const skill = readFileSync(`${ROOT}/skills/${name}/SKILL.md`, 'utf-8')
      const firstCalls = [...skill.matchAll(/`list_stations`(.{0,12})/gu)]
        .map((match) => match[0])
        .filter((mention) => !/を先に呼ばなくてよい|と同じセレクタ/u.test(mention))
      expect(firstCalls, name).toEqual([])
    }
  })

  // 2026-12-13（0.8.26）：限界の節で「ダイヤを持っていない」を 6 回中 3 回書き落とした（main でも同じ・2 回は j_scope の
  // 不合格）。「乗降≠断面」と同じく、そのまま使う 1 文と置き場所（限界の最初の行）で渡す。
  it('輸送計画の限界の最初の行は、ダイヤ・断面・混雑・時間帯を並べた推奨文をそのまま使う', () => {
    const skill = readFileSync(`${ROOT}/skills/transport-planning/SKILL.md`, 'utf-8')
    expect(skill).toContain('限界の最初の行に**この推奨文もそのまま**使う：')
    expect(skill).toContain(
      '「列車ダイヤ・駅間の断面輸送量・混雑率・時間帯別・OD（発着地）・定期/定期外の内訳のデータは持っていない」',
    )
  })

  // 2026-12-13（0.8.26）：乗降客数は駅の全社の合計なのに、会社の手がかりが無く、乗換駅を見分けようと 1 駅ずつ
  // get_station_detail を呼んでいた（6 回中 5 回・1 回に 6〜9 駅）。会社は CSV の operators 列にある。
  it('乗降客数は駅の全社の合計で、会社は CSV の operators 列で見分ける（詳細を駅ごとに引かない）', () => {
    const transport = readFileSync(`${ROOT}/skills/transport-planning/SKILL.md`, 'utf-8')
    expect(transport).toContain('**乗降客数は駅にある全社・全路線の合計**')
    expect(transport).toContain(
      'CSV の `operators` 列（乗降の多い順・「・」区切り）に 2 社以上ある駅',
    )
    expect(transport).toContain('`get_station_detail` を駅ごとに呼ばない')
    expect(transport).toContain('⑦乗降客数は駅の全社・全路線の合計')
    const demand = readFileSync(`${ROOT}/skills/demand/SKILL.md`, 'utf-8')
    expect(demand).toContain('CSV の `operators` 列で見分ける')
    expect(demand).toContain('駅ごとに `get_station_detail` を呼ばない')
  })

  // 2026-12-13（0.8.26）：「今後 10 年」に合わせて、15〜64 歳の将来に無い 2035 年を頼み、データセットを作り直していた
  // （6 回中 5 回）。スキルが書く年はカタログの年と同じでなければならない（カタログが変われば、ここで気づく）。
  it('輸送計画が書く将来の年は、カタログのファミリの年と同じ（15〜64 歳に 2035 年は無い）', () => {
    const skill = readFileSync(`${ROOT}/skills/transport-planning/SKILL.md`, 'utf-8')
    const targetYears = (base: string): readonly string[] =>
      baseMetricDetail(base).years.map((year) => year.split('→')[1] ?? year)
    expect(skill).toContain(
      `\`pop15_64_gr_pred\` は ${targetYears('pop15_64_gr_pred').join('・')} 年`,
    )
    expect(targetYears('pop65_gr_pred')).toEqual(['2050'])
    expect(skill).toContain('`pop65_gr_pred` は 2050 年だけ')
    const total = targetYears('pop_gr_pred').map(Number)
    expect(total.every((year, index) => index === 0 || year - (total[index - 1] ?? 0) === 5)).toBe(
      true,
    )
    expect(skill).toContain(`\`pop_gr_pred\` は\n  ${total[0]}〜${total.at(-1)} 年の 5 年ごと`)
    // 「今後 10 年」の対応：総人口は 2035 年がある・15〜64 歳は無いので 2030 年と 2040 年で挟む
    expect(targetYears('pop_gr_pred')).toContain('2035')
    expect(targetYears('pop15_64_gr_pred')).not.toContain('2035')
    expect(skill).toContain('「今後 10 年」なら総人口は `pop_gr_pred_2024_2035_1km`')
    expect(skill).toContain(
      '`pop15_64_gr_pred_2024_2030_1km` と `pop15_64_gr_pred_2024_2040_1km` で挟む（2035 年は無い）',
    )
  })

  it('輸送計画の方法論に「持っていないデータへの踏み込み禁止」が明文化されている', () => {
    const skill = readFileSync(`${ROOT}/skills/transport-planning/SKILL.md`, 'utf-8')
    expect(skill).toContain('断面輸送量')
    expect(skill).toContain('混雑率')
    expect(skill).toContain('持っていない')
    expect(skill).toContain('断定しない')
    expect(skill).toContain('出典')
  })

  it('商圏分析の方法論に「推計と proxy の明示」が明文化されている', () => {
    const skill = readFileSync(`${ROOT}/skills/market-analysis/SKILL.md`, 'utf-8')
    expect(skill).toContain('按分')
    expect(skill).toContain('コロナ影響')
    expect(skill).toContain('賃料ではない')
    expect(skill).toContain('昼間')
    expect(skill).toContain('店舗数そのものではない')
    expect(skill).toContain('出典')
  })

  // 2026-12-13（0.8.28）：売上の限界で「2021 年調査＝2020 年の売上」を書き落とした（黄金テストの j_estimated・0.8.24〜
  // 0.8.26 の 9 回で 2 回。按分とコロナには触れても、調査年と売上の年の対応が抜けた）。輸送計画と同じく、そのまま使う
  // 1 文と置き場所（限界の最初の行）で渡す。年はカタログの売上の調査年から作る（調査が替われば、ここで気づく）。
  it('商圏分析の限界の最初の行は、調査年と売上の年（コロナ）・按分推計を並べた推奨文をそのまま使う', () => {
    const skill = readFileSync(`${ROOT}/skills/market-analysis/SKILL.md`, 'utf-8')
    const surveyYear = Math.max(
      ...entries.flatMap((entry) =>
        entry.category === 'sales' && entry.kind === 'level' && entry.year !== null
          ? [entry.year]
          : [],
      ),
    )
    expect(skill).toContain('限界の最初の行に**この推奨文をそのまま**使う：')
    expect(skill).toContain(
      `「売上は経済センサスの ${surveyYear} 年調査＝${surveyYear - 1} 年の売上（コロナの影響を受けた年）で、市区町村の売上を従業者数で按分した推計（実測ではない）」`,
    )
    // カタログのラベル（道具の返り値）と同じ言い方
    const labels = entries
      .filter(
        (entry) =>
          entry.category === 'sales' && entry.year === surveyYear && entry.kind === 'level',
      )
      .map((entry) => entry.labelJa)
    expect(labels.length).toBeGreaterThan(0)
    expect(
      labels.every((label) => label.includes(`${surveyYear}年調査＝${surveyYear - 1}年の売上`)),
    ).toBe(true)
    const command = readFileSync(`${ROOT}/skills/market/SKILL.md`, 'utf-8')
    expect(command).toContain('最初の行は方法論の推奨文をそのまま')
  })

  // 2026-12-13（0.8.28）：比較表はあるのに、駅によって弱みが書かれていなかった（j_compare・9 回で 2 回・表の太字や ⚠
  // だけ）。住まいの上位 5 駅と同じく、1 駅 1 行の形で渡す。
  it('商圏分析の答えは、候補駅を 1 駅 1 行（強みと弱み）で書き、重視軸の話はそのあと', () => {
    const skill = readFileSync(`${ROOT}/skills/market-analysis/SKILL.md`, 'utf-8')
    expect(skill).toContain('比較表のすぐあとに、**候補駅を 1 駅 1 行**で書く')
    expect(skill).toContain('- **◯◯駅**——強み：◯◯（値・単位）。弱み：◯◯（値・単位）')
    expect(skill).toContain('弱みは各駅に 1 つ以上')
    expect(skill).toContain('この行の**あと**に書く')
    const command = readFileSync(`${ROOT}/skills/market/SKILL.md`, 'utf-8')
    expect(command).toContain('候補駅を 1 駅 1 行（強み・弱み')
  })

  it('災害の言い方の核（安全と言わない・限界を削らない）がスキルに明文化されている', () => {
    const hazard = readFileSync(`${ROOT}/skills/hazard-reading/SKILL.md`, 'utf-8')
    expect(hazard).toContain('絶対に書かない')
    expect(hazard).toContain('limitationsJa')
    expect(hazard).toContain('代表点 1 点')
  })
})

describe('母艦（Canvas）対応・PR-14', () => {
  it('骨格に Canvas の作法がある（図は出すが、意味を落とさない）', () => {
    const skill = readFileSync(`${ROOT}/skills/station-analysis/SKILL.md`, 'utf-8')
    expect(skill).toContain('presentChart')
    expect(skill).toContain('presentForm')
    expect(skill).toContain('present: "echarts"')
    expect(skill).toContain('render_map')
    // サーバの option は書き直さない／自作の図には脚注を付ける／図だけで終わらせない。
    expect(skill).toContain('転記せずそのまま渡す')
    expect(skill).toContain('自分で計算した値')
    expect(skill).toContain('書き直す')
    expect(skill).toContain('限界・出典')
    expect(skill).toContain('ハザードをチャートにする')
    // 接頭辞は環境で変わる、を明示している。
    expect(skill).toContain('末尾が一致するもの')
  })

  it('Canvas の詳細（参照）に、検出・手順・禁じ手・保存場所が揃っている', () => {
    const ref = readFileSync(`${ROOT}/skills/station-analysis/references/canvas.md`, 'utf-8')
    expect(ref).toContain('末尾の名前で見分ける')
    expect(ref).toContain('presentDocument')
    expect(ref).toContain('fetch_map.py')
    expect(ref).toContain('禁じ手')
    // サーバ由来と自作の線引き（自作の図・自分で組む highlightStations を塞がない）。
    expect(ref).toContain('自分で計算した値')
    expect(ref).toContain('highlightStations')
    expect(ref).toContain('artifacts/')
    expect(ref).toContain('./data/')
  })

  // 母艦の実スキーマ（@mulmoclaude/*-plugin の TOOL_DEFINITION）に合わせる。
  // presentDocument は title が必須で、filenamePrefix が無いと保存名が document に落ちる。
  it('プレゼンタの引数の形が書いてある（母艦で弾かれる呼び方をしない）', () => {
    const ref = readFileSync(`${ROOT}/skills/station-analysis/references/canvas.md`, 'utf-8')
    expect(ref).toContain('filenamePrefix')
    expect(ref).toContain('charts: [{ title?, type?, option }]')
    expect(ref).toContain('fields: [{ id, type, label, choices?, required? }]')
    const skill = readFileSync(`${ROOT}/skills/station-analysis/SKILL.md`, 'utf-8')
    expect(skill).toContain('filenamePrefix')
  })

  it('用途レシピにも Canvas の 1 行がある（骨格が読まれなくても崩れない）', () => {
    for (const skill of ['station-recommendation', 'transport-planning', 'market-analysis']) {
      const source = readFileSync(`${ROOT}/skills/${skill}/SKILL.md`, 'utf-8')
      expect(source, skill).toContain('presentChart')
      expect(source, skill).toContain('render_map')
    }
  })

  // 実走で見つけた退行：薄いコマンドカードが「ツールを呼ばない」と書くと、
  // `presentForm` まで禁じてしまう（ターン1 はカードしか読まれない）。
  it('コマンドの「先に聞く」は、フォームを塞がない（禁じるのはデータツールだけ）', () => {
    for (const command of ['recommend', 'demand', 'market']) {
      const source = readFileSync(`${ROOT}/skills/${command}/SKILL.md`, 'utf-8')
      expect(source, command).toContain('データツールは呼ばない')
      expect(source, command).not.toContain('ではツールを呼ばない')
      expect(source, command).toContain('presentForm')
    }
  })

  it('災害はチャートにしない（順序尺度・免責と時制が落ちる）', () => {
    const hazard = readFileSync(`${ROOT}/skills/hazard-reading/SKILL.md`, 'utf-8')
    expect(hazard).toContain('チャートにしない')
    expect(hazard).toContain('順序尺度')
    expect(hazard).toContain('render_map')
  })

  // ターン1 でスキルがロードされないことがある（実走で観測）。そのとき唯一残る文脈が
  // これなので、「先に要件を聞く」「フォームで聞く」まではここに書く。
  it('SessionStart の 1 文が、名前の見分け方と Canvas の入口を伝える', () => {
    const script = readFileSync(`${ROOT}/scripts/session-context.sh`, 'utf-8')
    expect(script).toContain('末尾の名前')
    expect(script).toContain('presentChart')
    expect(script).toContain('render_map')
    expect(script).toContain('データを取る前に要件を 1 回聞き')
    expect(script).toContain(
      '分析の前に手順のスキル（station-recommendation・market-analysis・transport-planning）を開く',
    )
    expect(script).toContain('（station-analysis の Canvas 節）')
    expect(script).toContain('presentForm 1 枚')
    // 実走の退行：スキルが 1 つもロードされない回がある。そこで落ちたものだけを足した
    // ——出典（親が要約して落とした）・正規化（図の副題にだけ書いた）・対象集合のまとめ呼び。
    expect(script).toContain('限界と出典を必ず置く')
    expect(script).toContain('正規化してから重み付け')
    expect(script).toContain('list_stations を 1 回')
    expect(script).toContain('同じ条件を build_dataset の stations に渡すなら不要')
    // JSON 1 行として壊れていないこと（単一引用符の中なので ' は書けない）。
    const context = JSON.parse(
      execFileSync('sh', [`${ROOT}/scripts/session-context.sh`], { encoding: 'utf-8' }),
    )
    expect(context.hookSpecificOutput.hookEventName).toBe('SessionStart')
    // 手順のスキルの名前を足したので 700 → 800 字（2026-12-24・開かなかった 1 回が、災害を点数に足した）
    expect(context.hookSpecificOutput.additionalContext.length).toBeLessThan(800)
  })
})

describe('フック', () => {
  it('hooks.json は CLAUDE_PLUGIN_ROOT のスクリプトを指し、スクリプトが実在する', () => {
    const hooks = readFileSync(`${ROOT}/hooks/hooks.json`, 'utf-8')
    expect(hooks).toContain('${CLAUDE_PLUGIN_ROOT}/scripts/session-context.sh')
    // **引用符で囲む**——プラグインの置き場所に空白があると、囲まないとシェルが語に割って
    // 起動に失敗する（実測：`sh: /…/space: No such file or directory`）。
    // `plugin validate --strict` も 2.1.281 の版から警告にしている。
    expect(hooks).toContain('"\\"${CLAUDE_PLUGIN_ROOT}/scripts/session-context.sh\\""')
    const script = readFileSync(`${ROOT}/scripts/session-context.sh`, 'utf-8')
    expect(script.startsWith('#!/bin/sh')).toBe(true)
    expect(script).toContain('"hookEventName":"SessionStart"')
    // JSON として妥当（1 行・stdout がそのまま解釈されるため）。
    const jsonLine = script.split('\n').find((line) => line.startsWith("printf '%s' '"))
    expect(jsonLine).toBeDefined()
    if (jsonLine === undefined) return
    const payload = jsonLine.slice("printf '%s' '".length, -1)
    const parsed: unknown = JSON.parse(payload)
    expect(parsed).toHaveProperty('hookSpecificOutput')
  })
})
