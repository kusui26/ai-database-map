/**
 * **地図レポートの HTML**（PR-13・`docs/260912_gui_chat_protocol.md` §4.3(b)）。
 *
 * 母艦（MulmoTerminal / MulmoClaude）の `presentHtml` に渡せる**自己完結の 1 ページ**を組む。
 * 生成は純粋（タイルの時刻解決・DB 参照は呼び出し側が済ませて渡す）なので、
 * ネットワーク無しでテストできる。
 *
 * 守っている制約（§3 の表・§4.3(b)）：
 * - **fetch / XHR / WebSocket を使わない**。母艦の CSP は `connect-src 'none'` なので、
 *   通信する地図（MapLibre）は動かない。タイルは Leaflet が `<img>` で読む
 * - **外部スクリプトを読まない**（Leaflet はインライン同梱）。オフラインでも枠と凡例は出る
 * - **印の意味は Web UI と同じ**：起点＝アクセントの点／行き先＝緑の番号丸／
 *   一覧の駅＝アクセントの輪（`stations-highlight` と同じ）／半径円＝アクセントの薄い円／
 *   色分けの駅＝段の色の丸に濃い縁（`coloringSource.ts` と同じ・数千駅になるので canvas で描く・B5c）／
 *   よく行く場所（色分けのエリアが起点の駅から N m・2026-12-12・PR-5）＝同心円の破線と「10km」・起点の中を抜いた菱形の枠と駅名・
 *   上限より高い駅の白い小さな輪（`ringsSource.ts` と同じ値・`map-report/rings.ts`）
 * - **出典・限界・免責・生成時刻を必ず本文に出す**。地図だけを切り取って使われても、
 *   何のデータで、いつの、何が言えないかが読める（`docs/260824_flood.md` §7.5）
 * - 本文・ラベルは**すべてエスケープ**して書き出す（`shared/viewer/vnode.ts` の直列化）
 */

import { type ColoredPoint, type MapScene, type ScenePoint } from '@/domain/map/scene'
import {
  ABOVE_MAX_FILL,
  ABOVE_MAX_STROKE,
  COLORED_STROKE_COLOR,
  coloringScopeJa,
  FLAGGED_NOTE_JA,
  isColored,
} from '@/domain/style/coloring'
import {
  ORIGIN_FILL,
  RING_COLOR,
  RING_DASH,
  RING_LABEL_COLOR,
  RING_LINE_WIDTH_PX,
} from '@/domain/style/rings'
import { type StationClassesResponse } from '@/shared/area-summary'
import { ACCENT_COLOR } from '@/shared/constants'
import { el, escapeText, vnodeToHtml, type VNode } from '@/shared/viewer/vnode'
import { originDiamondSvg, reportRingsOf, type DiamondSvg, type ReportRings } from './rings'

/**
 * ベースマップ（地理院 淡色**ラスタ**）。
 * Web UI はベクタタイルだが、ここは `<img>` で読める形でなければならない。
 */
export const BASEMAP_TILE_URL = 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png'

/** ベースマップの出典（配信元の表記どおり）。 */
export const BASEMAP_ATTRIBUTION = '出典：地理院タイル（国土地理院）'

/** 行き先（避難先）の色（`evacuationPointsSource.ts` と同じ値）。 */
const DESTINATION_COLOR = '#047857'

/** 地理院ラスタの最大配信ズーム。 */
const BASEMAP_MAX_NATIVE_ZOOM = 18

/**
 * 駅名を地図に出す上限。
 * これを超えると名前が重なって**どれも読めなくなる**ので、点だけにして一覧に任せる
 * （実機で 5 件の避難先の名前が重なり、判読できなくなったのが発端）。
 */
const MAX_LABELLED_STATIONS = 12

/** 時刻を差し込み終えた、そのまま `L.tileLayer` に渡せる 1 枚。 */
export type MapReportLayer = {
  readonly key: string
  readonly labelJa: string
  /** `{z}/{x}/{y}` だけが残った URL（キキクルの時刻は解決済み）。 */
  readonly url: string
  readonly opacity: number
  readonly minZoom: number
  readonly maxNativeZoom: number
  readonly attribution: string
  /** キキクルのように「いつの面か」が要るレイヤの表示（無ければ null）。 */
  readonly timeLabelJa: string | null
}

