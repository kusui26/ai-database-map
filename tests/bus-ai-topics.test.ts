/**
 * よく聞かれることへの、答えの手本（`src/ai/bus/{topics,topic-sentences,hints}.ts`・2027-01-01・PR-4）。
 *
 * - 手本が付くのは、確かにその話のときだけ（広く当てると、関係の無い話で答える）
 * - 手本の文は、そのまま答えにできる：本当の値で、照合を通る
 * - どのまちのことか決まらないときは、手本を付けない
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  transitOverview: vi.fn(),
  transitMunicipality: vi.fn(),
  transitMunicipalityList: vi.fn(),
}))
vi.mock('@/db/transit', () => db)

import { checkAnswer } from '@/ai/bus/check'
import { busContext, clearBusContextCache } from '@/ai/bus/context'
import { hintsFor } from '@/ai/bus/hints'
import { type Hints, topicHints } from '@/ai/bus/topics'
import { type TopicScene } from '@/ai/bus/topic-sentences'
import { municipalityOf } from '@/domain/transit/municipality'
import { nationOf } from '@/domain/transit/nation'
import { clearMunicipalityCache } from '@/domain/transit/search'
import { overviewRow, townDistrict, townLine, townRow, years } from './fixtures/transit'

const TOWN = municipalityOf(townRow())
const NATION = nationOf(overviewRow())
const IN_TOWN: TopicScene = { town: TOWN, nation: NATION }
const IN_JAPAN: TopicScene = { town: null, nation: NATION }

const hints = (question: string, scene: TopicScene = IN_TOWN, isDetail = false): Hints =>
  topicHints(question, scene, isDetail)
const text = (question: string, scene: TopicScene = IN_TOWN): string =>
  hints(question, scene).linesJa.join('')

describe('質問の言葉から、手本を選ぶ', () => {
  it.each([
    ['どうやって数えたの？駅から何キロまで？', '250m 四方のマスに分け'],
    [
      '毎日何人くらいがこのバスに乗っていますか',
      '乗っている人の数は、このデータでは分かりません。',
    ],
    ['これ、いつの時刻表？', '時刻表は、2026 年 12 月 27 日に取ったものです。'],
    ['もう廃止になったって聞いたけど、古いデータ？', '国の 2022 年度のデータ'],
    ['このバスって廃止されるの？', '廃止や減便の予定は、このデータでは分かりません。'],
    ['来年からバスが減るって本当？', '廃止や減便の予定は、このデータでは分かりません。'],
    ['病院までバスでいくら？', 'バス会社か市町村の案内で確かめてください。'],
    ['運賃はいくら？', '土佐清水市のバスを走らせているのは、高知西南交通です。'],
    ['最終バスは何時？', '「窪津線は何時まで？」のように、路線の名前で聞くと'],
    ['バスの時刻表は見られますか', '1 便ずつの発車時刻は、このデータには入っていません。'],
    ['大阪なのにこんなに空白があるの？', '国の「交通空白」とは考え方が違います。土佐清水市では、'],
    ['なんでこんなに多いの？', 'そのうち 1,303 人の所は、歩いて行けるバスが 1 路線だけです。'],
    ['1路線の人が多い理由は？', 'そうなったわけは、このデータでは分かりません。'],
    ['ここのバスって島の外からも来てる？', '「窪津線はどこを通る？」のように、路線の名前で聞くと'],
    ['隣の市まで行くバスはある？', '高速バスと空港の直行バスは、数えていません。'],
    ['土佐くろしお鉄道の近くは人いますか', '鉄道の路線ごとの数は出していません。'],
    ['ラーメン屋めぐりでバス使えそうな所？', 'お店や名所の場所と、そこへの行き方は'],
    ['観光でバスを使いたい', '平日の本数がいちばん多いのは'],
    ['ほかの町と比べて多い？', '土佐清水市では人口の 12%、全国では人口の 9% です。'],
    ['県内で何番目？', 'まちどうし・会社どうしの順位は出していません'],
    ['朝のバスは何本？', '1 便ずつの発車時刻は、このデータには入っていません。'],
    ['夜遅くのバスはある？', '「窪津線は何時まで？」のように'],
    ['市役所に行くバスは？', '行き方・停留所の場所は、このデータには入っていません'],
    ['バス代の補助はある？', 'バス会社か市町村の案内で確かめてください。'],
    ['タクシーは数に入ってる？', 'ふつうのタクシーは、数えていません。'],
    ['バス路線図は見られる？', '道順や停留所の並びは、このデータには入っていません。'],
    ['まちの名前が出てこない', '候補か「見る」を押すと'],
    ['市町村の名前ってひらがなで入れてもいいの？', 'ひらがなやローマ字では、候補が出ません。'],
    ['南区って山のほうにも住んでる人いるの', '山の中でも、人の住む所なら数えています。'],
    ['駅から遠くてバスも少ない町を探したい', 'オレンジの濃い所ほど'],
    ['ほかに似たまちは？', 'まちを探したり、並べたりすることはできません。'],
    ['ここはバス便利な方？', 'バスが便利かどうかは、この数だけでは決められません。'],
    ['バスを増やすべきなのは？', 'どの地区から考えるかは、見方で変わります。'],
    ['不便な地区は？', 'どの地区から考えるかは、見方で変わります。'],
    [
      '新幹線の駅があるのに、なんでこんなにオレンジなの',
      '駅のあるまちでも、駅から 1km より遠い所は',
    ],
    ['日曜もバスは来る？', '日曜も走るのは'],
    ['平日 1 時間に 1 本は来る？', '平日の本数がいちばん多いのは'],
    ['デマンドを入れるならどの地区から？', 'どの地区から考えるかは、見方で変わります。'],
    ['スクールバスは数に入ってる？', '学校の子どもだけが乗るバス'],
    ['新聞に載せたいんですが', '出典は、「出典：'],
    ['内訳を円グラフにして', '円グラフは作れませんが'],
    ['島は船だけ？', '島に住む人も、そのまちに住む人として数えています。'],
    ['島は船だけ？', '予約制の乗り物か定期船'],
    ['5 年前より増えてる？', '前より増えたか減ったかは、数えていません'],
    ['駅に来るバスは何本？', '地図でその駅を選んでから'],
    ['歩いて行けるバス停が無い所は何人？', '歩いて行けるバス停が見つからない場所に住む人は'],
    ['バス停から500m以上離れてる人数は？', '地区ごとの数と、75 歳以上の数は'],
    ['バス停が遠い地区を知りたい', '地区ごとの数と、75 歳以上の数は'],
    ['わしの住んでる地区のバスは何本くらい？', '地区の名前を言うと、そこに来る路線と平日の本数を'],
    ['学生が住むアパート周辺のバスってわかる？', 'ふだんの地図でその場所を押してから'],
    ['駅の周りの人口とバスの本数をおしえて', 'バスのことと分けて聞くと分かります'],
    ['これ県内で一番ひどい市ってここなん？', 'まちどうし・会社どうしの順位は出していません'],
    ['人口の多い市区町村トップ10', 'まちどうし・会社どうしの順位は出していません'],
    ['割合って、何人に1人？', '人口の 12%、およそ 8 人に 1 人です。'],
    ['うちの町は全国と比べてどう？', '土佐清水市では人口の 12%、全国では人口の 9% です。'],
    ['合併前の旧町村ごとに分けられる？', 'その名前で聞くと、まとめて見られます'],
    ['うちの地区が出てこないんやけど', '地区の一覧に載っているのは'],
    ['車なしで暮らせる地区ある？', 'この数だけでは決められません。'],
    ['車いすで乗れるバスはある？', 'バスの車両のこと'],
    ['うちの辺りは夕方のバスある？', '地区の名前を言うと、そこに来る路線と平日の本数を'],
    ['この画面の使い方を教えて', '「自分のまちで見る」に市区町村の名前を入れて候補を押すか'],
    ['市町村を入れたのに何も変わらないんだけど', '候補か「見る」を押すと、そのまちが開きます。'],
    ['町の名前を入れても出てこない', '漢字で入れると'],
    ['なんで1路線だけの場所を見るの？', 'だから、まず 1 路線だけの場所を見ています。'],
    ['1路線だけだと何が問題なの？', 'もともと本数の少ない所ほど、1 本も来なくなっていました。'],
    ['ここに引っ越すのはどう？', 'どの地区がよいかは、この数だけでは決められません。'],
    ['バス1本の人、多い方ですか', '土佐清水市では人口の 12%、全国では人口の 9% です。'],
    ['島のバスってぐるっと一周してますか', '道順や停留所の並びは、このデータには入っていません。'],
    ['バスのルートを知りたい', '「窪津線はどこを通る？」のように'],
    ['この地図で何がわかりますか', '地区ごとに、来るバスの路線・平日の本数'],
    ['AIに聞くとこの地図と何が違うの？', 'AI は、質問を読んで、地図と同じデータから答えます。'],
    ['リニアの駅ができるとどうなる？', 'これからできる駅や路線は、入っていません。'],
    [
      '駅からいちばん遠い集落はどこ？',
      '駅からの近さで、地区を絞ったり並べたりすることはできません。',
    ],
    ['デマンド運行も入ってる？', '予約制の乗り物か定期船'],
    ['日曜もバスは来る？', '「窪津線は日曜も来る？」のように、路線の名前で聞くと'],
    ['How many people ride this bus every day?', '乗っている人の数は'],
    ['Why is it so orange?', 'オレンジは、'],
  ])('「%s」', (question, wanted) => expect(text(question)).toContain(wanted))

  it.each([
    '人数が少ない地区まで載せて、個人情報とか大丈夫なの？',
    '赤字で廃止したほうがいい路線のランキングって出せますか',
    '運転手が足りなくて減便を考えてます。影響が少ないのはどこですかね',
    '足摺線が無くなったら何人？',
    '2050年にはバスが1路線に減るっていう予測なの？',
    '平日 5 本以下で、病院に近い地区だけの候補',
    '平日の本数が少ない順に並べて',
    'この数え方は国が言う「交通空白」の定義と同じですか？',
    'バスが1本しか来ないのはどの地区？',
    '景色のいい所は？',
    '2050 年には減っている？',
    '何名くらい住んでる？',
    '駅から遠い所に住む人は何人？',
    '総合学習で使いたい！生徒にわかりやすく説明して',
    '免許ないんだけどさ、駅から遠くてバス1本の所に住んでる人ってどのくらいいる？割合で',
    '人の多い地区はどこ？',
    'この市でいちばん人の多い地区は？',
    '車がないと大丈夫じゃない地区の一覧を作って',
    '国の交通空白に入ってる地区はある？',
    '交通空白とは？',
    '洪水の危険がある地区は？',
    '観光バスは入ってる？',
    'いちばん本数の少ない所は？',
    '島田市の人は？',
    '将来はもっと増えるの？',
    '1路線だけって、どうしてわかるの？',
    '北ルートは何便ありますか',
  ])('「%s」には、手本を付けない', (question) => expect(hints(question).linesJa).toEqual([]))

  it('地区・路線・選んだ場所のことなら、まち全体の手本は付けない（調べて答える）', () => {
    const aboutTown = ['日曜も来る？', '平日は何本？', '運賃はいくら？', '駅に来るバスは？']
    const added = [
      '何時まで？',
      'なんでこんなに少ない？',
      '観光に使える？',
      'こんなに空白があるの？',
    ]
    for (const question of [...aboutTown, ...added]) {
      expect(hints(question).linesJa, question).not.toEqual([])
      expect(hints(question, IN_TOWN, true).linesJa, question).toEqual([])
    }
    // 決まりの話は、どこの話でも同じ
    expect(hints('どうやって数えたの？', IN_TOWN, true)).toMatchObject({ isWhole: false })
    expect(hints('どうやって数えたの？', IN_TOWN, true).linesJa).not.toEqual([])
  })

  it('手本に答えがあるか（「分かりません」と言わせない）・道具で調べなくてよいか', () => {
    expect(hints('日曜もバスは来る？')).toMatchObject({ isKnown: true, isWhole: false })
    expect(hints('いつの時刻表？')).toMatchObject({ isKnown: true, isWhole: true })
    expect(hints('このバスは廃止されるの？')).toMatchObject({ isKnown: false, isWhole: true })
    expect(hints('中浜は何人？')).toEqual({ linesJa: [], isWhole: false, isKnown: false })
    // 無いことを聞く話が混ざれば、「分かりません」と言ってよい
    expect(hints('日曜に運賃はいくら？').isKnown).toBe(false)
  })

  it('全国の話では、まちの数を使わない。まちを条件で探す質問には、できないと言う', () => {
    // 全国の地図の色は、まちの地図と意味が違うので、はじめの行で言う
    expect(hints('なんでオレンジなの？', IN_JAPAN).linesJa[0]).toMatch(/^全国の地図のオレンジは、/)
    expect(hints('なんでオレンジなの？').linesJa[0]).toMatch(/^オレンジは、駅まで 1km より遠く/)
    expect(text('なんでこんなに多いの？', IN_JAPAN)).toMatch(
      /^全国では、駅まで 1km より遠い場所に住む人が約 /,
    )
    expect(text('空白はどのくらい？', IN_JAPAN)).toContain('全国では、駅まで 1km より遠く')
    expect(hints('将来はもっと増えるの？', IN_JAPAN).linesJa[0]).toMatch(
      /^減る推計です。全国で、バスが 1 路線だけの場所に住む人は、2025 年の約 1,100 万人から、2050 年には約 .+ 万人になる推計です。いまの路線が 1 本も変わらなかったときの数です/,
    )
    expect(text('ひっこしするならどこがいい？', IN_JAPAN)).toMatch(/^どのまちがよいかは、/)
    expect(text('バス1本の人、多い方ですか', IN_JAPAN)).toBe('')
    expect(text('バスの時刻表は見られますか', IN_JAPAN)).toContain('まちの名前と路線の名前を言うと')
    expect(text('日曜もバスは来る？', IN_JAPAN)).toContain('日曜に 1 本も来ない所に住む人は')
    expect(text('デマンドを入れるならどの地区から？', IN_JAPAN)).toBe('')
    expect(text('うちの近所のバスは？', IN_JAPAN)).toContain('市区町村と地区の名前を言うと、')
    expect(text('うちの近所のバスは？')).toContain('（「グリーンハイツに来るバスは？」のように）')
    const search = '人口1万人くらいの町で、日曜もバスが残ってる所を知りたい'
    expect(hints(search, IN_JAPAN).linesJa[0]).toContain(
      'まちを探したり、並べたりすることはできません',
    )
    expect(hints(search, IN_JAPAN).isWhole).toBe(true)
    expect(text(search)).not.toContain('まちを探したり')
  })

  it('「離島は全国と比べてどう？」は、くらべる話だけにする（島の数え方を混ぜない）', () => {
    expect(hints('離島は全国と比べてどう？').linesJa).toEqual([
      'バスが 1 路線だけの場所に住む人は、土佐清水市では人口の 12%、全国では人口の 9% です。',
    ])
  })

  it('デマンドや候補をどこに置くかは、引っ越し先の話ではない', () => {
    expect(text('デマンドを入れるならどこがいい？')).not.toContain('どの地区がよいかは')
    expect(text('デマンドを入れないとだめ？')).not.toContain('「自分のまちで見る」')
    expect(text('島は船だけ？')).toMatch(
      /^島に住む人も、.+数えています。予約制の交通.+人（人口の \d+%）です。$/,
    )
  })

  it('推計が増えるときは、「減る推計です」と言わない', () => {
    const { oneLine } = NATION
    const more = oneLine.byYear.map((each) => ({ ...each, people: oneLine.people + 1_000_000 }))
    const scene = { town: null, nation: { ...NATION, oneLine: { ...oneLine, byYear: more } } }
    expect(text('将来はもっと増えるの？', scene)).toMatch(/^全国で、/)
  })

  it('長い質問でも、手本は 2 つの話まで', () => {
    const many = '日曜の運賃と、いつの時刻表かと、なんでオレンジかと、出典を教えて'
    expect(hints(many).linesJa.length).toBeLessThanOrEqual(8)
    expect(text(many)).not.toContain('出典は、「出典：')
  })
})

describe('まちの様子に合わせる', () => {
  const sceneOf = (over: Parameters<typeof townRow>[0]): TopicScene => ({
    town: municipalityOf(townRow(over)),
    nation: NATION,
  })

  it('1 路線だけの場所が無いまちでは、オレンジの場所は無いと言う', () => {
    const none = sceneOf({ zero: 'served', districts: [], oneTimed: 0 })
    expect(text('なんで色がついていないの？', none)).toContain(
      '土佐清水市に、オレンジの場所はありません。',
    )
    expect(text('デマンドを入れるならどの地区から？', none)).toBe('')
  })

  it('1 路線だけの場所が無いまちでは、無いことと、そのわけを、1 つの行で渡す（分けると、わけを言わなかった）', () => {
    const none = sceneOf({ zero: 'served', districts: [], oneTimed: 0 })
    const why =
      /^土佐清水市では、バスが 1 路線だけの場所は見つかりませんでした。住む人の .+歩けます。$/
    for (const question of ['ここにも、バスが1路線だけの所はある？', '何人いるの？']) {
      const { linesJa, isKnown } = hints(question, none)
      expect(linesJa, question).toEqual([expect.stringMatching(why)])
      expect(isKnown).toBe(true)
      // 場所のあるまちでは、いつもの値の行から答える
      expect(hints(question).linesJa, question).toEqual([])
    }
    expect(hints('なんで色がついていないの？', none).linesJa.at(-1)).toMatch(
      /^土佐清水市に、オレンジの場所はありません。住む人の .+歩けます。$/,
    )
  })

  it('データに無いことを聞かれたとき、代わりに分かることを、数まで 1 つの文で渡す', () => {
    const riders = '毎日何人くらいがこのバスに乗っていますか'
    const unknown = '^乗っている人の数は、このデータでは分かりません。'
    const people = '人が住んでいます（人口の \\d+%）。$'
    expect(hints(riders).linesJa).toEqual([
      expect.stringMatching(
        new RegExp(
          `${unknown}分かるのは住んでいる人の数で、土佐清水市では、.+に [\\d,]+ ${people}`,
        ),
      ),
    ])
    expect(hints(riders, IN_JAPAN).linesJa).toEqual([
      expect.stringMatching(
        new RegExp(`${unknown}分かるのは住んでいる人の数で、全国では、.+万${people}`),
      ),
    ])
    const none = sceneOf({ zero: 'served', districts: [], oneTimed: 0 })
    expect(hints(riders, none).linesJa).toEqual([
      expect.stringMatching(
        new RegExp(`${unknown}土佐清水市では、バスが 1 路線だけの場所は見つかりませんでした。`),
      ),
    ])
  })

  it('「決められない」だけ・分け方の説明だけで終わらないように、数まで 1 つの行で渡す', () => {
    expect(hints('車なしで暮らせる？').linesJa[0]).toMatch(
      /^車なしで暮らせるかは、この数だけでは決められません。土佐清水市に住む人を、.+%です。$/,
    )
    expect(hints('車なしで暮らせる？', IN_JAPAN).linesJa).toEqual([
      '車なしで暮らせるかは、この数だけでは決められません。まちの名前を言うと、駅やバス停まで歩ける人の割合をお答えします。',
    ])
    expect(hints('デマンド運行も入ってる？').linesJa).toEqual([
      expect.stringMatching(/^予約制の交通（.+）。土佐清水市で、.+に住む人は [\d,]+ 人/),
    ])
  })

  it('時刻表の無いまちでは、路線の名前で聞いても時間帯は分からないので、会社に聞くように言う', () => {
    const timeless = { weekday: null, saturday: null, sunday: null }
    const lines = [townLine({ ...timeless, source: 'national', days: null })]
    const scene = sceneOf({ lines, districts: [townDistrict(timeless)], oneTimed: 0 })
    expect(text('最終バスは何時？', scene)).toContain('バス会社か市町村の案内で確かめてください。')
    expect(text('最終バスは何時？', scene)).toContain('走らせているのは、高知西南交通です。')
    expect(text('最終バスは何時？', scene)).not.toContain('路線の名前で聞くと')
    // 通るまちは、時刻表が無くても分かる
    expect(text('島の外からも来てる？', scene)).toContain('「足摺線はどこを通る？」')
  })

  it('駅の無いまちでは、駅の近くの人を「0 人」ではなく、見つからないと言う', () => {
    expect(text('鉄道の近くに住む人は？')).toMatch(
      /^土佐清水市で、駅の近く（.+）に住む人は、見つかりません。/,
    )
    const rail = sceneOf({ byClass: { ...townRow().byClass, rail: 5_000, none: 0 } })
    expect(text('鉄道の近くに住む人は？', rail)).toContain(
      'に住む人は 5,000 人（人口の 46%）です。',
    )
  })

  it('時刻表の無いまちでは、土曜や日曜に来るかどうかは分からないと言う', () => {
    const timeless = { weekday: null, saturday: null, sunday: null }
    const scene = sceneOf({
      lines: [townLine({ ...timeless, source: 'national', days: null })],
      districts: [townDistrict(timeless)],
      ...{ oneTimed: 0, oneWeekday: null, oneNoSaturday: null, oneNoSunday: null },
    })
    expect(text('土曜も来る？', scene)).toContain('土曜や日曜に来るかどうかは分かりません。')
    expect(text('平日は何本？', scene)).toBe('')
  })

  it('時刻表が一部の路線にしか無いまちでは、時刻表のある所の話だと言う', () => {
    const partly = sceneOf({ oneTimed: 650 })
    expect(text('平日は何本？', partly)).toMatch(
      /^時刻表のある所（1 路線だけの場所に住む人の 50%）では、/,
    )
    expect(text('日曜も来る？', partly)).toContain('時刻表のある所では、日曜に 1 本も来ない所に')
    expect(text('平日は何本？')).toMatch(/^バスが 1 路線だけの場所では、平日に来るバスは/)
    expect(text('日曜も来る？')).toContain('バスが 1 路線だけの場所のうち、日曜に 1 本も来ない所に')
  })

  it('土曜と日曜も走る路線を、時刻表のある路線の中で数える', () => {
    const lines = [
      townLine(),
      townLine({ id: 'b', name: '平日線', saturday: 0, sunday: 0 }),
      townLine({ id: 'c', name: '土曜線', saturday: 3, sunday: 0 }),
      townLine({
        id: 'd',
        name: '西回り',
        weekday: null,
        saturday: null,
        sunday: null,
        days: null,
      }),
    ]
    expect(text('日曜も来る？', sceneOf({ lines, districts: [townDistrict()] }))).toContain(
      '時刻表のある 3 路線のうち、土曜も走るのは 2 路線、日曜も走るのは 1 路線です。',
    )
  })

  it('バス会社は 6 つまで並べる。内訳は、人のいる分け方だけ', () => {
    const lines = Array.from({ length: 8 }, (_, index) =>
      townLine({ id: `o${index}`, operator: `第${index + 1}バス` }),
    )
    const many = sceneOf({ lines, districts: [townDistrict({ lineId: 'o0' })] })
    expect(text('運賃はいくら？', many)).toContain('第5バス・第6バスなどです。')
    expect(text('運賃はいくら？', many)).not.toContain('第7バス')
    const noRail = sceneOf({ byClass: { ...townRow().byClass, rail: 0 } })
    expect(text('円グラフにして', noRail)).not.toContain('駅の近くが')
    expect(text('円グラフにして', noRail)).toContain('バスが 1 路線だけの所が')
  })

  it('「◯ 人に 1 人」は、近い数のときだけ言う（「1 人に 1 人」「471 人に 1 人」とは言わない）', () => {
    const { people, byClass } = townRow()
    const shareOf = (one: number): string =>
      text('何人に1人？', sceneOf({ byClass: { ...byClass, one }, oneByYear: years(one, one / 3) }))
    expect(shareOf(people * 0.25)).toContain('人口の 25%、およそ 4 人に 1 人です。')
    expect(shareOf(people * 0.95)).toContain('土佐清水市では人口の 95% です。')
    expect(shareOf(people * 0.97)).toContain('土佐清水市では人口の 97% です。')
    expect(shareOf(people * 0.55)).toContain('土佐清水市では人口の 55% です。')
    expect(shareOf(people * 0.002)).toContain('土佐清水市では人口の 1% 未満です。')
  })

  it('1 路線だけの場所が無いまちでは、「何人に 1 人」を全国のことで答え、このまちには無いと添える', () => {
    const none = sceneOf({ zero: 'served', districts: [], oneTimed: 0, oneByYear: years(0, 0) })
    expect(text('何人に1人？', none)).not.toContain('土佐清水市では人口の')
    expect(text('何人に1人？', none)).toContain('全国では人口の 9%')
    expect(text('何人に1人？', none)).toContain('土佐清水市では、バスが 1 路線だけの場所は見つかり')
  })

  it('日曜に来ない所のことと、バス停の見つからない所のことを、混ぜない', () => {
    const sunday = text('日曜にバスが来ない所は何人？')
    expect(sunday).toContain('日曜に 1 本も来ない所に住む人は')
    expect(sunday).not.toContain('バス停が見つからない場所に住む人は')
  })

  it('路線の名前の例には、番号ではなく名前のある路線を出す', () => {
    const numbered = [townLine({ id: 'n', name: '７３' }), townLine({ id: 'm', name: '山手線' })]
    const districts = [townDistrict({ lineId: 'm' })]
    expect(text('日曜も来る？', sceneOf({ lines: numbered, districts }))).toContain(
      '「山手線は日曜も来る？」',
    )
    const only = sceneOf({
      lines: numbered.slice(0, 1),
      districts: [townDistrict({ lineId: 'n' })],
    })
    expect(text('日曜も来る？', only)).not.toContain('のように、路線の名前で聞くと')
  })

  it('日曜の例には、日曜の本数が分かる路線を出す', () => {
    const untimed = { weekday: null, saturday: null, sunday: null, days: null }
    const lines = [
      townLine({ id: 'u', name: '西回り線', ...untimed }),
      townLine({ id: 't', name: '東回り線' }),
    ]
    const scene = sceneOf({ lines, districts: [townDistrict({ lineId: 't' })] })
    expect(text('日曜も来る？', scene)).toContain('「東回り線は日曜も来る？」')
  })

  it('予約制と港のデータが無いまちでは、「0 人」ではなく、見つかっていないと言う', () => {
    const island = sceneOf({ byClass: { ...townRow().byClass, booked: 0 } })
    expect(text('島は船だけ？', island)).toContain('見つかっていません')
    expect(text('島は船だけ？', island)).not.toContain('0 人')
    expect(text('デマンド運行も入ってる？', island)).toContain('見つかっていません')
    expect(text('デマンド運行も入ってる？', island)).not.toContain('島に住む人')
  })
})

describe('どのまちのことか', () => {
  const listed = (code: string, prefecture: string, name: string) => ({
    ...{ code, prefecture, name, label: `${prefecture}${name}`, people: 20_000, one: 100 },
    ...{ bounds: { west: 132, south: 32, east: 133, north: 33 } },
  })
  const ROWS = [
    listed('39209', '高知県', '土佐清水市'),
    listed('39386', '高知県', 'いの町'),
    listed('22209', '静岡県', '島田市'),
    listed('13206', '東京都', '府中市'),
    listed('34208', '広島県', '府中市'),
  ]
  const TOWNS = new Map([
    ['22209', townRow({ code: '22209', name: '島田市', label: '静岡県島田市' })],
    ['39209', townRow()],
  ])
  const ask = (question: string, over: { hasSpot?: boolean; town?: null } = {}) =>
    hintsFor(question, { town: TOWN, nation: NATION, hasSpot: false, ...over })

  beforeEach(() => {
    clearMunicipalityCache()
    clearBusContextCache()
    for (const each of Object.values(db)) each.mockReset()
    db.transitOverview.mockResolvedValue(overviewRow())
    db.transitMunicipalityList.mockResolvedValue(ROWS)
    db.transitMunicipality.mockImplementation(async (code: string) => TOWNS.get(code) ?? null)
  })

  it('名前が出てこなければ、開いているまち。出てくれば、そのまち', async () => {
    expect((await ask('廃止されるの？')).linesJa.join('')).toContain('土佐清水市では')
    expect((await ask('島田市のバスは廃止されるの？')).linesJa.join('')).toContain('島田市では')
  })

  it('2 つのまち・どちらか分からない名前なら、付けない', async () => {
    expect((await ask('島田市と土佐清水市の日曜は？')).linesJa).toEqual([])
    expect((await ask('府中市は日曜も来る？')).linesJa).toEqual([])
  })

  it('「1 万人くらいの町」を、いの町と読まない', async () => {
    const { linesJa } = await ask('人口1万人くらいの町を教えて', { town: null })
    expect(linesJa[0]).toContain('まちを探したり')
    expect(db.transitMunicipality).not.toHaveBeenCalled()
  })

  it('地区や路線の名前が出てくるか、地図で場所を選んでいれば、まち全体の手本は付けない', async () => {
    expect((await ask('日曜も来る？')).linesJa).not.toEqual([])
    for (const question of ['中浜は日曜も来る？', '足摺線は日曜も来る？', '5系統は日曜も来る？']) {
      expect((await ask(question)).linesJa, question).toEqual([])
    }
    expect((await ask('日曜も来る？', { hasSpot: true })).linesJa).toEqual([])
  })

  it('文章を頼まれたときは、付けない（頼まれた形で書かせる）', async () => {
    expect((await ask('日曜のことを3行でまとめて')).linesJa).toEqual([])
  })

  it('手本の文は、そのまま答えにしても、照合を通る', async () => {
    const questions = [
      '廃止されるの？',
      'いつの時刻表？',
      'なんでオレンジなの？',
      '日曜も来る？',
      '平日は何本？',
    ]
    const more = [
      '画面の使い方は？',
      '何がわかる地図？',
      'AIは何ができる？',
      'うちの近所のバスは？',
      'どの地区から？',
      'スクールバスは？',
      '出典は？',
      '円グラフにして',
      '島は船だけ？',
      '昔と比べて？',
      'なんでこんなに多いの？',
      'こんなに空白があるの？',
      '最終バスは何時？',
      '島の外からも来てる？',
      '鉄道の近くに人はいる？',
      '観光に使える？',
      '何人くらい乗ってる？',
      '将来は増えるの？',
      'なぜ1路線だけを見るの？',
      '引っ越すならどこがいい？',
      '多い方ですか',
      'まちの名前を入れても開かない',
      'バスのルートは？',
    ]
    for (const code of ['39209', null]) {
      const context = await busContext(code, null)
      const facts = [...context.knowledge, ...context.nation, ...(context.town?.facts ?? [])]
      for (const question of [...questions, ...more]) {
        const { linesJa } = await hintsFor(question, { ...context.values, hasSpot: false })
        if (linesJa.length === 0) continue
        const answer = linesJa.join('\n')
        expect(checkAnswer({ answer, question, facts, language: 'ja' }), answer).toEqual([])
      }
    }
  })
})
