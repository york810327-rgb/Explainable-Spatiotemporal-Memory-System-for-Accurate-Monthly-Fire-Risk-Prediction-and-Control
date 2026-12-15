// =====================================================================================
// P2 / 轨一 —— 诊断 v3：dNBR 随"距 MCD 火烧格子距离"的剖面（+ 地图目视核对）
// gee_p2_diag_distance_profile.js
// =====================================================================================
// 【要回答的问题】
//   前两轮已确认：
//     * 在 500 m 尺度上，MCD 判定过火的森林与未过火森林，dNBR 分布几乎没有差别
//       （2003 fire 0.097 / control 0.082；2008 fire -0.069 / control -0.064）；
//     * 但 2003 年同一块里确实有 24.6 km² 的 dNBR>=0.15 候选，且 39/88 个 MCD 格在
//       250 m 内能命中 —— 说明信号存在，只是"不在格子上"。
//   假设：MCD 的火烧位置与 Landsat 的变化斑块存在系统性空间偏移，而我的 control 组
//        （>1 km）把这段偏移带吞掉了，于是两组看起来一样。
//
// 【检验】按距 MCD 火烧格子的距离分成 6 个环带，分别统计 dNBR 分布：
//     0-500 m / 500-1000 / 1000-2000 / 2000-3000 / 3000-5000 / 5000-10000
//   * 若 dNBR 在 1-3 km 处出现明显峰值 -> 证实"偏移"，偏移量可直接读出来，
//     解决办法是把 MCD 当作粗定位（大容差），或用 Landsat 斑块自身定中心；
//   * 若各环带几乎一致 -> 区域内确实没有与 MCD 事件对应的 Landsat 信号，
//     则放弃"dNBR 定边界"，改为 MCD 定事件 + Landsat 仅做形态细化。
//
// 【同时修】上一版的 countOn 取错了波段名（背景掩膜波段是 LC_Type1），
//   这里统一 .rename('seed') 后再计数。
//
// 【另加地图核对】把 2003 的 MCD 火烧格子与 dNBR>=0.15 候选同时上图，
//   肉眼就能看出是"错位"还是"没有"。
// =====================================================================================


var BLOCK = [130.5, 47.5];
var BLOCK_HALF_DEG = 0.35;

var CASES = [
  { year: 2008, month: 3 },
  { year: 2003, month: 3 }
];

var GAP_DAYS = 30;
var WINDOW_DAYS = 120;
var DNBR_THRESHOLD = 0.15;

// 距离环带（米）：[内, 外]
var RINGS = [
  [0, 500],
  [500, 1000],
  [1000, 2000],
  [2000, 3000],
  [3000, 5000],
  [5000, 10000]
];

var FOREST_LC_MAX_TYPE = 5;
var CELL_SCALE_M = 500;

var EXPORT_FOLDER = 'GEE_exports_P2_v6';
var EXPORT_NAME = 'P2_diag_profile';


// -------------------------------------------------------------------------------------
// 投影与工具
// -------------------------------------------------------------------------------------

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

var REGION = ee.Geometry.Rectangle([
  BLOCK[0] - BLOCK_HALF_DEG, BLOCK[1] - BLOCK_HALF_DEG,
  BLOCK[0] + BLOCK_HALF_DEG, BLOCK[1] + BLOCK_HALF_DEG
]);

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
    sceneSize: merged.size()
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

function forestMaskOf(year) {
  return ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);
}

// 年度森林过火像元（用来把"其它月份/其它火"的痕迹从环带里排除）
function annualSeedOf(year) {
  return ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
        .rename('seed').toByte();
    })
    .max()
    .and(forestMaskOf(year)).rename('seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: CELL_SCALE_M });
}

function monthSeedOf(year, month) {
  var start = makeDate(year, month, 1);
  var image = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(start, start.advance(1, 'month'))
      .first()
  );
  var qa = image.select('QA');
  var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1))
    .and(image.select('BurnDate').gt(0));
  return valid.rename('seed').toByte()
    .and(forestMaskOf(year)).rename('seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: CELL_SCALE_M });
}

function statsOn(stack, mask) {
  return ee.Dictionary(stack.updateMask(mask).reduceRegion({
    reducer: ee.Reducer.mean().combine({
      reducer2: ee.Reducer.percentile([10, 50, 90]),
      sharedInputs: true
    }),
    geometry: REGION,
    scale: CELL_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }));
}

// 计数：先把掩膜统一 rename 成 'seed'，避免取错波段名（上一版就是这么报出 0 的）
function countOn(mask) {
  return ee.Number(
    mask.rename('seed').selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: REGION,
      scale: CELL_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('seed', 0)
  );
}


// -------------------------------------------------------------------------------------
// 逐案例：距离剖面
// -------------------------------------------------------------------------------------

var rows = [];