export type MapReportInput = {
  readonly title: string
  readonly scene: MapScene
  readonly layers: readonly MapReportLayer[]
  /** 限界・注意（ハザードの免責、描けなかったもの、など）。**全部出す**。 */
  readonly notesJa: readonly string[]
  readonly generatedAtJa: string
  readonly assets: { readonly js: string; readonly css: string; readonly version: string }
}

/** 駅名を地図に出せる件数を超えたか（超えたら本文で断る）。 */
export function stationLabelsOmitted(scene: MapScene): boolean {
  return scene.points.filter((point) => point.kind === 'station').length > MAX_LABELLED_STATIONS
}

/** 地図が接続する（＝タイル画像を取る）ホスト。CSP の `img-src` に宣言する。 */
export function mapReportTileOrigins(
  layers: readonly { readonly url: string }[],
): readonly string[] {
  const urls = [BASEMAP_TILE_URL, ...layers.map((layer) => layer.url)]
  return [...new Set(urls.map((url) => new URL(url.replace(/\{[a-z]+\}/g, '0')).origin))]
}

// --- 本文（凡例・注記） -------------------------------------------------

/** 凡例の 1 行（色の見本＋名前＋出典）。 */
function legendRow(swatch: VNode, labelJa: string, sourceJa: string | null): VNode {
  return el('li', {
    cls: 'legend-row',
    children: [
      swatch,
      el('span', { cls: 'legend-label', text: labelJa }),
      sourceJa === null ? null : el('span', { cls: 'legend-source', text: sourceJa }),
    ],
  })
}

/** 印の凡例（この地図に実際に出ている印だけ）。 */
function markerLegend(points: readonly ScenePoint[], hasCircle: boolean): readonly VNode[] {
  const kinds = new Set(points.map((point) => point.kind))
  return [
    ...(kinds.has('origin')
      ? [legendRow(el('span', { cls: 'sw mk-origin' }), '起点（聞かれた場所）', null)]
      : []),
    ...(kinds.has('destination')
      ? [
          legendRow(
            el('span', { cls: 'sw mk-dest', text: '1' }),
            '行き先（番号は一覧と同じ）',
            null,
          ),
        ]
      : []),
    ...(kinds.has('station')
      ? [legendRow(el('span', { cls: 'sw mk-station' }), '一覧の駅', null)]
      : []),
    ...(hasCircle ? [legendRow(el('span', { cls: 'sw sw-circle' }), '集計の半径', null)] : []),
  ]
}

/** ハザードの面の凡例（不透明度と出典、キキクルは「いつの面か」も）。 */
function layerLegend(layers: readonly MapReportLayer[]): readonly VNode[] {
  return layers.map((layer) =>
    legendRow(
      el('span', { cls: 'sw sw-layer', style: { opacity: String(layer.opacity) } }),
      layer.timeLabelJa === null ? layer.labelJa : `${layer.labelJa}（${layer.timeLabelJa}）`,
      layer.attribution,
    ),
  )
}

/** 色分けの凡例の 1 行（段の色・範囲・駅の数）。 */
function coloredRow(color: string, labelJa: string, count: number, noteJa: string | null): VNode {
  return el('li', {
    cls: 'legend-row',
    children: [
      el('span', { cls: 'sw sw-colored', style: { background: color } }),
      el('span', { cls: 'legend-label', text: labelJa }),
      noteJa === null ? null : el('span', { cls: 'legend-source', text: noteJa }),
      el('span', { cls: 'legend-count', text: `${count.toLocaleString('en-US')} 駅` }),
    ],
  })
}

