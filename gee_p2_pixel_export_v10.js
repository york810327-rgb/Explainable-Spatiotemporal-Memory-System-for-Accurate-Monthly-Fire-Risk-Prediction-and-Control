// =====================================================================================
// P2 / 轨一 —— v10：18 个正式短名单事件的像元 × 火后年份恢复轨迹导出
// gee_p2_pixel_export_v10.js
// =====================================================================================
// 【与 v9 的区别（算法/列不变，只换事件与研究区）】
//   * EVENTS = 18 个「独立火场候选」（p2_event_shortlist_formal.csv）
//   * REGION = 该事件主火场（main_complex）的 0.25° 子格并集 ∩ 中国境内（FAO/GAUL）
//       —— 不是 3° 候选格，也不是矩形 bbox；子格来自 p2_complex_subcells.csv
//       —— 不裁中国境内外来火会混进研究区（EV2007_101_22 主火场落在老挝）
//   * PREFIX = P2_30m_<事件号>，如 P2_30m_EV2007_101_22
//   * T2 audit 新增 coverage_A（MCD 覆盖率 / 查漏判，口径同 threshold_metrics_v2）：
//       分子 |dNBR>=0.30 候选 ∧ MCD 森林过火|、分母 |MCD 森林过火|，均在 30 m 计数
//   * 火月 months 由 P2_candidate_fire_months 的主火月回填（未跑预筛时暂为 [3,4]）
//       先跑慢恢复预筛并执行 p2_slow_recovery_rank.py 回填火月，再导出；
//       未回填就直接跑可能跨月重复（本地 p2_local_build.py 会硬断言拦下）
//
// 【跑法】只改 EVENT_INDEX（0..17）-> Run -> Tasks 里 RUN ALL（5 个任务）
//   T1 mcd_counts(12 行)  T2 audit  T3 pixels  T4 mcd_pixels  T5 climate
//   建议先跑 2–3 场确认本地流程，再扩到 4–8 场。
//
// 【两个必须先知道的口径】
//   1) 本地 p2_local_build.py 目前按「单一火月」验证过；若 months 填了多个月，
//      同一空间像元可能以不同 fire_month 导出两次（pixel_key 不同），本地会硬拦。
//      所以 EVENTS 里默认只放主火月；要合并多月，先改本地去重逻辑。
//   2) 候选定义仍是：dNBR>=0.30 ∧ obs>=2 ∧ 同月 MCD 支撑<=500 m ∧ 森林(IGBP 1-5)，
//      窗口 = 火月结束 + 30 天起、120 天；nbr_m1 是同窗口上一年。
//      （dNBR>=0.15 是区域散斑场，已弃用；不要回退）
//
// 【已验证事实（不要回退）】
//   * 零 getInfo：所有结果走 Drive 任务，Console 只输出静态文字
//   * 要素几何置空 => CSV 无 .geo 列；pixel_key 为硬主键
//   * 像元间距 30 m、block_id 为 50 km 米制网格（空间阻断 CV 用）
//   * 2003 黑龙江东部事件已实测：120 原始斑块 -> 44 (>=1 ha) -> 27 有效斑块
// =====================================================================================


// -------------------------------------------------------------------------------------
// 1. 参数
// -------------------------------------------------------------------------------------

// -------------------------------------------------------------------------------------
// 事件清单：18 个正式短名单（独立火场候选）
//   cells = 该事件主火场的 0.25° 子格左下角；REGION = 这些子格的并集
//   months = 主火月（P2_candidate_fire_months 的最大月；未跑预筛时默认 [3,4]）
// 跑法：只改 EVENT_INDEX -> Run -> Tasks 里 RUN ALL（5 个任务）
// -------------------------------------------------------------------------------------

