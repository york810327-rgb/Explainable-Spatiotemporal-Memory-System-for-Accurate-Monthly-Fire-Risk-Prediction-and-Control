"""Prior-probability correction for balanced training samples.

The input probability is learned from a sampled training distribution (locked at
1:1 positive:negative for this project). ``real_prevalence`` must come from an
independent natural grid-month population, never from the balanced training,
calibration, or final test sample. This correction assumes prior-probability
shift: class-conditional predictor distributions are otherwise comparable.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd


def _check_prior(value: float, name: str) -> float:
    value = float(value)
    if not 0.0 < value < 1.0:
        raise ValueError(f"{name} must be strictly between 0 and 1.")
    return value


def prevalence_from_negative_ratio(negative_per_positive: float) -> float:
    """Return the positive prevalence implied by a negative:positive ratio."""
    ratio = float(negative_per_positive)
    if ratio <= 0:
        raise ValueError("negative_per_positive must be greater than zero.")
    return 1.0 / (1.0 + ratio)


def correct_prior_probability(
    model_probability,
    sample_prevalence: float,
    real_prevalence: float,
    epsilon: float = 1e-12,
):
    """Convert training-sample probabilities to an independent natural prior.

    Formula:
        logit(p_real) = logit(p_model)
                        + logit(independent_natural_prevalence)
                        - logit(sample_prevalence)

    Project usage: ``sample_prevalence=0.5`` for 1:1 training sampling. The
    independent natural prevalence must be estimated from eligible grid-months
    with positive/ reliable-negative labels; incomplete non-detections remain
    unknown and must be reported separately. Do not estimate it from this
    balanced sample or from the calibration/final-test outcomes.
    """
    sample_prevalence = _check_prior(sample_prevalence, "sample_prevalence")
    real_prevalence = _check_prior(real_prevalence, "real_prevalence")
    if not 0.0 < epsilon < 0.5:
        raise ValueError("epsilon must be between 0 and 0.5.")

    values = np.asarray(model_probability, dtype=float)
    if np.isnan(values).any() or ((values < 0) | (values > 1)).any():
        raise ValueError("model_probability must contain values between 0 and 1.")
    clipped = np.clip(values, epsilon, 1.0 - epsilon)
    logit_model = np.log(clipped / (1.0 - clipped))
    prior_shift = np.log(real_prevalence / (1.0 - real_prevalence)) - np.log(
        sample_prevalence / (1.0 - sample_prevalence)
    )
    corrected = 1.0 / (1.0 + np.exp(-(logit_model + prior_shift)))
    if np.isscalar(model_probability):
        return float(corrected)
    return corrected


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="Input CSV")
    parser.add_argument("--output", required=True, help="Output CSV")
    parser.add_argument("--probability-column", required=True)
    parser.add_argument("--sample-prevalence", required=True, type=float)
    parser.add_argument("--real-prevalence", required=True, type=float)
    parser.add_argument(
        "--output-column", default="probability_calibrated_prior", help="New column name"
    )
    args = parser.parse_args()

    frame = pd.read_csv(args.input)
    if args.probability_column not in frame.columns:
        raise KeyError(f"Missing probability column {args.probability_column!r}.")
    frame[args.output_column] = correct_prior_probability(
        frame[args.probability_column].to_numpy(),
        args.sample_prevalence,
        args.real_prevalence,
    )
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(output, index=False)
    print(f"Wrote {len(frame)} rows to {output}")


if __name__ == "__main__":
    main()