/** 段と参考値の行（色分けしなかったときは「強調して出した駅」の 1 行）。 */
function coloredRows(classes: StationClassesResponse): readonly VNode[] {
  const { legend } = classes
  if (!isColored(legend)) {
    return [coloredRow(ACCENT_COLOR, '色分けしていない駅（強調）', classes.stations.length, null)]
  }
  return [
    ...legend.classes.map((cls) => coloredRow(cls.color, cls.labelJa, cls.count, null)),
    ...(legend.flagged.count === 0
      ? []
      : [
          coloredRow(
            legend.flagged.color,
            legend.flagged.labelJa,
            legend.flagged.count,
            FLAGGED_NOTE_JA,
          ),
        ]),
  ]
}

/** 見本・言い方・駅の数（数が無ければ出さない）の 1 行。 */
function swatchRow(swatch: VNode, labelJa: string, count: number | null): VNode {
  return el('li', {
    cls: 'legend-row',
    children: [
      swatch,
      el('span', { cls: 'legend-label', text: labelJa }),
      count === null
        ? null
        : el('span', { cls: 'legend-count', text: `${count.toLocaleString('en-US')} 駅` }),
    ],
  })
}

/**
 * よく行く場所の行（2026-12-12・不動産 PR-5・Web の札の凡例と同じ言葉）：上限より高い駅（白い小さな輪と数）・同心円（起点からの
 * 直線距離）・起点の駅（菱形の枠）。上限も同心円も無い色分けでは何も足さない。
 */
function originRows(classes: StationClassesResponse): readonly VNode[] {
  const { limit } = classes
  const rings = classes.rings ?? []
  const origins = [...new Set(rings.map((ring) => ring.origin.labelJa))]
  return [
    ...(limit === undefined
      ? []
      : [swatchRow(el('span', { cls: 'sw sw-above' }), limit.aboveLabelJa, limit.aboveCount)]),
    ...rings.map((ring) =>
      swatchRow(
        el('span', { cls: 'sw sw-ring' }),
        `${ring.origin.labelJa}からの直線距離（${ring.labelsJa.join('・')}）`,
        null,
      ),
    ),
    ...origins.map((name) => swatchRow(el('span', { cls: 'sw sw-origin' }), `起点：${name}`, null)),
  ]
}

/** 色分けの凡例（指標・エリアと駅の数・段・出典）。注意は「読むときの注意」に入る（`build.ts`）。 */
function coloringSection(scene: MapScene): readonly VNode[] {
  const classes = scene.coloring?.resolved?.classes
  if (classes === undefined) return []
  return [
    el('section', {
      cls: 'coloring',
      children: [
        el('h2', { text: `色分け：${classes.legend.titleJa}` }),
        el('p', { cls: 'coloring-scope', text: coloringScopeJa(classes) }),
        el('ul', { children: [...coloredRows(classes), ...originRows(classes)] }),
        el('p', { cls: 'legend-source', text: `出典：${classes.legend.sourceJa}` }),
      ],
    }),
  ]
}

/**
 * 地図の番号 → 名前の一覧。
 * 行き先は近接して並ぶことが多く、名前を地図に重ねると**どれも読めなくなる**——
 * 地図には番号だけを置き、名前はここで読ませる（一覧パネルと同じ並び）。
 */
function numberedList(points: readonly ScenePoint[]): readonly VNode[] {
  const destinations = points.filter(
    (point) => point.kind === 'destination' && point.index !== null,
  )
  if (destinations.length === 0) return []
  return [
    el('section', {
      cls: 'numbered',
      children: [
        el('h2', { text: '地図の番号' }),
        el('ol', {
          children: destinations.map((point) =>
            el('li', {
              attrs: { value: point.index ?? 1 },
              text: point.labelJa ?? '（名前なし）',
            }),
          ),
        }),
      ],
    }),
  ]
}

/** 本文（地図の下に置く凡例と注記）。 */
function bodySections(input: MapReportInput): string {
  const rows = [
    ...markerLegend(input.scene.points, input.scene.circle !== null),
    ...layerLegend(input.layers),
    legendRow(el('span', { cls: 'sw sw-base' }), '背景地図', BASEMAP_ATTRIBUTION),
  ]
  const sections = [
    el('h1', { text: input.title }),
    el('div', { attrs: { id: 'map', role: 'application', 'aria-label': input.title } }),
    ...coloringSection(input.scene),
    el('section', {
      cls: 'legend',
      children: [el('h2', { text: '凡例と出典' }), el('ul', { children: rows })],
    }),
    ...numberedList(input.scene.points),
    el('section', {
      cls: 'notes',
      children: [
        el('h2', { text: '読むときの注意' }),
        el('ul', {
          children: input.notesJa.map((note) => el('li', { text: note })),
        }),
      ],
    }),
    el('footer', {
      text: `${input.generatedAtJa} 生成 ／ AI Database Map ／ 地図描画 Leaflet ${input.assets.version}`,
    }),
  ]
  return sections.map(vnodeToHtml).join('\n')
}