// >>> EVENTS_BEGIN
var EVENTS = [
  { id: 'EV2007_101_22', year: 2007, region: '滇南', complex: 'C2007_008', area_km2: 4037.5, months: [4], cells: [[100,21],[100.25,21],[100.5,21],[100.75,21],[101,21],[101.25,21],[101.5,21],[101.75,21],[102,21],[102.5,21],[102.75,21],[100,21.25],[100.25,21.25],[100.5,21.25],[100.75,21.25],[101,21.25],[101.75,21.25],[102,21.25],[102.25,21.25],[102.5,21.25],[102.75,21.25],[100,21.5],[100.25,21.5],[100.5,21.5],[100.75,21.5],[101,21.5],[101.75,21.5],[102,21.5],[102.25,21.5],[102.5,21.5],[102.75,21.5],[101.5,21.75],[101.75,21.75],[102,21.75],[102.25,21.75],[102.5,21.75],[102.75,21.75],[101.5,22],[101.75,22],[102,22],[102.25,22],[102.5,22],[102.75,22],[101.5,22.25],[101.75,22.25],[102,22.25],[102.25,22.25],[102.5,22.25],[102.75,22.25],[102.25,22.5],[102.5,22.5],[102.75,22.5]] },
  { id: 'EV2012_98_22', year: 2012, region: '滇南', complex: 'C2012_009', area_km2: 1146.3, months: [3], cells: [[98.25,21],[98.5,21],[98.75,21],[99,21],[99.25,21],[98,21.25],[98.25,21.25],[98.5,21.25],[98.75,21.25],[99,21.25],[99.25,21.25],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99,21.5],[99.25,21.5],[99.5,21.5],[98,21.75],[98.25,21.75],[99,21.75],[99.75,21.75],[97.75,22],[98,22],[98.25,22],[99,22],[99.75,22]] },
  { id: 'EV2014_119_52', year: 2014, region: '黑龙江北部', complex: 'C2014_013', area_km2: 1966.1, months: [3], cells: [[118,51],[118.25,51],[118.5,51],[118.75,51],[119,51],[120,51],[118,51.25],[118.25,51.25],[118.5,51.25],[118.75,51.25],[119,51.25],[119.25,51.25],[119.5,51.25],[119.75,51.25],[120,51.25],[118,51.5],[118.25,51.5],[118.5,51.5],[118.75,51.5],[119,51.5],[119.25,51.5],[119.5,51.5],[119.75,51.5],[120,51.5],[118,51.75],[118.25,51.75],[118.5,51.75],[118.75,51.75],[120,51.75],[120.25,51.75],[118,52],[118,52.25],[118.25,52.25],[118,52.5],[118.25,52.75],[118.25,53],[118.5,53.25],[118.5,53.5]] },
  { id: 'EV2001_98_22', year: 2001, region: '滇南', complex: 'C2001_030', area_km2: 1008.1, months: [4], cells: [[98.5,21],[98.75,21],[98.25,21.25],[98.75,21.25],[99,21.25],[99.75,21.25],[98,21.5],[98.25,21.5],[98.5,21.5],[98.75,21.5],[99.25,21.5],[99.5,21.5],[99.75,21.5],[98.5,21.75],[99,21.75],[99.75,21.75],[98.5,22],[98.75,22],[99,22]] },
  { id: 'EV2003_101_22', year: 2003, region: '滇南', complex: 'C2003_038', area_km2: 608.6, months: [3], cells: [[101.75,21.5],[101.75,21.75],[102,21.75],[102.5,21.75],[102.25,22],[102.5,22],[102.75,22],[101.5,22.25],[101.75,22.25],[102,22.25],[102.25,22.25],[102.5,22.25],[102.75,22.25],[102.5,22.5],[102.75,22.5]] },
  { id: 'EV2003_128_49', year: 2003, region: '黑龙江东南', complex: 'C2003_035', area_km2: 626.0, months: [4], cells: [[128.75,48.75],[129,48.75],[129.25,48.75],[128.75,49],[129,49],[129.25,49],[129.5,49],[129,49.25],[129.25,49.25],[129.5,49.5]] },
  { id: 'EV2005_131_49', year: 2005, region: '黑龙江/内蒙东部', complex: 'C2005_052', area_km2: 641.2, months: [3], cells: [[131,48],[131.25,48],[131.5,48.25],[131.75,48.25],[132,48.25],[131.75,48.5],[132,48.5],[131.75,48.75],[132,48.75],[132.25,48.75],[132.5,48.75],[132.75,48.75],[132,49],[132.25,49]] },
  { id: 'EV2013_134_46', year: 2013, region: '黑龙江东南', complex: 'C2013_062', area_km2: 230.6, months: [4], cells: [[135,47.25],[134.75,47.5],[135,47.5],[135.5,47.5],[134.75,47.75],[135,47.75],[135.25,47.75],[135.5,47.75]] },
  { id: 'EV2014_101_22', year: 2014, region: '滇南', complex: 'C2014_016', area_km2: 285.7, months: [3], cells: [[101.75,21.5],[101.75,21.75],[102,21.75],[101.5,22],[102.25,22],[102.5,22],[102,22.25],[102.25,22.25],[102.75,22.25],[102.5,22.5]] },
  { id: 'EV2008_113_25', year: 2008, region: '湘赣', complex: 'C2008_055', area_km2: 161.0, months: [1], cells: [[113.75,24.5],[114,24.5],[114.25,24.75],[114.5,24.75]] },
  { id: 'EV2009_128_46', year: 2009, region: '黑龙江东南', complex: 'C2009_067', area_km2: 299.4, months: [4], cells: [[127.5,47],[127.75,47],[128,47],[127.5,47.25],[127.75,47.25]] },
  { id: 'EV2011_122_49', year: 2011, region: '黑龙江东南', complex: 'C2011_068', area_km2: 219.1, months: [3], cells: [[123,49],[123,49.25],[123.25,49.25],[123.5,49.25]] },
  { id: 'EV2003_134_46', year: 2003, region: '黑龙江东南', complex: 'C2003_043', area_km2: 65.0, months: [3], cells: [[135.5,47.5],[135.25,47.75],[135.5,47.75]] },
  { id: 'EV2004_128_49', year: 2004, region: '黑龙江东南', complex: 'C2004_003', area_km2: 167.5, months: [10], cells: [[128.75,48.75],[129,48.75],[129.25,48.75],[128.25,49],[128.5,49],[128.75,49],[129,49],[129,49.25]] },
  { id: 'EV2002_128_49', year: 2002, region: '黑龙江东南', complex: 'C2002_074', area_km2: 49.6, months: [10], cells: [[129.5,50.75]] },
  { id: 'EV2006_125_49', year: 2006, region: '黑龙江东南', complex: 'C2006_080', area_km2: 74.4, months: [5], cells: [[126.5,49.75],[126.75,49.75]] },
  { id: 'EV2011_134_49', year: 2011, region: '黑龙江/内蒙东部', complex: 'C2011_072', area_km2: 55.8, months: [10], cells: [[134.25,48.25]] },
  { id: 'EV2010_128_49', year: 2010, region: '黑龙江东南', complex: 'C2010_025', area_km2: 16.3, months: [10], cells: [[128.5,49]] }
];
// <<< EVENTS_END

