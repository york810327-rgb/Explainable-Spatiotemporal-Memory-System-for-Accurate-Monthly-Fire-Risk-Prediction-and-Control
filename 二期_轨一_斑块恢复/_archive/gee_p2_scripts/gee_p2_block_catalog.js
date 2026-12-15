// =====================================================================================
// P2 / 轨一 —— 森林大火候选块目录（2001-2019）   gee_p2_block_catalog.js
// =====================================================================================
// 【为什么需要它】
//   前几轮实测说明两件事：
//     1) 抽样框必须限定到森林火：农区/草原块上候选面积是 MCD 过火面积的 5.8 倍、
//        strong_share 只有 0.12；森林块上是 1.1 倍、0.376。
//     2) 但按"单年峰值最高"挑块不稳健：2003 年 24 个块的森林峰值全在 0.22 附近，
//        网格稍一变动选中的块就换了（0.229 vs 0.220 只差 4%）。
//   所以需要一个**跨年**的候选块目录，用固定规则选块：
//     * 硬门槛：森林连续过火峰值（3 km 尺度）>= MIN_PEAK，且森林过火像元 >= MIN_CELLS
//     * 排序：峰值降序 -> 森林火像元数降序
//   输出一张 CSV（年 x 块），作为论文里"样本框如何确定"的客观依据。
//
// 【做法】每年每个候选块算两个数：
//   forest_peak      该年该块的"森林连续过火峰值"（3 km 邻域内森林过火占比的最大值）
//   forest_cells     该年该块的森林 MCD 过火像元数（500 m，等积网格）
//   all_cells        同上但不限森林（用来看森林占比）
// 19 年 × 24 块 = 456 行，一次导出任务。
//
// 【用法】整份贴进 Code Editor → Run → Tasks → RUN → 下载 P2_fire_block_catalog.csv
//         然后在 Excel 里按 forest_peak 降序、再看 forest_cells，挑出样本块。
// =====================================================================================


// -------------------------------------------------------------------------------------
// 1. 参数
// -------------------------------------------------------------------------------------

var YEAR_START = 2001;
var YEAR_END = 2019;

var EXPORT_FOLDER = 'GEE_exports_P2_v6';
var EXPORT_NAME = 'P2_fire_block_catalog';

// 候选块中心（0.7° x 0.7°），覆盖中国主要林区与火险区
var CANDIDATE_CENTERS = [
  [122.5, 52.5],  // 大兴安岭北部
  [121.0, 50.0],  // 大兴安岭中部
  [119.5, 49.5],  // 呼伦贝尔
  [130.5, 47.5],  // 黑龙江东部
  [127.5, 42.5],  // 长白山
  [116.0, 44.0],  // 锡林郭勒
  [115.5, 41.0],  // 河北北部
  [112.0, 37.5],  // 山西
  [107.5, 33.5],  // 陕西南部
  [103.5, 35.0],  // 甘肃南部
  [101.5, 30.5],  // 川西
  [101.0, 27.5],  // 川滇交界
  [102.0, 24.5],  // 云南中部
  [101.0, 22.5],  // 云南南部
  [106.0, 26.5],  // 贵州
  [108.0, 23.5],  // 广西
  [113.5, 24.0],  // 广东北部
  [117.5, 26.0],  // 福建
  [115.0, 27.5],  // 江西
  [111.0, 31.0],  // 湖北
  [86.0, 45.0],   // 新疆北部
  [80.0, 42.0],   // 新疆西部
  [95.0, 30.0],   // 西藏东南
  [109.5, 19.2]   // 海南
];

var BLOCK_HALF_DEG = 0.35;           // 块半径（度）
var CONTIGUITY_RADIUS_M = 3000;      // "连续过火体"尺度
var MCD_GRID_SCALE_M = 500;
var FOREST_LC_MAX_TYPE = 5;          // IGBP 1-5 为森林

// 选块硬门槛（Excel 里按这两列筛，脚本只负责把数算全）
var MIN_PEAK = 0.6;
var MIN_CELLS = 500;


// -------------------------------------------------------------------------------------
// 2. 分析投影（GEE 解析不了 'EPSG:6933' 字符串，必须用 WKT）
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

var mcd64 = ee.ImageCollection('MODIS/061/MCD64A1');


// -------------------------------------------------------------------------------------
// 3. 逐年构造 森林过火种子 与 连续过火度
// -------------------------------------------------------------------------------------

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

// 该年全部过火像元（不限地类），钉在等积 500 m 网格
function yearSeedAll(year) {
  return ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(bitIsOne(qa, 0))
        .and(bitIsOne(qa, 1))
        .rename('mcd_seed').toByte();
    })
    .max()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });
}

// 该年的森林掩膜（MCD12Q1 年产品，IGBP 1-5）
function yearForest(year) {
  return ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);
}