for (var ci = 0; ci < CASES.length; ci++) {
  var year = CASES[ci].year;
  var month = CASES[ci].month;

  var seed = monthSeedOf(year, month);
  var annual = annualSeedOf(year);
  var forest = forestMaskOf(year);

  var w = getWindows(year, month, GAP_DAYS, WINDOW_DAYS);
  var baseline = getNBRComposite(w.baselineStart, w.baselineEnd, REGION);
  var post = getNBRComposite(w.postStart, w.postEnd, REGION);
  var dnbr = baseline.nbr.subtract(post.nbr).rename('dnbr');

  var stack = ee.Image.cat([
    dnbr.rename('d_dnbr'),
    baseline.nbr.rename('d_nbr_base'),
    post.nbr.rename('d_nbr_post')
  ]);

  // 环带掩膜：森林 ∧ 该年未被 MCD 判过火（排除其它火的痕迹）
  var notAnnual = annual.not();
  var base = forest.and(notAnnual);

  for (var ri = 0; ri < RINGS.length; ri++) {
    var d0 = RINGS[ri][0];
    var d1 = RINGS[ri][1];

    var outer = seed.unmask(0).focalMax(d1, 'circle', 'meters', 1).gt(0);
    var inner = (d0 === 0)
      ? seed.unmask(0).gt(0)
      : seed.unmask(0).focalMax(d0, 'circle', 'meters', 1).gt(0);

    var ringMask = base.and(outer).and(inner.not())
      .reproject({ crs: ANALYSIS_CRS, scale: CELL_SCALE_M });

    var st = statsOn(stack, ringMask);
    rows.push(ee.Feature(null, {
      year: year,
      fire_month: month,
      ring_inner_m: d0,
      ring_outer_m: d1,
      n_cells: countOn(ringMask),
      dnbr_mean: ee.Number(st.get('d_dnbr_mean', 0)),
      dnbr_p10: ee.Number(st.get('d_dnbr_p10', 0)),
      dnbr_p50: ee.Number(st.get('d_dnbr_p50', 0)),
      dnbr_p90: ee.Number(st.get('d_dnbr_p90', 0)),
      nbr_base_p50: ee.Number(st.get('d_nbr_base_p50', 0)),
      nbr_post_p50: ee.Number(st.get('d_nbr_post_p50', 0))
    }));
  }
}

var profile = ee.FeatureCollection(rows);
print('=== 距离剖面已构建：' + rows.length + ' 行（2 年 x 6 个环带），走导出任务 ===');

Export.table.toDrive({
  collection: profile,
  description: EXPORT_NAME,
  folder: EXPORT_FOLDER,
  fileNamePrefix: EXPORT_NAME,
  fileFormat: 'CSV',
  selectors: ['year', 'fire_month', 'ring_inner_m', 'ring_outer_m', 'n_cells',
    'dnbr_mean', 'dnbr_p10', 'dnbr_p50', 'dnbr_p90', 'nbr_base_p50', 'nbr_post_p50']
});

print('已建立导出任务：' + EXPORT_NAME);


// -------------------------------------------------------------------------------------
// 地图目视核对：MCD 火烧格子 vs Landsat 候选斑块（2003 年，也就是"有信号"的那年）
// -------------------------------------------------------------------------------------

var mapYear = 2003;
var mapMonth = 3;
var mapSeed = monthSeedOf(mapYear, mapMonth);
var mapW = getWindows(mapYear, mapMonth, GAP_DAYS, WINDOW_DAYS);
var mapBase = getNBRComposite(mapW.baselineStart, mapW.baselineEnd, REGION);
var mapPost = getNBRComposite(mapW.postStart, mapW.postEnd, REGION);
var mapDnbr = mapBase.nbr.subtract(mapPost.nbr).rename('dnbr');
var mapCand = mapDnbr.gte(DNBR_THRESHOLD)
  .and(forestMaskOf(mapYear)).unmask(0);

Map.centerObject(REGION, 10);
Map.addLayer(REGION, { color: 'ffffff' }, '测试块', false);
Map.addLayer(mapSeed.selfMask().clip(REGION), { palette: ['0000ff'] },
  mapYear + '-0' + mapMonth + ' MCD 火烧格子（蓝）', true);
Map.addLayer(mapCand.selfMask().clip(REGION), { palette: ['ff0000'] },
  'dNBR>=' + DNBR_THRESHOLD + ' 候选（红）', true);

print('地图上：蓝色 = MCD 判定过火，红色 = Landsat dNBR 候选。');
print('若两者整体错位（红块贴着蓝块的边缘/外侧）-> 系统性空间偏移，读 CSV 的峰值环带即偏移量。');
print('若红块完全在别处、蓝块周围干干净净 -> 该 MCD 事件在 Landsat 上没有对应痕迹。');


// -------------------------------------------------------------------------------------
// 判读
// -------------------------------------------------------------------------------------
//
// 看 CSV 里 dnbr_p50 随 ring_outer_m 的变化：
//   峰值落在 1000-3000 m 且明显高于 0-500 m  -> 证实偏移，且偏移量就在峰值环带；
//        此时应把"同月 MCD 支撑半径"从 250 m 放大到 2-3 km，或者
//        改用"Landsat 斑块自身质心"定位，MCD 只用于给事件时间。
//   各环带单调下降、无峰值            -> 没有偏移，信号就在格子上，问题是强度太弱（已证）；
//   各环带都平坦                      -> 区域内无对应信号，放弃 dNBR 定边界。
