"""Non-formal, single-month real-data pipeline smoke test.

This deliberately uses a stratified random split because a Jan-2015-only table
cannot populate the locked P1 validation/test years. Never interpret its scores
as P1 or formal project results.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.model_selection import train_test_split
from sklearn.metrics import brier_score_loss

from module6_data_pipeline import merge_sample_features
from module6_prior_calibration import correct_prior_probability

SMOKE_PREDICTORS = [
    "elev_mean",
    "slope_mean",
    "tmean_mon_lag1",
    "ws_mean_mon_lag1",
    "p_sum_mon_lag1",
    "vpd_mean_mon_lag1",
    "evi_mean_lag1",
    "ndvi_mean_lag1",
]

def run_smoke(samples_path: Path, features_path: Path, output_path: Path, seed: int, demo_real_prevalence: float):
    samples = pd.read_csv(samples_path)
    features = pd.read_csv(features_path)
    merged, audit = merge_sample_features(samples, features, feature_columns=SMOKE_PREDICTORS)
    if merged["year_month"].nunique() != 1 or merged["year_month"].iat[0] != "2015-01":
        raise ValueError("This smoke-test entry point is scoped to the 2015-01 176-sample table.")
    if merged["y"].nunique() != 2:
        raise ValueError("Both label classes are required for the smoke test.")

    train, test = train_test_split(
        merged, test_size=0.20, random_state=seed, stratify=merged["y"]
    )
    model = lgb.LGBMClassifier(
        n_estimators=40, learning_rate=0.06, max_depth=3, num_leaves=7,
        min_child_samples=8, random_state=seed, n_jobs=1, verbosity=-1
    )
    model.fit(train[SMOKE_PREDICTORS], train["y"].astype(int))
    raw = model.predict_proba(test[SMOKE_PREDICTORS])[:, 1]
    sample_prevalence = float(train["y"].mean())
    corrected = correct_prior_probability(raw, sample_prevalence, demo_real_prevalence)
    output = {
        "status": "SMOKE_ONLY_NOT_FORMAL_RESULTS",
        "source_month": "2015-01",
        "split_method": "stratified random split within one month; NOT locked P1 split",
        "merge_audit": audit,
        "train_rows": int(len(train)),
        "test_rows": int(len(test)),
        "train_sample_prevalence": sample_prevalence,
        "demo_real_prevalence_parameter_not_project_assumption": float(demo_real_prevalence),
        "brier_raw_smoke_only": float(brier_score_loss(test["y"].astype(int), raw)),
        "brier_prior_corrected_smoke_only": float(brier_score_loss(test["y"].astype(int), corrected)),
        "warning": "Used only to verify merge/split/LightGBM/calibration/Brier code execution. Do not report as model performance.",
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(output, indent=2, ensure_ascii=False))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", required=True)
    parser.add_argument("--features", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--demo-real-prevalence", type=float, default=0.1, help="Smoke-only placeholder; not a project prevalence estimate.")
    args = parser.parse_args()
    if not 0 < args.demo_real_prevalence < 1:
        parser.error("--demo-real-prevalence must be between 0 and 1")
    run_smoke(Path(args.samples), Path(args.features), Path(args.output), args.seed, args.demo_real_prevalence)

if __name__ == "__main__":
    main()
