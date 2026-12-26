// =====================================================================================
// P2 / 轨一 —— 配额自检（1 行 CSV，几秒）
// gee_p2_quota_smoke.js
// =====================================================================================
// 目的：在跑 22 火场慢恢复预筛 / 4–8 事件导出之前，确认：
//   1) 当前 GEE 项目/账号能正常计算并提交 Drive 导出（不是 restricted mode、配额未耗尽）
//   2) MCD12Q1 / MCD64A1 两个数据源可读、QA 口径没变
// 自检值：2003-03、块 (130.5, 47.5) 的 0.7° 小块的「森林 MCD 过火 500 m 格数」
//   历史已验证 = 88（见 docs/GEE_p2_当前状态.md）。若 CSV 里 value=88，说明口径一致。
// 跑完请记录：Tasks 面板的完成时间/EECU（填到 p2_quota_ledger.csv）。
// =====================================================================================

var YEAR = 2003;
var MONTH = 3;
var REGION = ee.Geometry.Rectangle([130.15, 47.15, 130.85, 47.85]);   // 0.7° 小块
var EXPORT_FOLDER = 'GEE_exports_P2_quota';
var PREFIX = 'P2_quota_smoke';
var EXPECTED = 88;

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

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

var forest = ee.Image(
  ee.ImageCollection('MODIS/061/MCD12Q1')
    .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
    .first()
).select('LC_Type1').lte(5);

var mcdImg = ee.Image(
  ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(YEAR, MONTH, 1),
      ee.Date.fromYMD(YEAR, MONTH, 1).advance(1, 'month'))
    .first()
);
var qa = mcdImg.select('QA');
var valid = mcdImg.select('BurnDate').gt(0)
  .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1));
var seed = valid.and(forest).rename('seed').unmask(0).toByte()
  .reproject({ crs: ANALYSIS_CRS, scale: 500 });

var nForestBurn = ee.Number(seed.selfMask().reduceRegion({
  reducer: ee.Reducer.count(),
  geometry: REGION,
  scale: 500,
  crs: ANALYSIS_CRS,
  maxPixels: 1e9,
  tileScale: 4
}).get('seed', 0));

var nLandsatScenes = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2')
  .filterDate(ee.Date.fromYMD(YEAR, MONTH, 1),
    ee.Date.fromYMD(YEAR, MONTH, 1).advance(1, 'month'))
  .filterBounds(REGION).size();

Export.table.toDrive({
  collection: ee.FeatureCollection([ee.Feature(null, {
    check: 'mcd_forest_cells_2003_03_BLK1305_475',
    value: nForestBurn,
    expected: EXPECTED,
    ok: nForestBurn.eq(EXPECTED),
    landsat_l5_scenes: nLandsatScenes,
    note: 'value=88 表示账号/数据/口径可用；记录 Tasks 的耗时/EECU 到 p2_quota_ledger.csv'
  })]),
  description: PREFIX,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX,
  fileFormat: 'CSV',
  selectors: ['check', 'value', 'expected', 'ok', 'landsat_l5_scenes', 'note']
});

print('配额自检已提交：' + PREFIX + ' -> ' + EXPORT_FOLDER);
print('期望 value = 88（森林 MCD 过火 500 m 格数，2003-03，块 130.5/47.5）');
print('去 Tasks 点 RUN；完成后把 CSV 读出来，并记录耗时/EECU。');

Map.centerObject(REGION, 10);
Map.addLayer(seed.selfMask().clip(REGION), { palette: ['0000ff'] },
  'MCD 森林过火 2003-03 (500 m)', true);