// --- 描画スクリプト -----------------------------------------------------

/** ブラウザへ渡す描画データ（**JSON だけ**・関数は無い）。 */
type MapReportData = {
  readonly basemap: {
    readonly url: string
    readonly attribution: string
    readonly maxNativeZoom: number
  }
  readonly layers: readonly Omit<MapReportLayer, 'labelJa' | 'key' | 'timeLabelJa'>[]
  readonly points: readonly ScenePoint[]
  /** 色分けの駅（段の色・ホバーの文・上限より高い駅）。 */
  readonly colored: readonly ColoredPoint[]
  /** 色分けの同心円と起点（起点の駅から N m の色分けだけ・2026-12-12・PR-5）と、起点の菱形の枠。 */
  readonly rings: ReportRings
  readonly diamond: DiamondSvg
  readonly circle: MapScene['circle']
  readonly focus: MapScene['focus']
  readonly maxLabelledStations: number
}

/**
 * 埋め込む JSON。`<` を退避して `</script>` での抜け出しを塞ぐ
 * （ラベルはツール入力に由来しうるので、ここは必ず通す）。
 */
function embeddedJson(data: MapReportData): string {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}

/** 色分けの駅の点の半径（px）と、上限より高い駅の白い輪の半径（ひと回り小さく・Web の地図と同じ比）。 */
const COLORED_RADIUS_PX = 5.5
const ABOVE_MAX_RADIUS_PX = 3
/** 同心円を描く面の重なり（駅の点の面〈400〉より下・地図のタイル〈200〉より上）。 */
const RINGS_PANE_Z_INDEX = 350
/** 同心円の破線（px・線の太さに破線の長さを掛けたもの＝Web の地図の `line-dasharray` と同じ見た目）。 */
const RING_DASH_ARRAY = RING_DASH.map((length) => length * RING_LINE_WIDTH_PX).join(' ')

/**
 * 描画本体。**fetch も XHR も使わない**（タイルは Leaflet が `<img>` で読む）。
 * マーカーは `document.createElement` ＋ `textContent` で組む（`innerHTML` を使わない）。起点の菱形の SVG も
 * `createElementNS` で組む（埋め込むのは線の座標と色だけ）。
 */