var EVENT_INDEX = 0;          // ← 只改这个数字（0..17）

var EV = EVENTS[EVENT_INDEX];
var EVENT_NAME = EV.id;
var COMPLEX_ID = EV.complex;
var YEAR = EV.year;
var CELLS = EV.cells;
var FIRE_MONTHS = EV.months;

// -------------------------------------------------------------------------------------
// 运行模式（只改这一个布尔值）
//   false = 主数据：dNBR >= 0.30 + 开启对照环（正常建模用）
//   true  = 阈值检验：dNBR >= 0.10 的超集 + 关闭对照环
//           （0.10/0.15/0.20/0.30 四档在本地切，更严格的集合是它的子集，一次导出够用；
//             阈值放太松时候选会变成区域散斑场，此时若仍按它定义 300-1500 m 对照环，
//             环会围绕散斑而不是火场，所以必须关闭）
// -------------------------------------------------------------------------------------
var THRESHOLD_TEST_MODE = false;

// 候选定义
var DNBR_STRONG = THRESHOLD_TEST_MODE ? 0.10 : 0.30;
var ANCHOR_RADIUS_M = 500;
var MIN_OBS = 2;
var MIN_NEIGHBORS = 3;
var ERODE_M = 150;

// 窗口
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;

// 恢复轨迹：火后第 1..POST_YEARS 年
var POST_YEARS = 5;

var FOREST_LC_MAX_TYPE = 5;

// 对照环（阈值检验模式下必须关闭，理由见上）
var EXPORT_CONTROL_RING = !THRESHOLD_TEST_MODE;
var RING_INNER_M = 300;
var RING_OUTER_M = 1500;
var RING_FACTOR = 0.1;
var RANDOM_SEED = 0;

// 协变量开关
var ADD_TERRAIN = true;
var ADD_CLIMATE = true;

// 导出
var LANDSAT_SCALE_M = 30;
var MCD_GRID_SCALE_M = 500;
var EXPORT_FOLDER = THRESHOLD_TEST_MODE
  ? 'GEE_exports_P2_v9_threshold'
  : 'GEE_exports_P2_v9';
var PREFIX = 'P2_30m_' + EVENT_NAME;


// -------------------------------------------------------------------------------------
// 2. 研究区与分析投影
// -------------------------------------------------------------------------------------

// 中国境内裁切（FAO/GAUL，与 gee_p2_event_scan_v3.js 同口径）
var CHINA = ee.FeatureCollection('FAO/GAUL/2015/level0')
  .filter(ee.Filter.eq('ADM0_NAME', 'China')).geometry();

// 主火场 = 多个 0.25° 子格的并集（不是矩形），并裁到中国境内
function regionOfCells(cells) {
  var polys = [];
  for (var i = 0; i < cells.length; i++) {
    var x = cells[i][0];
    var y = cells[i][1];
    polys.push([[[x, y], [x + 0.25, y], [x + 0.25, y + 0.25],
      [x, y + 0.25], [x, y]]]);
  }
  return ee.Geometry.MultiPolygon(polys);
}
var REGION = regionOfCells(CELLS).intersection(CHINA);

