# 基于时空记忆的可解释高精度月度火灾风险智能预测与防控系统

河南大学大学生创新创业训练计划项目仓库：包含一期实验（已冻结为 Baseline）与二期实验（双轨并行）。

## 仓库结构

### `archive/一期基线/` —— 一期实验（已冻结，不再改动）
一期七大模块的代码、数据、结果与文档，作为对照基线保留。

- `code/` 一期 Python 脚本（特征工程、切分、LGBM、SHAP、加权/消融实验等）
- `data/` 一期特征表与切分数据
- `results/` 一期指标表、图表与模型文件
- `docs/` 一期实验日志与说明文档

### `二期_轨一_斑块恢复/` —— 二期 · 轨一（30 m 火烧斑块恢复机制，论文线）
- `gee_p2_*.js` GEE 脚本（现行版：像元导出 v9、事件扫描 v3、阈值指标、恢复审计等）
- `p2_*.py` 本地分析脚本（跑批时以此文件夹为工作目录，数据相对路径 `gee_p2_data/`）
- `gee_p2_data/` 轨一数据（像元主表、斑块 registry、恢复与敏感性结果等）
- `_archive/gee_p2_scripts/` GEE 旧版脚本归档（早期版本与诊断脚本）
- `docs/` 数据交接说明、GEE 报错排查记录、工作汇报与请学姐拍板材料

### `二期_轨二_边境火险/` —— 二期 · 轨二（1 km 边境火险预测，结项线）
- `code/` 模块6 建模管线：module6_data_pipeline.py、module6_prior_calibration.py、module6_year_split.py
- `tests/` 单元测试（`python 二期_轨二_边境火险/tests/test_module6_weekly_pipeline.py`）
- `docs/` 模块6 周交付说明、轨二负样本比例确认申请

## 其他
- `.vscode/`、`.gitignore`、`.gitattributes` 为基础配置。
- 2026-12-15 做过一次目录整理：所有文件只做了移动（git mv），内容未改动、未删除。
- 各功能分支（feat-module3-weight / feat-module4-ablation / feat-module5-spatial / feat-module6-shap）已并入 main，历史保留。
