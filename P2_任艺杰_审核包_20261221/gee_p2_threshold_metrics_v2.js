// =====================================================================================
// P2 / 轨一 —— 阈值判定的两个客观指标 v2（修正版）
// gee_p2_threshold_metrics_v2.js
// =====================================================================================
// 【v1 的三个问题与修正】
//   1) 指标 B 恒为 0：v1 问"候选像元里有多少属于农田"，但候选已用 forest 掩膜，
//      而 MCD12Q1 里森林与农田互斥 -> 构造上必然是 0。
//      修正：改用**邻域农田占比**（500 m 圆形窗内农田像元的比例），
//            取候选像元上的**均值**作为 B —— 连续量，不受类别互斥影响。
//            识别的是"这块火烧像元处在农业景观里"（对应影像上看到的农田防护林/农事用火）。
//   2) 候选缺少 MCD 事件锚定：v1 在全块范围内圈像元，0.10 阈值圈出 330 km²（块的 7.7%），
//      与 v9 正式导出（有锚定，17.7 km²）差 18.6 倍。
//      修正：加回 anchorZone（距 MCD 森林过火像元 <= 500 m），使指标对应真实导出的人群。
//   3) 只有一处：v2 同时算 2003 与 2008 两个块（2008 的森林过火像元最多、迹地更连续）。
//
// 【两个指标】
//   指标 A（覆盖率 / 查漏判）= 候选像元落在 MCD 森林过火格内的比例
//         A(t) = |dNBR>=t ∧ anchor ∧ MCD森林过火| / |MCD森林过火|
//   指标 B（农业景观占比 / 查误判）= 候选像元 500 m 邻域内农田比例的均值
//         B(t) = mean over candidates of croplandFrac500
//
//   判读：A 要高（不漏），B 要低（不把农业燃烧当森林火）。二者随阈值此消彼长，
//         选"哪一档 A 已够高而 B 还没明显变差"的那一档 —— 提取质量判据，与效应量无关。
//
// 【输出】一个 CSV，每个块 4 行（共 8 行）
// 【成本】约 1–2 分钟；若报 "Too many concurrent aggregations"，把 BLOCKS 只留一条重跑
// =====================================================================================

var BLOCKS = [
  { name: 'BLK_2003', year: 2003, lon: 130.5, lat: 47.5, month: 3 },
  { name: 'BLK_2008', year: 2008, lon: 130.5, lat: 47.5, month: 3 }
];

var BLOCK_HALF_DEG = 0.35;
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;
var ANCHOR_RADIUS_M = 500;
var CROP_NEIGHBORHOOD_M = 500;
var THRESHOLDS = [0.10, 0.15, 0.20, 0.30];
var LANDSAT_SCALE_M = 30;
var MCD_GRID_SCALE_M = 500;

var EXPORT_FOLDER = 'GEE_exports_P2_threshold';
var PREFIX = 'P2_thr_metrics_v2';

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

var SR_SCALE = 0.0000275;
var SR_OFFSET = -0.2;

function makeDate(y, m, d) {
  var mm = m < 10 ? '0' + m : '' + m;
  var dd = d < 10 ? '0' + d : '' + d;
  return ee.Date(y + '-' + mm + '-' + dd);
}
function maskL57(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0)).and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0)).and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0)).and(rad.eq(0));
  return image.updateMask(good);
}
function maskL8(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0)).and(qa.bitwiseAnd(4).eq(0))
    .and(qa.bitwiseAnd(8).eq(0)).and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0)).and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return image.updateMask(good);
}
function nbrL57(img) {
  var nir = img.select('SR_B4').multiply(SR_SCALE).add(SR_OFFSET);
  var s2 = img.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(s2).divide(nir.add(s2)).rename('NBR');
}
function nbrL8(img) {
  var nir = img.select('SR_B5').multiply(SR_SCALE).add(SR_OFFSET);
  var s2 = img.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(s2).divide(nir.add(s2)).rename('NBR');
}
function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

var rows = [];