// GEE 解析不了 'EPSG:6933' 字符串，必须用 WKT 构造投影对象
var EASE_GRID2_WKT =
  'PROJCS["WGS_1984_NSIDC_EASE_Grid_2.0_Global",' +
  'GEOGCS["GCS_WGS_1984",' +
  'DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
  'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],' +
  'PROJECTION["Cylindrical_Equal_Area"],' +
  'PARAMETER["False_Easting",0.0],' +
  'PARAMETER["False_Northing",0.0],' +
  'PARAMETER["Central_Meridian",0.0],' +
  'PARAMETER["Standard_Parallel_1",30.0],' +
  'UNIT["Meter",1.0],' +
  'AUTHORITY["EPSG","6933"]]';

var ANALYSIS_CRS = ee.Projection(EASE_GRID2_WKT);


// -------------------------------------------------------------------------------------
// 3. 工具
// -------------------------------------------------------------------------------------

var SR_SCALE = 0.0000275;
var SR_OFFSET = -0.2;

function makeDate(year, month, day) {
  var mm = month < 10 ? '0' + month : '' + month;
  var dd = day < 10 ? '0' + day : '' + day;
  return ee.Date(year + '-' + mm + '-' + dd);
}

function getWindows(year, month, gapDays, windowDays) {
  var fireMonthStart = makeDate(year, month, 1);
  var fireMonthEnd = fireMonthStart.advance(1, 'month');
  var postStart = fireMonthEnd.advance(gapDays, 'day');
  var postEnd = postStart.advance(windowDays, 'day');
  return {
    postStart: postStart,
    postEnd: postEnd,
    baselineStart: postStart.advance(-1, 'year'),
    baselineEnd: postEnd.advance(-1, 'year')
  };
}

function maskL57(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0))
    .and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return image.updateMask(good);
}

function maskL8(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0))
    .and(qa.bitwiseAnd(4).eq(0))
    .and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return image.updateMask(good);
}

function computeNBR_L57(image) {
  var nir = image.select('SR_B4').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir2).divide(nir.add(swir2)).rename('NBR')
    .copyProperties(image, ['system:time_start']);
}

function computeNBR_L8(image) {
  var nir = image.select('SR_B5').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir2).divide(nir.add(swir2)).rename('NBR')
    .copyProperties(image, ['system:time_start']);
}

function getNBRComposite(startDate, endDate, region) {
  var l5 = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL57).map(computeNBR_L57);
  var l7 = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL57).map(computeNBR_L57);
  var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL8).map(computeNBR_L8);
  var merged = l5.merge(l7).merge(l8);
  return {
    nbr: merged.median().rename('NBR').clip(region),
    obs: merged.count().rename('obs_count').clip(region),
    sceneSize: merged.size()
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

var forestMask = ee.Image(
  ee.ImageCollection('MODIS/061/MCD12Q1')
    .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
    .first()
).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);

function getMonthSeed(month) {
  var start = makeDate(YEAR, month, 1);
  var image = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(start, start.advance(1, 'month'))
      .first()
  );
  var qa = image.select('QA');
  var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1))
    .and(image.select('BurnDate').gt(0));
  return valid.rename('mcd_seed').toByte()
    .and(forestMask).rename('mcd_seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });
}

var annualSeed = ee.ImageCollection('MODIS/061/MCD64A1')
  .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
  .map(function (img) {
    var qa = img.select('QA');
    return img.select('BurnDate').gt(0)
      .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
      .rename('mcd_seed').toByte();
  })
  .max()
  .and(forestMask).rename('mcd_seed').unmask(0).toByte()
  .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });

function countCells(img, bandName, region) {
  return countAt(img, bandName, MCD_GRID_SCALE_M, region);
}

function countAt(img, bandName, scaleM, region) {
  return ee.Number(
    img.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: region,
      scale: scaleM,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get(bandName, 0)
  );
}

function blockIdOf(x, y) {
  return ee.String('B')
    .cat(ee.Number(x).divide(50000).floor().format('%.0f'))
    .cat('_')
    .cat(ee.Number(y).divide(50000).floor().format('%.0f'))
}

// 地形（SRTM 30 m）：高程 / 坡度 / 坡向
var srtm = ee.Image('USGS/SRTMGL1_003');
var terrainStack = ee.Image.cat([
  srtm.rename('elev_m'),
  ee.Terrain.slope(srtm).rename('slope_deg'),
  ee.Terrain.aspect(srtm).rename('aspect_deg')
]);


