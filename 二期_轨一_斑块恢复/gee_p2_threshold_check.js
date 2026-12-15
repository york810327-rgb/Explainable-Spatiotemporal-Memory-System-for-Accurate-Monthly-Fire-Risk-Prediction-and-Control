// =====================================================================================
// P2 / 轨一 —— 任务 1：阈值影像对照（火前火后真彩色 + 四档阈值边界）
// gee_p2_threshold_check.js
// =====================================================================================
// 【学姐的要求】不要因为 0.30 的梯度更显著就选它。要找几处火烧范围清楚的地方，
//   对照火前、火后卫星影像，检查：哪个阈值容易漏掉真实烧毁区域？哪个容易把未烧区域算进去？
//   先把边界提取准确性确定下来，再决定正式用哪个阈值。
//
// 【这个脚本做什么】不导出任何数据，只做**地图渲染**，供你截图判读：
//   · 火前真彩色（火年-1 同一窗口）
//   · 火后真彩色（火后窗口）
//   · dNBR 灰度
//   · 四档阈值边界：0.10 / 0.15 / 0.20 / 0.30（不同颜色，可在 Layers 里逐个开关）
//   · MCD 过火范围（白线，作为独立参考）
//
// 【判读方法（照这个做）】
//   1) 把「火后真彩色」与「火前真彩色」叠放对比，先凭影像确认哪些地方真烧了（焦黑/裸地/变色）
//   2) 逐个打开 0.10 / 0.15 / 0.20 / 0.30 四层，看：
//        · 哪一档把「影像上明显烧毁、但阈值没圈进来」的区域漏掉了（漏判）
//        · 哪一档把「影像上还是绿的/农田/水体」圈了进来（误判）
//   3) 至少看 3 处：最大斑块内部、斑块边缘带、以及火场外围的农田/草地
//   4) 截图时保留 Layers 面板与比例尺，四档各截一张
//
// 【可以换地方看】把 BLOCKS 里的坐标换掉即可（先用 2003 这一块，它已实测有 27 个有效斑块）。
// =====================================================================================

var BLOCKS = [
  { name: '2003_黑龙江东部', year: 2003, lon: 130.5, lat: 47.5, month: 3 }
];

var BLOCK_HALF_DEG = 0.35;
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;
var THRESHOLDS = [0.10, 0.15, 0.20, 0.30];
var THR_COLORS = ['#FF00FF', '#FFA500', '#FF0000', '#0000FF'];   // 品红/橙/红/蓝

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

