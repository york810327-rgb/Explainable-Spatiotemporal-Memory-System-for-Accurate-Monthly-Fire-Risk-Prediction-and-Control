// =====================================================================================
// P2 / 轨一 —— 全国森林区火烧事件扫描（stage 1：只用 MCD，不碰 Landsat）
// gee_p2_event_scan.js
// =====================================================================================
// 【为什么不再用手挑的 24 个块】
//   实测教训：24 个手挑块里，同时满足"烧得够重"和"恢复得够慢"的森林火只有 1 个。
//   要扩事件池，必须换掉"块是人工挑的"这个限制 -> 用规则网格扫全国林区。
//
// 【两阶段设计】
//   stage 1（本脚本，便宜）：2° 网格 × 2001-2014 每年，只用 MCD64A1 + MCD12Q1，
//       输出每个（格 × 年）的：
//         burned_frac  森林过火像元占该格比例（数量指标）
//         peak         3 km 邻域森林过火占比的最大值（**连片性指标**，区分"一场大火"与"许多小火"）
//         n_cells      森林过火像元数（500 m）
//   stage 2（后续，较贵）：对 stage 1 排在前面的 (格, 年)，才算 7 期 NBR 轨迹做恢复审计。
//
// 【关键改进】同时给"数量"和"连片性"两个指标。
//   只看数量会偏向"许多碎小火堆在一起"（这正是之前选块失败的原因）；
//   peak 高才说明是一片连片烧过的森林。
//
// 【火年上限 2014】研究期到 2019，恢复需要火后 5 年 -> 火年 <= 2014。
//
// 【零 getInfo】全部走 Drive 任务，Console 只输出静态文字。
// =====================================================================================


var CELL_DEG = 2;                 // 网格边长（度）
var YEAR_START = 2001;
var YEAR_END = 2014;
var CONTIGUITY_RADIUS_M = 3000;   // 连片性判定尺度
var MCD_GRID_SCALE_M = 500;
var FOREST_LC_MAX_TYPE = 5;

var EXPORT_FOLDER = 'GEE_exports_P2_scan';
var EXPORT_NAME = 'P2_event_scan';


// ------------------------------------------------------------------ 投影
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


// ------------------------------------------------------------------ 网格
var china = ee.FeatureCollection('FAO/GAUL/2015/level0')
  .filter(ee.Filter.eq('ADM0_NAME', 'China'))
  .geometry();

var lonSeq = ee.List.sequence(73, 134, CELL_DEG);
var latSeq = ee.List.sequence(18, 53, CELL_DEG);

var gridAll = ee.FeatureCollection(lonSeq.map(function (lon) {
  return ee.FeatureCollection(latSeq.map(function (lat) {
    var L = ee.Number(lon);
    var B = ee.Number(lat);
    return ee.Feature(
      ee.Geometry.Rectangle([L, B, L.add(CELL_DEG), B.add(CELL_DEG)]),
      { cid: L.format('%.0f').cat('_').cat(B.format('%.0f')),
        cell_lon: L, cell_lat: B }
    );
  }));
})).flatten();

// 只保留与中国陆地相交的格
var grid = gridAll.filterBounds(china);

print('网格：2° 格，与中国陆地相交的约 ' + '?（运行后由任务处理）');


// ------------------------------------------------------------------ 工具
function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

function forestOf(year) {
  return ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);
}

// 该年森林过火像元（500 m，钉在等积网格上）
function seedOf(year) {
  return ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
        .rename('seed').toByte();
    })
    .max()
    .and(forestOf(year)).rename('seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });
}


// ------------------------------------------------------------------ 逐年扫描
var yearly = [];

for (var y = YEAR_START; y <= YEAR_END; y++) {
  var seed = seedOf(y);
  var contig = seed.focalMean(CONTIGUITY_RADIUS_M, 'circle', 'meters', 1)
    .rename('contig');

  // 每个格：森林过火像元的均值（= 面积占比）与像元数
  var fracFC = seed.rename('seed').reduceRegions({
    collection: grid,
    reducer: ee.Reducer.mean().combine({
      reducer2: ee.Reducer.count(),
      sharedInputs: true
    }),
    scale: MCD_GRID_SCALE_M,
    crs: ANALYSIS_CRS,
    tileScale: 4
  });

  // 每个格：连片性峰值
  var peakFC = contig.reduceRegions({
    collection: grid,
    reducer: ee.Reducer.max(),
    scale: MCD_GRID_SCALE_M,
    crs: ANALYSIS_CRS,
    tileScale: 4
  });

  // 按 cid 把峰值并进主表
  var joined = ee.Join.saveFirst('pk').apply({
    primary: fracFC,
    secondary: peakFC,
    condition: ee.Filter.equals({ leftField: 'cid', rightField: 'cid' })
  });

  var rowsOfYear = ee.FeatureCollection(joined).map(function (f) {
    var pk = ee.Feature(f.get('pk'));
    return ee.Feature(null, {
      cid: f.get('cid'),
      cell_lon: f.get('cell_lon'),
      cell_lat: f.get('cell_lat'),
      fire_year: y,
      burned_frac: f.get('seed_mean'),
      n_cells: f.get('seed_count'),
      contiguity_peak: pk.get('contig_max')
    });
  });

  yearly.push(rowsOfYear);
}

var allYears = ee.FeatureCollection(yearly).flatten();

// 只导出有火的（格 × 年），避免几万行空记录
var withFire = allYears.filter(ee.Filter.gt('n_cells', 0));

Export.table.toDrive({
  collection: withFire,
  description: EXPORT_NAME,
  folder: EXPORT_FOLDER,
  fileNamePrefix: EXPORT_NAME,
  fileFormat: 'CSV',
  selectors: ['cid', 'cell_lon', 'cell_lat', 'fire_year',
    'burned_frac', 'n_cells', 'contiguity_peak']
});


// ------------------------------------------------------------------ 静态输出
print('============================================================');
print('P2 全国森林区火烧事件扫描（stage 1）');
print('============================================================');
print('已提交任务：' + EXPORT_NAME + '（去 Tasks 点 RUN）');
print('输出：每个（2° 格 × 年）一行，只保留有森林过火像元的组合。');
print('------------------------------------------------------------');
print('列含义：');
print('  n_cells          该年该格森林过火像元数（500 m，1 格 = 0.25 km²）');
print('  burned_frac      森林过火像元占该格的比例');
print('  contiguity_peak  3 km 邻域森林过火占比的最大值 —— **连片性**');
print('                   0.8-1.0 = 有成片烧过的森林；0.1-0.3 = 零碎小火');
print('------------------------------------------------------------');
print('本地筛选规则（我拿到 CSV 后执行）：');
print('  1) contiguity_peak >= 0.4    先保证是成片火烧，而不是零碎小火');
print('  2) n_cells >= 40（10 km²）   保证有足够像元');
print('  3) 按 contiguity_peak、再按 n_cells 排序，取前 40-60 个 (格, 年) 进 stage 2');
print('  4) stage 2 再按"跌幅 >= 0.15 且 1 年恢复比 <= 0.7"筛恢复研究的事件');
print('说明：网格是 2°，stage 2 会在入选格内用 0.7° 子块 + MCD 足迹精确界定事件。');

Map.centerObject(china, 4);
Map.addLayer(china, { color: 'ffffff' }, '中国', false);