// -------------------------------------------------------------------------------------
// 4. 任务 T1：逐月森林 MCD 火像元数（12 行）
// -------------------------------------------------------------------------------------

var countRows = [];
for (var mAll = 1; mAll <= 12; mAll++) {
  countRows.push(ee.Feature(null, {
    year: YEAR, fire_month: mAll,
    mcd_forest_cells: countCells(getMonthSeed(mAll), 'mcd_seed', REGION)
  }));
}

Export.table.toDrive({
  collection: ee.FeatureCollection(countRows),
  description: PREFIX + '_mcd_counts_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_mcd_counts_' + YEAR,
  fileFormat: 'CSV',
  selectors: ['year', 'fire_month', 'mcd_forest_cells']
});


// -------------------------------------------------------------------------------------
// 5. 任务 T2/T3：候选像元（含 NBR 轨迹与地形）
// -------------------------------------------------------------------------------------

var fireFC = ee.FeatureCollection([]);
var auditRows = [];

for (var fi = 0; fi < FIRE_MONTHS.length; fi++) {
  var month = FIRE_MONTHS[fi];
  var mcdSeed = getMonthSeed(month);
  var anchorZone = mcdSeed.unmask(0)
    .focalMax(ANCHOR_RADIUS_M, 'circle', 'meters', 1).gt(0);

  var w = getWindows(YEAR, month, GAP_DAYS, WINDOW_DAYS);

  // 火前基准年（-1）与火后当年（p0）
  var baseline = getNBRComposite(w.baselineStart, w.baselineEnd, REGION);
  var post0 = getNBRComposite(w.postStart, w.postEnd, REGION);

  // 火后第 1..POST_YEARS 年（同一日历窗口逐年平移）
  var yearComps = [];
  for (var k = 1; k <= POST_YEARS; k++) {
    yearComps.push(getNBRComposite(
      w.postStart.advance(k, 'year'),
      w.postEnd.advance(k, 'year'),
      REGION
    ));
  }

  var dnbr = baseline.nbr.subtract(post0.nbr).rename('dnbr');
  var enoughObs = baseline.obs.gte(MIN_OBS).and(post0.obs.gte(MIN_OBS));

  var candidateMask = dnbr.gte(DNBR_STRONG)
    .and(enoughObs).and(anchorZone).and(forestMask).unmask(0);

  var neighborCount = candidateMask
    .focalMean(1, 'square', 'pixels', 1).multiply(9);
  var candidateClean = candidateMask
    .and(neighborCount.gte(MIN_NEIGHBORS)).rename('candidate_clean');

  var core150 = candidateClean.unmask(0)
    .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
    .focalMin(ERODE_M, 'circle', 'meters', 1).eq(1);

  var mk = month < 10 ? '0' + month : '' + month;

  // 统一的像元属性栈（fire 与 control 共用，保证列一致）
  function buildStack(mask) {
    var bands = [
      dnbr.updateMask(mask).rename('dnbr'),
      baseline.nbr.updateMask(mask).rename('nbr_m1'),
      post0.nbr.updateMask(mask).rename('nbr_p0'),
      baseline.obs.updateMask(mask).rename('baseline_obs'),
      post0.obs.updateMask(mask).rename('post_obs'),
      core150.unmask(0).updateMask(mask).rename('in_core150')
    ];
    for (var kk = 0; kk < POST_YEARS; kk++) {
      bands.push(yearComps[kk].nbr.updateMask(mask)
        .rename('nbr_p' + (kk + 1)));
    }
    if (ADD_TERRAIN) {
      bands.push(terrainStack.updateMask(mask));
    }
    bands.push(ee.Image.pixelCoordinates(ANALYSIS_CRS)
      .rename(['x_m', 'y_m']).updateMask(mask));
    return ee.Image.cat(bands);
  }

  function toRows(fc, cls, keyPrefix) {
    return fc.map(function (f) {
      var c = f.geometry().coordinates();
      var lon = ee.Number(c.get(0));
      var lat = ee.Number(c.get(1));
      var o = {
        pixel_key: ee.String(keyPrefix).cat('' + YEAR).cat('_M').cat(mk).cat('_')
          .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
          .cat(lat.multiply(1e6).round().format('%.0f')),
        lon: lon, lat: lat,
        x_m: ee.Number(f.get('x_m')), y_m: ee.Number(f.get('y_m')),
        block_id: blockIdOf(f.get('x_m'), f.get('y_m')),
        fire_year: YEAR, fire_month: month, pixel_class: cls
      };
      return f.set(o).setGeometry(null);
    });
  }

  // fire
  var fireTable = toRows(buildStack(candidateClean).sample({
    region: REGION, scale: LANDSAT_SCALE_M, projection: ANALYSIS_CRS,
    geometries: true, dropNulls: true, tileScale: 4
  }), 'fire', 'P');
  fireFC = fireFC.merge(fireTable);

  // control ring
  if (EXPORT_CONTROL_RING) {
    var nearOuter = candidateClean.unmask(0)
      .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
      .focalMax(RING_OUTER_M, 'circle', 'meters', 1).eq(1);
    var nearInner = candidateClean.unmask(0)
      .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
      .focalMax(RING_INNER_M, 'circle', 'meters', 1).eq(1);

    var ringMask = nearOuter.and(nearInner.not())
      .and(candidateMask.not()).and(candidateClean.not())
      .and(annualSeed.eq(0)).and(forestMask)
      .and(dnbr.lt(DNBR_STRONG));

    var ringTable = toRows(buildStack(ringMask).sample({
      region: REGION, scale: LANDSAT_SCALE_M, projection: ANALYSIS_CRS,
      factor: RING_FACTOR, seed: RANDOM_SEED,
      geometries: true, dropNulls: true, tileScale: 4
    }), 'control', 'C');
    fireFC = fireFC.merge(ringTable);
  }

  // 审计
  var candPixels = countAt(candidateMask, 'dnbr', LANDSAT_SCALE_M, REGION);
  var cleanPixels = countAt(candidateClean, 'candidate_clean', LANDSAT_SCALE_M, REGION);
  var mcdCells = countCells(mcdSeed, 'mcd_seed', REGION);
  var mcdKm2 = mcdCells.multiply(0.25);
  var candKm2 = candPixels.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(1e6);

  // MCD 覆盖率（查漏判，指标 A）：与 gee_p2_threshold_metrics_v2.js 同口径，
  //   分子/分母都在 30 m 上计数（mcdSeed 已重投影到 500 m，这里再按 30 m 统计）
  var mcdPix30 = countAt(mcdSeed, 'mcd_seed', LANDSAT_SCALE_M, REGION);
  var candInMcd = countAt(candidateMask.and(mcdSeed.eq(1)).rename('dnbr'), 'dnbr', LANDSAT_SCALE_M, REGION);
  var coverageA = ee.Number(ee.Algorithms.If(mcdPix30.gt(0), candInMcd.divide(mcdPix30), 0));

  auditRows.push(ee.Feature(null, {
    year: YEAR, fire_month: month,
    mcd_forest_cells: mcdCells, mcd_km2: mcdKm2,
    candidate_pixels: candPixels, candidate_km2: candKm2,
    area_ratio: candKm2.divide(mcdKm2.max(0.0001)),
    n_mcd_forest_pixels_30m: mcdPix30,
    n_cand_inside_mcd_30m: candInMcd,
    coverage_A: coverageA,
    despeckled_pixels: cleanPixels,
    baseline_scenes: baseline.sceneSize, post_scenes: post0.sceneSize,
    post_year_scenes_p1: yearComps[0].sceneSize,
    post_year_scenes_p5: yearComps[POST_YEARS - 1].sceneSize,
    baseline_start: w.baselineStart.format('YYYY-MM-dd'),
    post_start: w.postStart.format('YYYY-MM-dd')
  }));
}

