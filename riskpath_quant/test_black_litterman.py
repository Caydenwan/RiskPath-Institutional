import numpy as np
import pytest

from estimation import black_litterman


def sample(n, means, vols, seed=0):
    rng = np.random.default_rng(seed)
    x = rng.normal(np.asarray(means) / 12, np.asarray(vols) / np.sqrt(12), size=(n, len(means)))
    x[:, 0] = means[0] / 12            # cash: constant return
    return x


MEANS = [0.03, 0.05, 0.15]
VOLS = [0.0, 0.06, 0.18]
COV = np.diag(np.square(VOLS)) + np.eye(3) * 1e-8
REF = np.array([0.0, 0.4, 0.6])


def prior_total(cash_rate):
    pi = 2.5 * COV @ REF
    return cash_rate + pi - pi[0]


def test_cash_earns_recent_cash_rate():
    mu = black_litterman(sample(240, MEANS, VOLS), COV, REF)
    assert mu[0] == pytest.approx(0.03)


def test_short_sample_stays_close_to_equilibrium_prior():
    x = sample(24, MEANS, VOLS)
    mu = black_litterman(x, COV, REF)
    prior = prior_total(0.03)
    hist = 12 * x.mean(axis=0)
    # The equity view (15%) is far from the prior; with 2 years of data it should barely move it.
    assert abs(mu[2] - prior[2]) < 0.35 * abs(hist[2] - prior[2])


def test_long_sample_moves_toward_historical_means():
    prior = prior_total(0.03)
    for n, max_share_of_gap in [(36, 0.75), (3000, 0.15)]:
        x = sample(n, MEANS, VOLS, seed=1)
        hist = 12 * x.mean(axis=0)
        mu = black_litterman(x, COV, REF)
        # Remaining distance to the historical mean, as a share of the prior-to-history gap.
        share = abs(mu[2] - hist[2]) / abs(hist[2] - prior[2])
        assert share < max_share_of_gap if n == 3000 else share > max_share_of_gap


def test_posterior_is_between_prior_and_views_for_uncorrelated_assets():
    x = sample(120, MEANS, VOLS, seed=2)
    mu = black_litterman(x, COV, REF)
    prior = prior_total(0.03)
    hist = 12 * x.mean(axis=0)
    for i in (1, 2):
        lo, hi = sorted([prior[i], hist[i] - hist[0] + 0.03])
        assert lo - 1e-9 <= mu[i] <= hi + 1e-9


def test_rejects_bad_inputs():
    with pytest.raises(ValueError):
        black_litterman(sample(6, MEANS, VOLS), COV, REF)
    with pytest.raises(ValueError):
        black_litterman(sample(60, MEANS, VOLS), COV, np.array([0.5, 0.5, 0.5]))
