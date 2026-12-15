// =====================================================================================
// P2 / 轨一 —— 诊断：MCD 判定为火烧的格子上，Landsat dNBR 到底是多少
// gee_p2_diag_dnbr_at_mcd.js
// =====================================================================================
// 【为什么要这个】
//   同一块(130.5, 47.5)、同一个 3 月，两年结果自相矛盾：
//     2003：森林火像元 88，30/120 候选 27,323（候选/MCD 面积 = 1.1），hit 39，omission 0.557
//     2008：森林火像元 316，30/120 候选   857（候选/MCD 面积 = 0.01），hit  0，omission 1.000
//   火多 3.6 倍、候选却小 32 倍且一个都没命中 —— 三者不可能同时成立。
//   候选是"围绕 MCD 燃料找 dNBR"，所以最直接的检验是：
//     **在 MCD 判定为火烧的格子上，dNBR 的分布是多少？**
//   若 p50(dNBR) ≈ 0.05（低于阈值 0.15）= Landsat 真的看不到变化
//       -> 要么 MCD 那批格子是误判/错日期，要么是低强度地表火；
//   若 p50(dNBR) ≈ 0.5 却没有命中 = 我的 hit 口径或几何又坏了。
//
// 【同时验伪 MCD 自身】
//   把 Uncertainty 与 QA bit2（shortened mapping period，观测期缩短）也取出来：
//   若这批格子的 shortened = 1 比例很高，说明 2008 年的 BurnDate 是补全出来的，不可信。
//
// 【输出】一个 2 行的表（2008-03 与 2003-03 对照），每行给出：
//   n_cells           该月森林火像元数
//   dnbr_p10/p50/p90  在这些格子上的 dNBR 分布（500 m 格内 30 m 像元均值后再取分位）
//   nbr_base_p50      基线 NBR 中位数
//   nbr_post_p50      火后 NBR 中位数
//   uncert_mean / shortened_frac   MCD 不确定性均值 / 观测期缩短比例
// =====================================================================================


var BLOCK = [130.5, 47.5];
var BLOCK_HALF_DEG = 0.35;

// 对照的两个案例：同块同月、不同年
var CASES = [
  { year: 2008, month: 3 },
  { year: 2003, month: 3 }
];

// 固定用 30/120 这一档（争议就在这一档上）
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;

var FOREST_LC_MAX_TYPE = 5;
var MCD_GRID_SCALE_M = 500;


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
    obs: merged.count().rename('obs_count').clip(region),
    sceneSize: merged.size()
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

// 该月 MCD：森林限定，并额外带出 uncertainty / shortened 供验伪
function getMonthLayers(year, month) {
  var start = makeDate(year, month, 1);
  var image = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(start, start.advance(1, 'month'))
      .first()
  );
  var burnDate = image.select('BurnDate');
  var qa = image.select('QA');
  var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1)).and(burnDate.gt(0));

  var forest = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);

  var seed = valid.rename('seed').toByte()
    .and(forest).rename('seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });

  return {
    seed: seed,
    uncertainty: image.select('Uncertainty').rename('uncertainty')
      .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M }),
    shortened: bitIsOne(qa, 2).rename('shortened').toByte()
      .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M })
  };
}


// -------------------------------------------------------------------------------------
// 逐案例计算
// -------------------------------------------------------------------------------------

var rows = [];

for (var ci = 0; ci < CASES.length; ci++) {
  var year = CASES[ci].year;
  var month = CASES[ci].month;

  var L = getMonthLayers(year, month);
  var w = getWindows(year, month, GAP_DAYS, WINDOW_DAYS);
  var baseline = getNBRComposite(w.baselineStart, w.baselineEnd, REGION);
  var post = getNBRComposite(w.postStart, w.postEnd, REGION);

  var dnbr = baseline.nbr.subtract(post.nbr).rename('dnbr');

  // 只在 MCD 火烧格子上统计：把 30 m 的 dNBR / NBR 用 500 m 的 seed 掩膜，
  // 再按 500 m 格聚合（格内 30 m 均值），分位数因此描述的是"每个 MCD 火烧格"的分布。
  var stack = ee.Image.cat([
    dnbr.updateMask(L.seed).rename('d_dnbr'),
    baseline.nbr.updateMask(L.seed).rename('d_nbr_base'),
    post.nbr.updateMask(L.seed).rename('d_nbr_post'),
    L.uncertainty.updateMask(L.seed).rename('d_uncert'),
    L.shortened.updateMask(L.seed).rename('d_shortened')
  ]);

  var stats = ee.Dictionary(stack.reduceRegion({
    reducer: ee.Reducer.mean().combine({
      reducer2: ee.Reducer.percentile([10, 50, 90]),
      sharedInputs: true
    }),
    geometry: REGION,
    scale: MCD_GRID_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }));

  var nCells = ee.Number(
    L.seed.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: REGION,
      scale: MCD_GRID_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('seed', 0)
  );

  rows.push(ee.Feature(null, {
    year: year,
    fire_month: month,
    n_cells: nCells,
    dnbr_mean: ee.Number(stats.get('d_dnbr_mean', 0)),
    dnbr_p10: ee.Number(stats.get('d_dnbr_p10', 0)),
    dnbr_p50: ee.Number(stats.get('d_dnbr_p50', 0)),
    dnbr_p90: ee.Number(stats.get('d_dnbr_p90', 0)),
    nbr_base_p50: ee.Number(stats.get('d_nbr_base_p50', 0)),
    nbr_post_p50: ee.Number(stats.get('d_nbr_post_p50', 0)),
    uncert_mean: ee.Number(stats.get('d_uncert_mean', 0)),
    shortened_frac: ee.Number(stats.get('d_shortened_mean', 0)),
    post_scenes: post.sceneSize,
    baseline_scenes: baseline.sceneSize,
    post_start: w.postStart.format('YYYY-MM-dd'),
    baseline_start: w.baselineStart.format('YYYY-MM-dd')
  }));
}

var table = ee.FeatureCollection(rows);
print('=== MCD 火烧格子上的 dNBR 分布（30/120 窗口）===');
print(table);

print('---------------------------------------------');
print('判读规则：');
print('- 若 2008 的 dnbr_p50 也接近 0（<0.15），而 2003 的明显更高 -> Landsat 确实看不到 2008 的变化，');
print('  问题在 MCD 判定的那批格子（可能是低强度地表火或 BurnDate 错位）；');
print('- 若 2008 dnbr_p50 也高（>0.3）但 hit=0 -> 是我的命中口径/几何又坏了，回来改代码；');
print('- 若 2008 的 shortened_frac 明显 > 0 -> MCD 当年观测期缩短，BurnDate 由补全产生，这批格不可信。');

Map.centerObject(REGION, 9);
Map.addLayer(REGION, {}, '测试块', false);