// 像元表列（含 7 个 NBR 点与地形）
var pixelSelectors = ['pixel_key', 'lon', 'lat', 'x_m', 'y_m', 'block_id',
  'fire_year', 'fire_month', 'pixel_class',
  'dnbr', 'nbr_m1', 'nbr_p0', 'nbr_p1', 'nbr_p2', 'nbr_p3', 'nbr_p4', 'nbr_p5',
  'baseline_obs', 'post_obs', 'in_core150'];
if (ADD_TERRAIN) {
  pixelSelectors = pixelSelectors.concat(['elev_m', 'slope_deg', 'aspect_deg']);
}

Export.table.toDrive({
  collection: ee.FeatureCollection(auditRows),
  description: PREFIX + '_audit_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_audit_' + YEAR,
  fileFormat: 'CSV',
  selectors: ['year', 'fire_month', 'mcd_forest_cells', 'mcd_km2',
    'candidate_pixels', 'candidate_km2', 'area_ratio',
    'n_mcd_forest_pixels_30m', 'n_cand_inside_mcd_30m', 'coverage_A',
    'despeckled_pixels', 'baseline_scenes', 'post_scenes',
    'post_year_scenes_p1', 'post_year_scenes_p5',
    'baseline_start', 'post_start']
});

Export.table.toDrive({
  collection: fireFC,
  description: PREFIX + '_pixels_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_pixels_' + YEAR,
  fileFormat: 'CSV',
  selectors: pixelSelectors
});