// 反照率缩放后的真彩色（L5/L7: B3/B2/B1；L8: B4/B3/B2）
function srcolorL57(img) {
  return img.select(['SR_B3', 'SR_B2', 'SR_B1'], ['R', 'G', 'B'])
    .multiply(SR_SCALE).add(SR_OFFSET);
}
function srcolorL8(img) {
  return img.select(['SR_B4', 'SR_B3', 'SR_B2'], ['R', 'G', 'B'])
    .multiply(SR_SCALE).add(SR_OFFSET);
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

function composite(start, end, region, mode) {
  var l5 = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2')
    .filterDate(start, end).filterBounds(region).map(maskL57);
  var l7 = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2')
    .filterDate(start, end).filterBounds(region).map(maskL57);
  var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
    .filterDate(start, end).filterBounds(region).map(maskL8);

  if (mode === 'nbr') {
    return {
      nbr: l5.map(nbrL57).merge(l7.map(nbrL57)).merge(l8.map(nbrL8))
        .median().rename('NBR').clip(region),
      obs: l5.merge(l7).merge(l8).count().rename('obs').clip(region)
    };
  }
  // 真彩色：L5/L7 与 L8 分开取中位数，再按优先级取（L5/L7 优先，缺失处用 L8）
  var c57 = l5.map(srcolorL57).merge(l7.map(srcolorL57)).median();
  var c8 = l8.map(srcolorL8).median();
  return { rgb: ee.ImageCollection([c57, c8]).mosaic().clip(region) };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}


// ------------------------------------------------------------------ 逐块渲染
var first = true;

BLOCKS.forEach(function (B) {
  var region = ee.Geometry.Rectangle([
    B.lon - BLOCK_HALF_DEG, B.lat - BLOCK_HALF_DEG,
    B.lon + BLOCK_HALF_DEG, B.lat + BLOCK_HALF_DEG
  ]);

  var fireStart = makeDate(B.year, B.month, 1);
  var fireEnd = fireStart.advance(1, 'month');
  var postStart = fireEnd.advance(GAP_DAYS, 'day');
  var postEnd = postStart.advance(WINDOW_DAYS, 'day');
  var baseStart = postStart.advance(-1, 'year');
  var baseEnd = postEnd.advance(-1, 'year');

  var pre = composite(baseStart, baseEnd, region, 'rgb');
  var post = composite(postStart, postEnd, region, 'rgb');
  var preN = composite(baseStart, baseEnd, region, 'nbr');
  var postN = composite(postStart, postEnd, region, 'nbr');
  var dnbr = preN.nbr.subtract(postN.nbr).rename('dnbr');

  // 森林掩膜
  var forest = ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(B.year, 1, 1), ee.Date.fromYMD(B.year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(5);

  // MCD 过火范围（独立参考，白线）
  var mcd = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(fireStart, fireEnd).first()
  );
  var mcdQa = mcd.select('QA');
  var mcdMask = mcd.select('BurnDate').gt(0)
    .and(bitIsOne(mcdQa, 0)).and(bitIsOne(mcdQa, 1))
    .reproject({ crs: ANALYSIS_CRS, scale: 500 }).selfMask();

  var rgbVis = { min: 0.0, max: 0.30, bands: ['R', 'G', 'B'] };
  // 两个传感器已在 srcolor* 里统一命名为 R/G/B，无需再区分 rgbVis

  Map.centerObject(region, 11);
  Map.addLayer(pre.rgb, rgbVis, B.name + ' | 火前真彩色', false);
  Map.addLayer(post.rgb, rgbVis, B.name + ' | 火后真彩色', true);
  Map.addLayer(dnbr, { min: 0, max: 0.8, palette: ['ffffff', 'ffd400', 'ff6a00', 'a50000'] },
    B.name + ' | dNBR', false);

  THRESHOLDS.forEach(function (t, i) {
    var bin = dnbr.gte(t).and(forest).selfMask();
    Map.addLayer(bin, { palette: [THR_COLORS[i]] },
      B.name + ' | 阈值 ' + t.toFixed(2), i === 3);
  });

  Map.addLayer(mcdMask, { palette: ['ffffff'] }, B.name + ' | MCD 过火范围', false);

  first = false;
});


// ------------------------------------------------------------------ 静态输出
print('============================================================');
print('任务 1：阈值影像对照（不导出数据，只做地图渲染）');
print('============================================================');
print('Layers 面板里已加载：');
print('  · 火前真彩色 / 火后真彩色 / dNBR 灰度');
print('  · 四档阈值边界：0.10（品红）0.15（橙）0.20（红）0.30（蓝）');
print('  · MCD 过火范围（白色）—— 独立于 Landsat 的参考');
print('------------------------------------------------------------');
print('判读步骤：');
print('  1) 先只看「火后真彩色」和「火前真彩色」，凭影像确认哪里真烧了；');
print('  2) 逐个打开四档边界，检查：');
print('       哪一档把影像上明显烧毁、却没圈进来的区域漏掉了（漏判）；');
print('       哪一档把影像上仍然发绿、或是农田/水体/道路的地方圈了进来（误判）；');
print('  3) 至少看三处：最大斑块内部、斑块边缘带、火场外围农田；');
print('  4) 四档各截一张图（保留 Layers 面板与比例尺），发我统一判读。');
print('------------------------------------------------------------');
print('提示：如果某一档在「最大斑块内部」是完整的、但在「边缘带」明显外扩到影像未烧区，');
print('      说明该档偏低；反之若最大斑块内部都缺一块，说明该档偏高。');
