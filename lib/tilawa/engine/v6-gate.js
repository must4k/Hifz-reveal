/**
 * Tilawa v6 Calibrated Confirmation Gate (`V6-010`).
 *
 * Independently designed from first principles:
 * - Neyman-Pearson (1933) / Platt (1999) L2-regularized logistic calibration over
 *   multi-signal acoustic & prosodic features fitted on contributor-disjoint calibration splits.
 * - Single unified per-occurrence decision: `confirmed` | `uncertain` | `pass`.
 * - Physical `signalQuality` comes strictly from channel/SNR/clipping quality, NEVER text agreement.
 */
const sigmoid = (x) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)));
/** Default uncalibrated priors (overridden by `tools/v6_calibrate_gate.py` on disjoint calibration splits). */
export function defaultV6GateConfig() {
    const memBase = {
        bias: -4.2,
        wVerifierLlr: 0.42,
        wStreamLlr: 0.18,
        wHoldDurationDeficit: 0.0,
        wHoldAbsence: 0.0,
        wVadRecitation: 0.35,
        wVadNonSpeech: -2.2,
        wSignalQuality: 1.4,
        wVerifierEditRatio: 2.0,
        wDeclaredBonus: 0.35,
        confirmThreshold: 0.72,
        uncertainThreshold: 0.35,
        minSignalQuality: 0.25,
    };
    const phoneBase = {
        bias: -4.5,
        wVerifierLlr: 0.55,
        wStreamLlr: 0.08,
        wHoldDurationDeficit: 0.0,
        wHoldAbsence: 0.0,
        wVadRecitation: 0.4,
        wVadNonSpeech: -2.5,
        wSignalQuality: 1.5,
        wVerifierEditRatio: 1.2,
        wDeclaredBonus: 0.25,
        confirmThreshold: 0.78,
        uncertainThreshold: 0.40,
        minSignalQuality: 0.30,
    };
    const holdBase = {
        bias: -3.8,
        wVerifierLlr: 0.15,
        wStreamLlr: 0.05,
        wHoldDurationDeficit: 2.6,
        wHoldAbsence: 3.2,
        wVadRecitation: 0.3,
        wVadNonSpeech: -2.5,
        wSignalQuality: 1.4,
        wVerifierEditRatio: 0.0,
        wDeclaredBonus: 0.2,
        confirmThreshold: 0.80,
        uncertainThreshold: 0.42,
        minSignalQuality: 0.32,
    };
    return {
        schema: "tilawa.v6.gate/1",
        classes: {
            wrong_word: { ...memBase },
            omitted_word: { ...memBase, wVadRecitation: -0.45, bias: -3.6 },
            added_word: { ...memBase, wVadRecitation: 1.2, bias: -4.6 },
            skipped_passage: { ...memBase, bias: -3.4 },
            makharij: { ...phoneBase },
            short_vowel: { ...phoneBase, bias: -4.3 },
            long_vowel: { ...phoneBase, bias: -4.3 },
            tafkheem: { ...phoneBase, bias: -4.1 },
            qalqalah: { ...phoneBase, bias: -4.1 },
            shadda: { ...holdBase },
            ghunna: { ...holdBase },
            madd_natural: { ...holdBase, wHoldDurationDeficit: 3.4, wHoldAbsence: 1.8 },
        },
    };
}
/** Evaluate calibrated logistic gate for one candidate site. */
export function evaluateV6Gate(errorClass, f, cfg = defaultV6GateConfig()) {
    const p = cfg.classes[errorClass];
    const deficit = Math.max(0, 1 - f.holdDurationRatio);
    const absence = Math.max(0, Math.min(1, 1 - f.holdPeakProb));
    const llrCap = p.maxVerifierLlr ?? 30;
    const llr = Math.max(-20, Math.min(llrCap, f.verifierLlr));
    const er = Math.max(0, Math.min(2, f.verifierEditRatio));
    const errFit = Math.max(0, Math.min(2, f.errorHypEditRatio ?? 0));
    const flankFit = Math.max(0, Math.min(1, f.flankFitRatio ?? 1));
    const llrPerPh = Math.max(-10, Math.min(15, f.llrPerPhoneme ?? 0));
    const logit = p.bias +
        p.wVerifierLlr * llr +
        p.wStreamLlr * f.streamLlr +
        p.wHoldDurationDeficit * deficit +
        p.wHoldAbsence * absence +
        p.wVadRecitation * f.vadRecitationProb +
        p.wVadNonSpeech * f.vadNonSpeechProb +
        p.wSignalQuality * f.signalQuality +
        p.wVerifierEditRatio * er +
        (f.declaredMode ? p.wDeclaredBonus : 0) +
        (p.wErrorHypEditRatio ?? 0) * errFit +
        (p.wFlankFitRatio ?? 0) * flankFit +
        (p.wLlrPerPhoneme ?? 0) * llrPerPh;
    const probability = sigmoid(logit);
    if (probability >= p.confirmThreshold) {
        if (f.signalQuality < p.minSignalQuality) {
            return { state: "uncertain", probability, logit, reason: "low_signal_quality" };
        }
        return { state: "confirmed", probability, logit, reason: "confirmed" };
    }
    if (probability >= p.uncertainThreshold) {
        return { state: "uncertain", probability, logit, reason: "below_confirm_threshold" };
    }
    return { state: "pass", probability, logit, reason: "pass" };
}
