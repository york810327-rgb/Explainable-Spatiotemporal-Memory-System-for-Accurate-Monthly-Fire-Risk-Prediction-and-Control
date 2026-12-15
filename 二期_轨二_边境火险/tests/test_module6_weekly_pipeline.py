from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd


REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "code"))

from module6_data_pipeline import DataContractError, merge_sample_features, validate_sample_table
from module6_prior_calibration import correct_prior_probability, prevalence_from_negative_ratio
from module6_year_split import assign_year_splits, parse_year_spec


class MergeAndAuditTests(unittest.TestCase):
    def setUp(self):
        self.samples = pd.DataFrame(
            {
                "sample_id": ["cell_a_2015-01", "cell_b_2015-01"],
                "cell_id": ["cell_a", "cell_b"],
                "year_month": ["2015-01", "2015-01"],
                "y": [1, 0],
            }
        )
        self.features = pd.DataFrame(
            {
                "cell_id": ["cell_a", "cell_b"],
                "year": [2015, 2015],
                "month": [1, 1],
                "temperature_lag1": [12.0, 13.0],
                "vegetation_lag1": [0.4, 0.5],
            }
        )

    def test_exact_merge_preserves_rows(self):
        merged, audit = merge_sample_features(self.samples, self.features)
        self.assertEqual(len(merged), 2)
        self.assertTrue(audit["row_count_preserved"])
        self.assertEqual(audit["sample_rows_without_features"], 0)
        self.assertEqual(audit["feature_rows_without_samples"], 0)

    def test_duplicate_feature_key_is_rejected(self):
        duplicated = pd.concat([self.features, self.features.iloc[[0]]], ignore_index=True)
        with self.assertRaises(DataContractError):
            merge_sample_features(self.samples, duplicated)

    def test_unmatched_key_is_rejected(self):
        unmatched = self.features.copy()
        unmatched.loc[1, "cell_id"] = "cell_c"
        with self.assertRaises(DataContractError):
            merge_sample_features(self.samples, unmatched)

    def test_sample_id_mismatch_is_rejected(self):
        bad = self.samples.copy()
        bad.loc[0, "sample_id"] = "wrong"
        with self.assertRaises(DataContractError):
            validate_sample_table(bad)

    def test_current_month_label_leakage_is_rejected(self):
        leaking = self.features.assign(burned_area_m2=[100.0, 0.0])
        with self.assertRaises(DataContractError):
            merge_sample_features(self.samples, leaking)


class PriorCorrectionTests(unittest.TestCase):
    def test_same_prior_is_identity(self):
        probabilities = np.array([0.1, 0.5, 0.9])
        corrected = correct_prior_probability(probabilities, 0.5, 0.5)
        np.testing.assert_allclose(corrected, probabilities)

    def test_lower_real_prevalence_lowers_probability_and_keeps_order(self):
        probabilities = np.array([0.2, 0.5, 0.8])
        corrected = correct_prior_probability(probabilities, 0.5, 0.1)
        self.assertTrue(np.all(corrected < probabilities))
        self.assertTrue(np.all(np.diff(corrected) > 0))

    def test_negative_ratio_conversion(self):
        self.assertAlmostEqual(prevalence_from_negative_ratio(1.0), 0.5)
        self.assertAlmostEqual(prevalence_from_negative_ratio(2.0), 1.0 / 3.0)

    def test_invalid_prior_is_rejected(self):
        with self.assertRaises(ValueError):
            correct_prior_probability([0.5], 1.0, 0.1)


class YearSplitTests(unittest.TestCase):
    def test_default_assignment(self):
        frame = pd.DataFrame({"year": list(range(2015, 2025)), "value": range(10)})
        result, audit = assign_year_splits(frame)
        self.assertEqual(result.loc[result["year"] == 2021, "split_role"].iat[0], "train")
        self.assertEqual(result.loc[result["year"] == 2022, "split_role"].iat[0], "validation")
        self.assertEqual(result.loc[result["year"] == 2024, "split_role"].iat[0], "test")
        self.assertTrue(audit["row_count_preserved"])

    def test_overlapping_years_are_rejected(self):
        frame = pd.DataFrame({"year": [2015, 2016, 2017]})
        with self.assertRaises(ValueError):
            assign_year_splits(frame, [2015], [2015, 2016], [2017])

    def test_uncovered_year_is_rejected(self):
        frame = pd.DataFrame({"year": [2015, 2016, 2017, 2018]})
        with self.assertRaises(ValueError):
            assign_year_splits(frame, [2015], [2016], [2017])

    def test_year_spec_parser(self):
        self.assertEqual(parse_year_spec("2015-2017,2020"), (2015, 2016, 2017, 2020))


if __name__ == "__main__":
    unittest.main()