// 该年森林过火像元 + 其 3 km 连续过火度
function yearLayers(year) {
  var seedAll = yearSeedAll(year);
  var seedForest = seedAll.and(yearForest(year))
    .rename('mcd_seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });
  return {
    forest: seedForest,
    all: seedAll,
    contiguity: seedForest.focalMean(CONTIGUITY_RADIUS_M, 'circle', 'meters', 1)
  };
}


// -------------------------------------------------------------------------------------
// 4. 逐年堆叠（每年一个波段），这样每个块只需 2 次缩减就能拿到全部年份
// -------------------------------------------------------------------------------------

var years = [];
for (var y = YEAR_START; y <= YEAR_END; y++) {
  years.push(y);
}

var bandNames = [];
var contigBands = [];
var forestBands = [];
var allBands = [];

for (var yi = 0; yi < years.length; yi++) {
  var yr = years[yi];
  var L = yearLayers(yr);
  var nm = 'y' + yr;
  bandNames.push(nm);
  contigBands.push(L.contiguity.rename(nm));
  forestBands.push(L.forest.rename(nm));
  allBands.push(L.all.rename(nm));
}

var stackContig = ee.Image.cat(contigBands);
var stackForest = ee.Image.cat(forestBands);
var stackAll = ee.Image.cat(allBands);

print('已构造 ' + years.length + ' 年的堆栈（' + YEAR_START + '-' + YEAR_END + '）');


// -------------------------------------------------------------------------------------
// 5. 每个块 -> 每年一行
// -------------------------------------------------------------------------------------

var rows = [];

for (var bi = 0; bi < CANDIDATE_CENTERS.length; bi++) {
  var c = CANDIDATE_CENTERS[bi];
  var box = ee.Geometry.Rectangle([
    c[0] - BLOCK_HALF_DEG, c[1] - BLOCK_HALF_DEG,
    c[0] + BLOCK_HALF_DEG, c[1] + BLOCK_HALF_DEG
  ]);

  // 每个块 2 次缩减：连续过火度的逐年最大值 + 森林/全部过火像元的逐年计数
  var dPeak = ee.Dictionary(stackContig.reduceRegion({
    reducer: ee.Reducer.max(),
    geometry: box,
    scale: MCD_GRID_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }));
  var dSeeds = ee.Dictionary(ee.Image.cat([
    stackForest.rename(bandNames.map(function (n) { return 'f_' + n; })),
    stackAll.rename(bandNames.map(function (n) { return 'a_' + n; }))
  ]).selfMask().reduceRegion({
    reducer: ee.Reducer.count(),
    geometry: box,
    scale: MCD_GRID_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }));

  for (var yj = 0; yj < years.length; yj++) {
    var nmj = bandNames[yj];
    rows.push(ee.Feature(null, {
      year: years[yj],
      block_lon: c[0],
      block_lat: c[1],
      forest_contiguity_peak: ee.Number(dPeak.get(nmj, 0)),
      forest_cells: ee.Number(dSeeds.get('f_' + nmj, 0)),
      all_cells: ee.Number(dSeeds.get('a_' + nmj, 0)),
      passes_min_peak: ee.Number(dPeak.get(nmj, 0)).gte(MIN_PEAK),
      passes_min_cells: ee.Number(dSeeds.get('f_' + nmj, 0)).gte(MIN_CELLS)
    }));
  }
}

var catalog = ee.FeatureCollection(rows);
print('目录共 ' + rows.length + ' 行（' + years.length + ' 年 × ' +
  CANDIDATE_CENTERS.length + ' 块）。导出后在 Excel 里按 forest_contiguity_peak 降序，' +
  '再用 passes_min_peak / passes_min_cells 两列筛（门槛 peak>=' + MIN_PEAK +
  '，cells>=' + MIN_CELLS + '）。');

Export.table.toDrive({
  collection: catalog,
  description: EXPORT_NAME,
  folder: EXPORT_FOLDER,
  fileNamePrefix: EXPORT_NAME,
  fileFormat: 'CSV',
  selectors: ['year', 'block_lon', 'block_lat', 'forest_contiguity_peak',
    'forest_cells', 'all_cells', 'passes_min_peak', 'passes_min_cells']
});

print('已建立导出任务：' + EXPORT_NAME + ' —— 去 Tasks 标签页点 RUN');


// -------------------------------------------------------------------------------------
// 6. 怎么用这张表选样本块
// -------------------------------------------------------------------------------------
//
//   1) 打开 CSV，按 forest_contiguity_peak 降序（Excel 排序）；
//   2) 只保留 passes_min_peak = true 且 passes_min_cells = true 的行
//      —— 这一条就是"样本框必须含连片森林过火"的硬门槛，写进论文方法；
//   3) 在同一年里若有多个块满足，取 forest_cells 最大者（样本量最大）；
//   4) 最终建议保留 2-3 个 (年, 块) 组合做敏感性：一个大火烧年做主样本、
//      另一年做外部验证，避免"单块单年"结论无法外推；
//   5) 选定后把该块的 block_lon / block_lat 与对应火月填回生产脚本。
//
//   已知（2003 年实测）：24 个块的森林峰值最高只有 0.2566，
//   没有一块过 0.6 门槛 —— 说明 2003 年整体不适宜做强林火样本，
//   必须靠这张跨年表找到真正的火年。