// -------------------------------------------------------------------------------------
// 6. 任务 T4：MCD 过火像元表
// -------------------------------------------------------------------------------------

var burnDoy = ee.ImageCollection('MODIS/061/MCD64A1')
  .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
  .map(function (img) {
    var qa = img.select('QA');
    var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1))
      .and(img.select('BurnDate').gt(0));
    return img.select('BurnDate').updateMask(valid).rename('burn_doy').toInt16();
  })
  .max()
  .updateMask(annualSeed)
  .rename('burn_doy');

var mcdTable = ee.Image.cat([annualSeed.rename('mcd_seed'), burnDoy])
  .updateMask(annualSeed).sample({
    region: REGION, scale: MCD_GRID_SCALE_M,
    geometries: true, dropNulls: true, tileScale: 4
  }).map(function (f) {
    var c = f.geometry().coordinates();
    var lon = ee.Number(c.get(0));
    var lat = ee.Number(c.get(1));
    var doy = ee.Number(f.get('burn_doy'));
    var d = ee.Date.fromYMD(YEAR, 1, 1).advance(doy.subtract(1), 'day');
    return f.set({
      pixel_key: ee.String('M').cat('' + YEAR).cat('_')
        .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
        .cat(lat.multiply(1e6).round().format('%.0f')),
      lon: lon, lat: lat, burn_year: YEAR,
      burn_month: d.get('month'),
      burn_date: d.format('YYYY-MM-dd'),
      burn_doy: doy
    }).setGeometry(null);
  });

Export.table.toDrive({
  collection: mcdTable,
  description: PREFIX + '_mcd_pixels_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_mcd_pixels_' + YEAR,
  fileFormat: 'CSV',
  selectors: ['pixel_key', 'lon', 'lat', 'burn_year', 'burn_month', 'burn_date', 'burn_doy']
});


// -------------------------------------------------------------------------------------
// 7. 任务 T5：气候表（事件 × 年份，ERA5-Land Monthly，11 km）
//    学姐口径：气候变量按事件/斑块及年份匹配，不做逐像元栅格
// -------------------------------------------------------------------------------------

if (ADD_CLIMATE) {
  var era5 = ee.ImageCollection('ECMWF/ERA5_LAND/MONTHLY_AGGR');
  var climRows = [];

  // 从火前一年到火后第 POST_YEARS 年
  for (var dk = -1; dk <= POST_YEARS; dk++) {
    var y = YEAR + dk;
    if (y < 1950 || y > 2024) continue;
    var col = era5.filterDate(ee.Date.fromYMD(y, 1, 1), ee.Date.fromYMD(y + 1, 1, 1));

    // 气温：12 个月的均值 = 年均温（K -> ℃）；降水：12 个月求**和** = 年总降水（m -> mm）
    // 注意不能对 total_precipitation_sum 取 mean，那是月均而不是年总量。
    var tImg = col.select(['temperature_2m']).mean();
    var pImg = col.select(['total_precipitation_sum']).sum();

    var dT = ee.Dictionary(tImg.reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: REGION,
      scale: 11132,
      maxPixels: 1e9,
      tileScale: 4
    }));
    var dP = ee.Dictionary(pImg.reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: REGION,
      scale: 11132,
      maxPixels: 1e9,
      tileScale: 4
    }));

    climRows.push(ee.Feature(null, {
      event_year: YEAR,
      year: y,
      year_offset: dk,
      temp_c: ee.Number(dT.get('temperature_2m', 0)).subtract(273.15),
      precip_m: ee.Number(dP.get('total_precipitation_sum', 0)),
      precip_mm: ee.Number(dP.get('total_precipitation_sum', 0)).multiply(1000),
      months_count: col.size()
    }));
  }

  Export.table.toDrive({
    collection: ee.FeatureCollection(climRows),
    description: PREFIX + '_climate_' + YEAR,
    folder: EXPORT_FOLDER,
    fileNamePrefix: PREFIX + '_climate_' + YEAR,
    fileFormat: 'CSV',
    selectors: ['event_year', 'year', 'year_offset', 'temp_c', 'precip_m', 'precip_mm', 'months_count']
  });
}


// -------------------------------------------------------------------------------------
// 8. Console 只输出静态文字（零 getInfo，不会再出现网络错误）
// -------------------------------------------------------------------------------------

