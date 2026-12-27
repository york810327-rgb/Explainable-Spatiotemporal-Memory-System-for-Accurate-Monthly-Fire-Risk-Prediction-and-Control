# Module 6 本周交付说明

负责人：刘莹

目录：`二期_轨二_边境火险/`

交付日期：2026-12-27

## 本周范围

本次交付完成流程代码检查、假数据端到端演练，以及2015年1月176条真实样本的单月 smoke test。不运行 P1/P3 正式评估，也不报告任何正式结果数字：

1. 用周逸凡2015年1月交付数据建立样本表审计与样本—特征合并流程，并完成单月联调；
2. 编写先验概率校准程序；
3. 编写按年份划分训练、验证、测试集的程序，并用假数据完成测试；
4. 按学姐确认的训练采样比例和独立自然发生率口径更新校准说明，记录尚缺的自然总体数据。

## 文件清单

- `code/module6_data_pipeline.py`：编号校验、一对一合并、行数核对、泄漏字段拦截；
- `code/module6_prior_calibration.py`：先验概率校准；
- `code/module6_year_split.py`：按完整年份划分数据集；
- `code/module6_rehearsal.py`：假数据端到端演练（仅流程测试，不是正式训练）；
- `code/module6_real_sample_smoke.py`：真实2015年1月表的单月联调（分层随机拆分，仅验证管道，不是P1正式评估）；
- `tests/test_module6_weekly_pipeline.py`：假数据和代码检查。
- `docs/2015M01_step2_merge_audit.md`：真实样本与特征表核对结果及限制；
- `docs/本周任务完成与限制说明.md`：本次完成内容、问题和后续条件。

仓库只提交代码、测试和说明文档。原始2015年样本/特征表、真实联调输出及 `rehearsal_output/` 均不入库；根目录 `.gitignore` 已忽略 `rehearsal_output/`。

## 数据位置与不入库说明

2015 年样本大表和Step2特征表未复制到仓库，也未上传 GitHub。本机审计所用样本主表为：

`D:\SCI\data\周逸凡的交付包\step1_2015_monthly\step1_2015_monthly\step1_sample_master_V3_GAUL_SETTLED_VECTOR_FIX12_20261021_2015_M1_1.csv`

Step2特征表为微信交付的 `Step2_2015M01_176_Main_NoRestore_V1.csv`。真实单月演练运行命令与结果限制见 `docs/2015M01_step2_merge_audit.md`。

其他成员运行时，请把命令中的路径替换为自己的实际位置。后续特征大表同样只通过命令行参数传入；大文件尤其是超过 100 MB 的文件不得直接提交到 GitHub。

## 1. 审计 2015 年样本表

```powershell
python code/module6_data_pipeline.py `
  --samples "D:\SCI\data\周逸凡的交付包\step1_2015_monthly\step1_2015_monthly\step1_sample_master_V3_GAUL_SETTLED_VECTOR_FIX12_20261021_2015_M1_1.csv" `
  --validate-samples-only
```

检查内容包括：

- `sample_id` 与 `cell_id + "_" + year_month` 是否一致；
- `sample_id` 是否唯一；
- `cell_id + year_month` 是否唯一；
- 标签是否只包含 0 和 1；
- 月份能否正确解析。

## 2. 合并未来特征表

默认使用 `cell_id + year_month` 精确一对一连接。特征表可以使用 `year_month`、`date`，或 `year` 与 `month` 表达月份。

```powershell
python code/module6_data_pipeline.py `
  --samples "样本表.csv" `
  --features "特征表.csv" `
  --output "本地输出\model_table.csv" `
  --audit-json "本地输出\merge_audit.json"
```

程序会拒绝重复键、未匹配记录、合并后行数变化，以及当月过火面积、当月过火比例、标签、抽样审计字段等可能提前暴露答案的列。若特征表含有其他不应入模的业务字段，应通过 `--feature-columns` 显式列出允许进入模型的列。

## 3. 先验概率校准

程序采用先验概率的 log-odds 修正。训练采样已锁定正负1:1，因此 `pi_sample=0.5`；`pi_real` 必须由独立自然发生率总体估计，不可从平衡训练样本、校准集或最终测试集直接计算：

`logit(p_real) = logit(p_model) + logit(pi_real) - logit(pi_sample)`

学姐给定的自然发生率总体口径为：中国陆地边境外侧、符合当前GAUL筛选条件的邻国一侧50–100 km缓冲区，EPSG:6933固定1 km等面积网格，按自然月/网格—月统计，火灾源MODIS MCD64A1 Collection 6.1。10 km排除与负样本随机抽样不用于自然发生率计算。正样本为QA有效过火面积且 `burned_fraction > 0`；可靠未烧为负样本；不完整观测且未检出为未知、单独统计。真实总体和统计期数据未提供前，不得写死正式 `pi_real`。

```powershell
python code/module6_prior_calibration.py `
  --input "本地预测.csv" `
  --output "本地输出\predictions_calibrated.csv" `
  --probability-column "probability_raw" `
  --sample-prevalence 0.5 `
  --real-prevalence 0.01
```

上面的 `0.01` 仅演示参数格式，不代表项目发生率；该命令也不得用于生成正式成绩。校准集和最终测试集需保留自然分布，不能人为平衡为1:1。

## 4. 年份划分

当前默认配置为训练集 2015—2018、验证集 2019—2021、测试集 2022—2024（锁定的 P1 口径）。程序不允许三个年份集合重叠，也不允许输入年份遗漏。

```powershell
python code/module6_year_split.py `
  --input "本地模型表.csv" `
  --output "本地输出\model_table_with_split.csv" `
  --train-years "2015-2018" `
  --validation-years "2019-2021" `
  --test-years "2022-2024"
```

## 5. 运行假数据测试

```powershell
python -m unittest discover -s tests -p "test_module6_weekly_pipeline.py" -v
```

测试仅检查数据契约、概率变换性质和年份划分逻辑，不生成正式模型成绩。

## 6. LightGBM端到端假数据演练

```powershell
python code/module6_rehearsal.py --output-dir "本地临时目录\module6_rehearsal"
```

输出文件名固定带有 `SYNTHETIC_REHEARSAL_ONLY` 标记；里面的 Brier 数字只用于确认完整管道可以执行，不能作为项目实验结果。演练覆盖四组模拟特征、合并、年份切分、LightGBM训练、先验校准和校准前后 Brier 计算。`SMOKE_ONLY_NOT_FORMAL_RESULTS` 标记也必须保留；真实单月联调结果不入库。

## 7. 真实数据到达后的步骤

收到周逸凡的2015年1月176条样本对应特征表后，先用第2节命令进行真实一对一合并和审计；只有键值完全匹配、无重复/漏失且审核通过，才开展真实小样本联调。4月（样本量最大月）的正式试跑应等特征数据与负责人审核、GEE配额确认后再运行；不得将模拟演练输出覆盖真实结果。

本次演练入口及预期接口见 `code/module6_rehearsal.py`：它使用固定随机种子生成的假数据贯通全流程。等待真实的4月特征表和审核通过后，应使用同一合并/泄漏检查接口接入，不应把假数据演练入口直接当作真实4月跑批脚本；当前仓库没有可用于真实4月试跑的特征表，因此尚未生成或运行真实4月结果。