const DRAW_JS = /* js */ `
'use strict';
(function () {
  var D = window.MAP_DATA;
  var map = L.map('map', { zoomControl: true, attributionControl: true, scrollWheelZoom: true });
  L.tileLayer(D.basemap.url, {
    attribution: D.basemap.attribution, maxZoom: 19, maxNativeZoom: D.basemap.maxNativeZoom
  }).addTo(map);
  // ハザードの面は base 先・overlay 後の順で渡ってくる（domain/map/scene の描画順）。
  D.layers.forEach(function (layer) {
    L.tileLayer(layer.url, {
      opacity: layer.opacity, minZoom: layer.minZoom, maxZoom: 19,
      maxNativeZoom: layer.maxNativeZoom, attribution: layer.attribution
    }).addTo(map);
  });

  var bounds = [];
  // 色分けの同心円（起点の駅から N m の色分けだけ）。駅の点より下の面に、押せない破線で描く。
  if (D.rings.rings.length > 0) {
    map.createPane('rings');
    map.getPane('rings').style.zIndex = ${RINGS_PANE_Z_INDEX};
    D.rings.rings.forEach(function (ring) {
      L.polyline(ring.latLngs, {
        pane: 'rings', color: '${RING_COLOR}', weight: ${RING_LINE_WIDTH_PX}, opacity: 1,
        dashArray: '${RING_DASH_ARRAY}', interactive: false
      }).addTo(map);
    });
  }
  // 色分けの駅（数千駅になるので canvas で描く）。印は一定の大きさ・濃い縁。上限より高い駅は白い小さな輪で、段の色の点の下に描く
  // （Web の地図と同じ）。ホバーで名前と、値と段・添え書き・起点からの距離（あるものだけ・1 行ずつ）。
  if (D.colored.length > 0) {
    var renderer = L.canvas({ padding: 0.5 });
    var above = D.colored.filter(function (p) { return p.aboveMax; });
    var within = D.colored.filter(function (p) { return !p.aboveMax; });
    above.concat(within).forEach(function (p) {
      var look = p.aboveMax
        ? { radius: ${ABOVE_MAX_RADIUS_PX}, color: '${ABOVE_MAX_STROKE}', weight: 1, fill: '${ABOVE_MAX_FILL}' }
        : { radius: ${COLORED_RADIUS_PX}, color: '${COLORED_STROKE_COLOR}', weight: 1.25, fill: p.color };
      var marker = L.circleMarker([p.lat, p.lon], {
        renderer: renderer, radius: look.radius, color: look.color, weight: look.weight,
        opacity: 1, fillColor: look.fill, fillOpacity: 1
      });
      var tip = document.createElement('div');
      var name = document.createElement('strong');
      name.textContent = p.nameJa;
      tip.appendChild(name);
      p.detailLinesJa.forEach(function (line) {
        var row = document.createElement('div');
        row.textContent = line;
        tip.appendChild(row);
      });
      marker.bindTooltip(tip, { direction: 'top', offset: [0, -6] });
      marker.addTo(map);
      bounds.push([p.lat, p.lon]);
    });
  }
  // 円の上の言い方と起点の印（点の上に置き、押せない＝下の駅の点のホバーを邪魔しない）。
  D.rings.rings.forEach(function (ring) {
    var label = document.createElement('div');
    label.className = 'ring-label';
    label.textContent = ring.labelJa;
    L.marker(ring.labelAt, {
      icon: L.divIcon({ html: label, className: '', iconSize: null }), interactive: false, keyboard: false
    }).addTo(map);
  });
  function diamondElement() {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', String(D.diamond.size));
    svg.setAttribute('height', String(D.diamond.size));
    svg.setAttribute('viewBox', '0 0 ' + D.diamond.size + ' ' + D.diamond.size);
    D.diamond.strokes.forEach(function (stroke) {
      var path = document.createElementNS(NS, 'path');
      path.setAttribute('d', stroke.d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', stroke.color);
      path.setAttribute('stroke-width', String(stroke.width));
      svg.appendChild(path);
    });
    return svg;
  }
  D.rings.origins.forEach(function (origin) {
    var mark = document.createElement('div');
    mark.className = 'origin-mark';
    mark.appendChild(diamondElement());
    var name = document.createElement('div');
    name.className = 'origin-label';
    name.textContent = origin.labelJa;
    mark.appendChild(name);
    var half = D.diamond.size / 2;
    L.marker([origin.lat, origin.lon], {
      icon: L.divIcon({ html: mark, className: '', iconSize: [D.diamond.size, D.diamond.size], iconAnchor: [half, half] }),
      interactive: false, keyboard: false
    }).addTo(map);
  });
  if (D.circle !== null) {
    L.circle([D.circle.lat, D.circle.lon], {
      radius: D.circle.radiusM, color: '${ACCENT_COLOR}', weight: 1.5,
      opacity: 0.5, fillColor: '${ACCENT_COLOR}', fillOpacity: 0.08
    }).addTo(map);
    bounds.push([D.circle.lat, D.circle.lon]);
  }

  var labelledStations = D.points.filter(function (p) { return p.kind === 'station'; }).length
    <= D.maxLabelledStations;
  function showsLabel(point) {
    // 行き先は番号で示し、名前は本文の一覧で読む（重なって読めなくなるため）。
    if (point.kind === 'destination') return false;
    if (point.kind === 'station') return labelledStations;
    return true;
  }
  function markerElement(point) {
    var wrap = document.createElement('div');
    wrap.className = 'mk';
    if (point.labelJa && showsLabel(point)) {
      var label = document.createElement('div');
      label.className = 'mk-label mk-label-' + point.kind;
      label.textContent = point.labelJa;
      wrap.appendChild(label);
    }
    var dot = document.createElement('div');
    dot.className = 'mk-' + point.kind;
    if (point.kind === 'destination' && point.index !== null) dot.textContent = String(point.index);
    dot.title = point.labelJa || '';
    wrap.appendChild(dot);
    return wrap;
  }
  D.points.forEach(function (point) {
    L.marker([point.lat, point.lon], {
      icon: L.divIcon({ html: markerElement(point), className: '', iconSize: null }),
      keyboard: false, title: point.labelJa || ''
    }).addTo(map);
    bounds.push([point.lat, point.lon]);
  });

  // 収まりを決める：同心円があればいちばん外の円が入る範囲（Web の地図と同じ）、半径の円があれば円が入る範囲、点が複数なら全部、
  // 1 点なら寄る。
  if (D.rings.bounds !== null) {
    map.fitBounds(D.rings.bounds, { padding: [16, 16] });
  } else if (D.circle !== null) {
    map.fitBounds(L.latLng(D.circle.lat, D.circle.lon).toBounds(D.circle.radiusM * 2.4), { padding: [16, 16] });
  } else if (bounds.length > 1) {
    map.fitBounds(L.latLngBounds(bounds), { padding: [28, 28], maxZoom: 15 });
  } else if (bounds.length === 1) {
    map.setView(bounds[0], (D.focus && D.focus.zoom) || 14);
  } else if (D.focus !== null) {
    map.setView([D.focus.lat, D.focus.lon], D.focus.zoom || 12);
  } else {
    map.setView([36.2, 138.2], 5); // 日本全体（描くものが無いときの既定）
  }
})();
`