BLOCKS.forEach(function (B) {
  var REGION = ee.Geometry.Rectangle([
    B.lon - BLOCK_HALF_DEG, B.lat - BLOCK_HALF_DEG,
    B.lon + BLOCK_HALF_DEG, B.lat + BLOCK_HALF_DEG
  ]);

  function nbrComp(start, end) {
    var l5 = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2')
      .filterDate(start, end).filterBounds(REGION).map(maskL57).map(nbrL57);
    var l7 = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2')
      .filterDate(start, end).filterBounds(REGION).map(maskL57).map(nbrL57);
    var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
      .filterDate(start, end).filterBounds(REGION).map(maskL8).map(nbrL8);
    var m = l5.merge(l7).merge(l8);
    return { nbr: m.median().rename('NBR').clip(REGION), obs: m.count().rename('obs').clip(REGION) };
  }
  function cnt(img) {
    return ee.Number(img.unmask(0).selfMask().rename('c').reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: REGION,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('c', 0));
  }
  function meanOf(img) {
    return ee.Number(img.rename('v').reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: REGION,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('v', 0));
  }

  var fireStart = makeDate(B.year, B.month, 1);
  var fireEnd = fireStart.advance(1, 'month');
  var postStart = fireEnd.advance(GAP_DAYS, 'day');
  var postEnd = postStart.advance(WINDOW_DAYS, 'day');
  var baseStart = postStart.advance(-1, 'year');
  var baseEnd = postEnd.advance(-1, 'year');

  var base = nbrComp(baseStart, baseEnd);
  var post = nbrComp(postStart, postEnd);
  var dnbr = base.nbr.subtract(post.nbr).rename('dnbr');
  var enough = base.obs.gte(2).and(post.obs.gte(2));

  var lc = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(B.year, 1, 1), ee.Date.fromYMD(B.year + 1, 1, 1))
      .first()
  ).select('LC_Type1');
  var forest = lc.gte(1).and(lc.lte(5));
  var cropland = lc.eq(12).or(lc.eq(14));

  // 邻域农田占比（500 m 圆窗）—— 指标 B 的基础，避开"森林/农田互斥"的循环论证
  var cropFrac = cropland.toFloat()
    .focalMean(CROP_NEIGHBORHOOD_M, 'circle', 'meters', 1)
    .rename('crop_frac')
    .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M });

  var mcd = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(fireStart, fireEnd).first()
  );
  var mcdQa = mcd.select('QA');
  var mcdSeed = mcd.select('BurnDate').gt(0)
    .and(bitIsOne(mcdQa, 0)).and(bitIsOne(mcdQa, 1))
    .rename('mcd').toByte()
    .and(forest).rename('mcd').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });

  // 事件锚定：距 MCD 森林过火像元 <= 500 m
  var anchor = mcdSeed.unmask(0)
    .focalMax(ANCHOR_RADIUS_M, 'circle', 'meters', 1).gt(0);

  var denomMcd = cnt(mcdSeed);

  THRESHOLDS.forEach(function (t) {
    var cand = dnbr.gte(t).and(enough).and(forest).and(anchor).unmask(0).selfMask();
    var nCand = cnt(cand);
    var nInMcd = cnt(cand.unmask(0).and(mcdSeed.eq(1)).unmask(0).selfMask());
    var bMean = meanOf(cropFrac.updateMask(cand.unmask(0).selfMask()));

    rows.push(ee.Feature(null, {
      block: B.name,
      fire_year: B.year,
      threshold: t,
      n_candidates: nCand,
      area_km2: nCand.multiply(900).divide(1e6),
      n_mcd_forest_pixels: denomMcd,
      n_cand_inside_mcd: nInMcd,
      coverage_A: ee.Number(ee.Algorithms.If(denomMcd.gt(0), nInMcd.divide(denomMcd), 0)),
      cropland_neighborhood_B: bMean
    }));
  });
});

Export.table.toDrive({
  collection: ee.FeatureCollection(rows),
  description: PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX,
  fileFormat: 'CSV',
  selectors: ['block', 'fire_year', 'threshold', 'n_candidates', 'area_km2',
    'n_mcd_forest_pixels', 'n_cand_inside_mcd', 'coverage_A', 'cropland_neighborhood_B']
});

print('============================================================');
print('阈值判定指标 v2：' + BLOCKS.length + ' 个块 × 4 档');
print('============================================================');
print('任务：' + PREFIX + '（去 Tasks 点 RUN）');
print('------------------------------------------------------------');
print('指标 A（查漏判）= 候选像元落在 MCD 森林火烧区内的比例，要高；');
print('指标 B（查误判）= 候选像元 500 m 邻域内农田比例的均值，要低。');
print('v2 相比 v1 的两处修正：');
print('  · B 改用邻域农田占比（v1 用像元自身类别，因森林/农田互斥而恒为 0）');
print('  · 候选加回 MCD 事件锚定（距火烧像元 <= 500 m），使指标对应 v9 的真实导出人群');
print('------------------------------------------------------------');
print('若报 Too many concurrent aggregations：把顶部 BLOCKS 只留一条，分两次跑。');

Map.centerObject(ee.Geometry.Rectangle([129.8, 46.8, 131.2, 48.2]), 10);
