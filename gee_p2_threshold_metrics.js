// =====================================================================================
// P2 / 轨一 —— 阈值判定的两个客观指标（不靠肉眼，用 MCD 产品算）
// gee_p2_threshold_metrics.js
// =====================================================================================
// 【为什么需要它】四档蒙版的"哪档更准"不能靠看图感觉定。用两个可算的指标：
//
//   指标 A「覆盖率」= 在 MCD 森林过火像元内部，被该档圈中的比例（查漏判，等价于召回率）
//        A(t) = |dNBR>=t ∧ MCD森林过火| / |MCD森林过火|
//        A 低 -> 该档漏掉了真实烧毁区
//
//   指标 B「农田混入率」= 该档圈中的像元里，属于 MCD12Q1 农田的比例（查误判）
//        B(t) = |dNBR>=t ∧ 农田| / |dNBR>=t|
//        B 高 -> 该档把农事用火/农田当成了森林火
//
// 两个指标一起看：理想档位应当是 A 高、B 低。A 与 B 随阈值此消彼长，
// 选哪个档由"哪一档的 A 已经够高而 B 还没变差"决定 —— 这是提取质量判据，不是效应显著性判据。
//
// 【输出】一个 CSV（4 行，每档一行），1 分钟内跑完
// =====================================================================================

var YEAR = 2003;
var BLOCK_LON = 130.5;
var BLOCK_LAT = 47.5;
var FIRE_MONTH = 3;
var BLOCK_HALF_DEG = 0.35;
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;
var THRESHOLDS = [0.10, 0.15, 0.20, 0.30];
var LANDSAT_SCALE_M = 30;
var MCD_GRID_SCALE_M = 500;

var EXPORT_FOLDER = 'GEE_exports_P2_threshold';
var PREFIX = 'P2_thr_metrics_' + YEAR;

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

var REGION = ee.Geometry.Rectangle([
  BLOCK_LON - BLOCK_HALF_DEG, BLOCK_LAT - BLOCK_HALF_DEG,
  BLOCK_LON + BLOCK_HALF_DEG, BLOCK_LAT + BLOCK_HALF_DEG
]);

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
function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}
function cnt(img, band) {
  return ee.Number(img.selfMask().rename('c').reduceRegion({
    reducer: ee.Reducer.count(),
    geometry: REGION,
    scale: LANDSAT_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }).get('c', 0));
}

// ---------------- 基础影像
var fireStart = makeDate(YEAR, FIRE_MONTH, 1);
var fireEnd = fireStart.advance(1, 'month');
var postStart = fireEnd.advance(GAP_DAYS, 'day');
var postEnd = postStart.advance(WINDOW_DAYS, 'day');
var baseStart = postStart.advance(-1, 'year');
var baseEnd = postEnd.advance(-1, 'year');

var base = nbrComp(baseStart, baseEnd);
var post = nbrComp(postStart, postEnd);
var dnbr = base.nbr.subtract(post.nbr).rename('dnbr');
var enough = base.obs.gte(2).and(post.obs.gte(2));

// ---------------- 土地覆盖（MCD12Q1 IGBP）
var lc = ee.Image(
  ee.ImageCollection('MODIS/061/MCD12Q1')
    .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
    .first()
).select('LC_Type1');
var forest = lc.gte(1).and(lc.lte(5));
// 农田：12 = Croplands，14 = Cropland/Natural Vegetation Mosaics
var cropland = lc.eq(12).or(lc.eq(14));

// ---------------- MCD 森林火烧（500 m，作为"真值"参考）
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

var denomMcd = cnt(mcdSeed, 'mcd');
var denomCrop = cnt(cropland.unmask(0).selfMask(), 'c');

// ---------------- 逐档计算
var rows = [];
THRESHOLDS.forEach(function (t) {
  var cand = dnbr.gte(t).and(enough).and(forest).unmask(0).selfMask();
  var nCand = cnt(cand, 'c');
  var nInMcd = cnt(cand.unmask(0).and(mcdSeed.eq(1)).unmask(0).selfMask(), 'c');
  var nCrop = cnt(cand.unmask(0).and(cropland).unmask(0).selfMask(), 'c');

  rows.push(ee.Feature(null, {
    threshold: t,
    n_candidates: nCand,
    area_km2: nCand.multiply(900).divide(1e6),
    n_mcd_forest_cells: denomMcd,
    n_cand_inside_mcd: nInMcd,
    coverage_A: ee.Number(ee.Algorithms.If(denomMcd.gt(0), nInMcd.divide(denomMcd), 0)),
    n_cropland_pixels_in_block: denomCrop,
    n_cand_on_cropland: nCrop,
    cropland_share_B: ee.Number(ee.Algorithms.If(nCand.gt(0), nCrop.divide(nCand), 0))
  }));
});

Export.table.toDrive({
  collection: ee.FeatureCollection(rows),
  description: PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX,
  fileFormat: 'CSV',
  selectors: ['threshold', 'n_candidates', 'area_km2', 'n_mcd_forest_cells',
    'n_cand_inside_mcd', 'coverage_A', 'n_cropland_pixels_in_block',
    'n_cand_on_cropland', 'cropland_share_B']
});

print('============================================================');
print('阈值判定的两个客观指标（4 行结果，1 分钟）');
print('============================================================');
print('任务：' + PREFIX + '（去 Tasks 点 RUN）');
print('------------------------------------------------------------');
print('指标 A（覆盖率 / 查漏判）= 候选像元落在 MCD 森林过火格内的比例');
print('     A 越高说明该档漏掉的真实烧毁区越少');
print('指标 B（农田混入率 / 查误判）= 候选像元中属于农田的比例');
print('     B 越低说明该档越少把农事用火当成森林火');
print('------------------------------------------------------------');
print('判读：找「A 已经够高、B 还没明显变差」的那一档。');
print('这是提取质量判据，与效应量大小无关（学姐的要求）。');

Map.centerObject(REGION, 11);
Map.addLayer(dnbr, { min: 0, max: 0.8, palette: ['ffffff', 'ffd400', 'ff6a00', 'a50000'] }, 'dNBR', false);
Map.addLayer(mcdSeed, { palette: ['00ff00'] }, 'MCD 森林火烧', false);
Map.addLayer(cropland.selfMask(), { palette: ['ffff00'] }, '农田（MCD12Q1）', false);