/** ページの見た目（印の意味は Web UI と同じ・`shared/viewer/styles.ts` と同系の地味さ）。 */
const PAGE_CSS = /* css */ `
  :root { color-scheme: light; }
  * { box-sizing: border-box; margin: 0; }
  body { font: 14px/1.7 system-ui, -apple-system, "Hiragino Sans", sans-serif; color: #0f172a;
         background: #fff; padding: 16px; max-width: 1080px; margin: 0 auto; }
  h1 { font-size: 17px; margin-bottom: 10px; }
  h2 { font-size: 13px; color: #475569; margin: 14px 0 6px; }
  #map { height: min(62vh, 560px); min-height: 320px; border: 1px solid #e2e8f0;
         border-radius: 12px; overflow: hidden; }
  .legend ul, .notes ul { list-style: none; padding: 0; }
  .legend-row { display: flex; align-items: center; gap: 8px; font-size: 12.5px; margin: 3px 0; }
  .legend-label { font-weight: 600; }
  .legend-source { color: #64748b; font-size: 11.5px; }
  .numbered ol { margin: 0; padding-left: 1.6em; font-size: 12.5px; }
  .numbered li { margin: 2px 0; }
  .notes li { font-size: 12.5px; color: #475569; margin: 3px 0; padding-left: 1em;
              text-indent: -1em; }
  .notes li::before { content: "・"; }
  footer { margin-top: 14px; font-size: 11.5px; color: #94a3b8; }
  .sw { display: inline-block; width: 18px; height: 18px; flex: 0 0 18px; border-radius: 50%; }
  .sw-circle { background: ${ACCENT_COLOR}14; border: 1.5px solid ${ACCENT_COLOR}80; }
  .sw-layer { background: #dc2626; border-radius: 4px; }
  .sw-base { background: #e8ecef; border: 1px solid #cbd5e1; border-radius: 4px; }
  .sw-colored { width: 12px; height: 12px; flex: 0 0 12px; border: 1.5px solid ${COLORED_STROKE_COLOR}; }
  .legend-count { margin-left: auto; color: #64748b; font-size: 12px; font-variant-numeric: tabular-nums; }
  .coloring-scope { font-size: 12.5px; color: #475569; }
  .coloring ul { list-style: none; padding: 0; max-width: 420px; }
  .mk { position: relative; }
  .mk-origin, .sw.mk-origin { width: 14px; height: 14px; border-radius: 50%;
    background: ${ACCENT_COLOR}; border: 2px solid #fff; box-shadow: 0 0 0 4px ${ACCENT_COLOR}40; }
  .mk-destination, .sw.mk-dest { width: 22px; height: 22px; border-radius: 50%;
    background: ${DESTINATION_COLOR}; border: 2px solid #fff; color: #fff; font-size: 12px;
    font-weight: 600; display: flex; align-items: center; justify-content: center; }
  .mk-station, .sw.mk-station { width: 16px; height: 16px; border-radius: 50%;
    background: ${ACCENT_COLOR}24; border: 2.5px solid ${ACCENT_COLOR}; }
  .mk-label { position: absolute; bottom: calc(100% + 3px); left: 50%; transform: translateX(-50%);
    white-space: nowrap; font-size: 12px; font-weight: 600;
    text-shadow: 0 0 3px #fff, 0 0 3px #fff, 0 0 3px #fff; }
  .mk-label-origin, .mk-label-station { color: ${ACCENT_COLOR}; }
  .mk-label-destination { color: ${DESTINATION_COLOR}; }
  .leaflet-div-icon { background: transparent; border: 0; }
  .sw-above { width: 8px; height: 8px; flex: 0 0 8px; margin: 0 2px; background: ${ABOVE_MAX_FILL};
    border: 1px solid ${ABOVE_MAX_STROKE}; }
  .sw-ring { width: 12px; height: 12px; flex: 0 0 12px; border: 1.5px dashed ${RING_COLOR}; }
  .sw-origin { width: 9px; height: 9px; flex: 0 0 9px; margin: 0 1.5px; border-radius: 0;
    border: 2px solid ${ORIGIN_FILL}; transform: rotate(45deg); }
  .ring-label { position: absolute; transform: translate(-50%, -50%); white-space: nowrap;
    font-size: 11px; color: ${RING_LABEL_COLOR};
    text-shadow: 0 0 2px #fff, 0 0 2px #fff, 0 0 2px #fff; }
  .origin-mark { position: relative; }
  .origin-mark svg { display: block; }
  .origin-label { position: absolute; bottom: calc(100% - 2px); left: 50%; transform: translateX(-50%);
    white-space: nowrap; font-size: 12px; font-weight: 600; color: ${ORIGIN_FILL};
    text-shadow: 0 0 3px #fff, 0 0 3px #fff, 0 0 3px #fff; }
`