print('============================================================');
print('P2 v9 全部任务已提交（去右上 Tasks 标签页逐个 RUN）');
print('============================================================');
print('T1  ' + PREFIX + '_mcd_counts_' + YEAR + '   12 行逐月森林 MCD 火像元数');
print('T2  ' + PREFIX + '_audit_' + YEAR + '        每月提取质量');
print('T3  ' + PREFIX + '_pixels_' + YEAR + '       像元表（含 NBR 轨迹 + 地形）');
print('T4  ' + PREFIX + '_mcd_pixels_' + YEAR + '   500 m MCD 过火像元');
if (ADD_CLIMATE) {
  print('T5  ' + PREFIX + '_climate_' + YEAR + '     气候表（事件 × 年份，ERA5-Land）');
}
print('------------------------------------------------------------');
print('事件 ' + EVENT_NAME + '（主火场 ' + COMPLEX_ID + '），年份 ' + YEAR +
  '，主火场 ' + CELLS.length + ' 个子格，火月 ' + FIRE_MONTHS.join(','));
print('候选：dNBR>=' + DNBR_STRONG + ' ∧ obs>=' + MIN_OBS +
  ' ∧ 同月MCD支撑<=' + ANCHOR_RADIUS_M + 'm ∧ 森林(IGBP 1-' + FOREST_LC_MAX_TYPE + ')');
print('NBR 轨迹：nbr_m1（火前）→ nbr_p0（火后当年）→ nbr_p1..p' + POST_YEARS);
print('地形：elev_m / slope_deg / aspect_deg（SRTM 30 m）');
print('------------------------------------------------------------');
print('响应变量用法：RRI_k = (nbr_pk - nbr_p0) / (nbr_m1 - nbr_p0)，再对 k 拟合斜率');
print('观测单位：像元 × 火后年份（长表）；像元嵌套在 patch_id / event_id 内');

Map.centerObject(REGION, 10);
Map.addLayer(REGION, { color: 'ffffff' }, '研究块', false);
Map.addLayer(ee.Image().byte().paint(ee.FeatureCollection([ee.Feature(CHINA)]), 1, 2),
  { palette: ['ff0000'] }, '中国边界', true);
Map.addLayer(annualSeed.selfMask().clip(REGION), { palette: ['0000ff'] },
  'MCD 年度森林过火 (500m)', true);
Map.addLayer(forestMask.updateMask(forestMask).clip(REGION), { palette: ['00ff00'] },
  '森林掩膜 (IGBP 1-5)', false);


// -------------------------------------------------------------------------------------
// 9. 数据契约
// -------------------------------------------------------------------------------------
//
// 像元表 <PREFIX>_pixels_<YEAR>.csv（每行 = 一个 30 m 像元）
//   pixel_key                    硬主键 P<year>_M<mm>_<lon*1e6>_<lat*1e6>
//   pixel_class                  fire / control
//   lon, lat                     像元中心（EPSG:4326）
//   x_m, y_m                     等积投影米制坐标；**算距离只能用这对**
//   block_id                     50 km 米制网格（空间阻断 CV 必须用）
//   dnbr                         火烧严重度（火前 NBR - 火后当年 NBR）
//   nbr_m1, nbr_p0..nbr_p5       火前基准 + 火后当年 + 火后 1..5 年 NBR（同一日历窗口）
//   baseline_obs, post_obs       两个窗口的有效观测数
//   in_core150                   GEE 形态学内缩标记（本地会用精确距离复算）
//   elev_m, slope_deg, aspect_deg  SRTM 30 m
//
// 气候表 <PREFIX>_climate_<YEAR>.csv（每行 = 一个年份）
//   temp_c（摄氏度）、precip_mm（毫米）、year_offset（-1 = 火前一年）
//
// 本地要做的（GEE 不做）
//   1) 8 邻域 BFS 聚 patch_id；>=1 ha 进注册表
//   2) 精确 dist_to_edge（场内正、场外负）；已经有 p2_local_build.py
//   3) 长表化：像元 × (p0..p5) → 每行带 year_offset 与 nbr
//   4) RRI 与恢复斜率（按学姐口径从轨迹估，不用单年 NDVI）
//   5) 斑块/事件级汇总（patch_id, event_id 两级）
//
// 已知局限（论文直接用）
//   * dNBR>=0.15 是区域散斑场（面积 5.8 倍于 MCD 过火），故用 0.30 + MCD 事件锚
//   * 单年基线的年际气候偏移可达 0.07，与每格火烧信号同阶
//   * 火烧迹地边缘主导（57% 像元是边界），故用连续距离梯度而非核心/边缘二分组
//   * 边缘梯度已通过四项稳健性检验（90/150 m 粗格、单斑块内、按斑块 bootstrap），
//     粗格化后斜率反而增强 -> 不是混合像元伪影