/** 地図レポート 1 ページを組み立てる。 */
export function buildMapReportHtml(input: MapReportInput): string {
  const data: MapReportData = {
    basemap: {
      url: BASEMAP_TILE_URL,
      attribution: BASEMAP_ATTRIBUTION,
      maxNativeZoom: BASEMAP_MAX_NATIVE_ZOOM,
    },
    layers: input.layers.map((layer) => ({
      url: layer.url,
      opacity: layer.opacity,
      minZoom: layer.minZoom,
      maxNativeZoom: layer.maxNativeZoom,
      attribution: layer.attribution,
    })),
    points: input.scene.points,
    colored: input.scene.coloring?.resolved?.points ?? [],
    rings: reportRingsOf(input.scene.coloring?.resolved?.classes.rings ?? []),
    diamond: originDiamondSvg(),
    circle: input.scene.circle,
    focus: input.scene.focus,
    maxLabelledStations: MAX_LABELLED_STATIONS,
  }
  return [
    '<!doctype html>',
    '<html lang="ja">',
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeText(input.title)}</title>`,
    `<style>${input.assets.css}\n${PAGE_CSS}</style>`,
    '</head>',
    '<body>',
    bodySections(input),
    `<script>${input.assets.js}</script>`,
    `<script>window.MAP_DATA = ${embeddedJson(data)};</script>`,
    `<script>${DRAW_JS}</script>`,
    '</body>',
    '</html>',
  ].join('\n')
}
