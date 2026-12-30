import { Resampler } from "./runtime/audio.js";
import { createEngine as createResearchEngine } from "./runtime/session.js";
import { DEFAULTS } from "./defaults.js";
import { SessionEndedError } from "./errors.js";
import { uuid } from "./util.js";
import { SDK_VERSION } from "./version.js";
/** Internal: the hooks `listen()` and the Tilawa instance use. */
export const internals = new WeakMap();
export function resolvePolicy(p = {}, frameMs) {
    return {
        countSelfCorrections: p.countSelfCorrections ?? DEFAULTS.policy.countSelfCorrections,
        confirm: p.confirm ? { ...p.confirm } : { ...DEFAULTS.policy.confirm },
        minConfidence: p.minConfidence ?? DEFAULTS.policy.minConfidence,
        evidenceMs: p.evidenceMs ?? frameMs,
    };
}
export function createEngine(options) {
    return createQueuedEngine(options, createAudioQueue());
}
/** Internal: run one audio or model operation at a time in this runtime. */
export function createAudioQueue() {
    const audioJobs = [];
    let drainingAudio = false;
    return (work) => new Promise((resolve, reject) => {
        audioJobs.push(async () => {
            try {
                resolve(await work());
            }
            catch (e) {
                reject(e);
            }
        });
        if (drainingAudio)
            return;
        drainingAudio = true;
        void (async () => {
            while (audioJobs.length)
                await audioJobs.shift()();
            drainingAudio = false;
        })();
    });
}
/** Internal: platforms can share a queue when multiple engines use the same runtime. */
export function createQueuedEngine(options, runAudio) {
    const inner = createResearchEngine(options);
    const { model } = options;
    const info = options.info ?? {};
    const backend = info.backend ?? model.backend.name;
    const modelSha256 = info.modelSha256 ?? model.manifest.sha256;
    let caps = null;
    const capsOf = (s) => (caps ??= {
        ...s.capabilities,
        sdkVersion: SDK_VERSION,
        ...(info.modelRelease && { modelRelease: info.modelRelease }),
        ...(modelSha256 && { modelSha256 }),
        ...(info.tier && { tier: info.tier }),
        ...(backend && { backend }),
    });
    const frameMs = model.manifest.frameMs;
    const rate = model.manifest.sampleRate;
    const engine = {
        get capabilities() {
            return caps ?? capsOf(inner.startFreeRecitation());
        },
        startMemorization(passage, policy) {
            const s = inner.startMemorization(passage, policy);
            const p = s.passage;
            const declared = {
                surah: p.from.surah,
                fromAyah: p.from.ayah,
                ...(p.to.surah !== p.from.surah ? { toSurah: p.to.surah } : {}),
                toAyah: p.to.ayah,
                from: p.from,
                to: p.to,
            };
            return wrap(s, declared, resolvePolicy(policy, frameMs), capsOf(s), rate, runAudio);
        },
        startFreeRecitation(policy) {
            const s = inner.startFreeRecitation(policy);
            return wrap(s, null, resolvePolicy(policy, frameMs), capsOf(s), rate, runAudio);
        },
    };
    return engine;
}
/** Rethrown outside the engine loop, so one failing subscriber can't stop the others or the session. */
const raise = (e) => queueMicrotask(() => {
    throw e;
});
function wrap(research, passage, policy, capabilities, rate, runAudio) {
    let inner = research;
    let state = "active";
    let failed = false;
    let vad = false;
    let startedAt = null;
    /** Samples at `rate` delivered to the listener. */
    let delivered = 0;
    const subscribers = new Set();
    const taps = new Set();
    const closers = [];
    const jobs = [];
    let running = false;
    let scheduled = false;
    const idlers = [];
    let ending = null;
    let onFail = () => { };
    // The research session calls a new subscriber with its capabilities at once; ours get the V1 ones instead.
    let attached = false;
    research.subscribe((e) => {
        if (!attached)
            return;
        for (const s of [...subscribers]) {
            try {
                s(e);
            }
            catch (err) {
                raise(err);
            }
        }
    });
    attached = true;
    // The listener resamples anything not at the model rate with its own Resampler; the tap mirrors it exactly
    // (same class, same input, the same swap on a rate change, the same flush at end) on a second instance.
    let resampler = null;
    const tapIn = (samples, sampleRate) => {
        let pcm = samples;
        if (sampleRate !== rate) {
            if (!resampler || resampler.from !== sampleRate)
                resampler = new Resampler(sampleRate, rate);
            pcm = resampler.push(samples);
        }
        deliver(pcm);
    };
    const deliver = (pcm) => {
        const startMs = (delivered * 1000) / rate;
        delivered += pcm.length;
        if (!taps.size || !pcm.length)
            return;
        const copy = Float32Array.from(pcm);
        for (const t of [...taps]) {
            try {
                t(copy, startMs);
            }
            catch (err) {
                raise(err);
            }
        }
    };
    const close = () => {
        for (const f of closers.splice(0))
            f();
    };
    const pump = () => {
        if (running || scheduled || !jobs.length)
            return;
        scheduled = true;
        void runAudio(async () => {
            scheduled = false;
            // Keep waiting jobs in their session so disposal can still reject them.
            const job = jobs.shift();
            if (!job)
                return;
            running = true;
            try {
                job.resolve(await job.run());
            }
            catch (e) {
                job.reject(e);
            }
            running = false;
            if (jobs.length)
                pump();
            else
                for (const f of idlers.splice(0))
                    f();
        });
    };
    const enqueue = (run) => new Promise((resolve, reject) => {
        jobs.push({ run, resolve, reject });
        pump();
    });
    const ended = (why) => new SessionEndedError(why);
    const session = {
        id: uuid(),
        mode: research.mode,
        passage,
        policy: Object.freeze(policy),
        capabilities,
        get state() {
            return state;
        },
        get startedAt() {
            return startedAt;
        },
        get vad() {
            return vad;
        },
        now: () => (delivered * 1000) / rate,
        subscribe(fn) {
            if (state === "disposed")
                return () => { };
            subscribers.add(fn);
            fn(capabilities);
            return () => void subscribers.delete(fn);
        },
        onAudio(fn) {
            if (state === "disposed")
                return () => { };
            taps.add(fn);
            return () => void taps.delete(fn);
        },
        pushAudio(samples, sampleRate) {
            if (state !== "active")
                return Promise.reject(ended(`pushAudio after the session ${state === "disposed" ? "was disposed" : "ended"}`));
            if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
                return Promise.reject(new RangeError(`sampleRate must be a finite number above 0, got ${sampleRate}`));
            }
            if (startedAt === null && samples.length)
                startedAt = new Date().toISOString();
            return enqueue(async () => {
                const active = inner;
                if (failed || !active)
                    throw ended("The session ended after an earlier inference failure");
                tapIn(samples, sampleRate);
                try {
                    return await active.pushAudio(samples, sampleRate);
                }
                catch (e) {
                    failed = true;
                    if (state !== "disposed")
                        state = "ended";
                    onFail(e);
                    close();
                    throw e;
                }
            });
        },
        end() {
            if (ending)
                return ending;
            if (state === "disposed")
                return Promise.reject(ended("end() after the session was disposed"));
            if (state === "ended")
                return (ending = Promise.resolve([]));
            state = "ending";
            ending = enqueue(async () => {
                const active = inner;
                if (failed || !active)
                    return [];
                // The listener flushes its resampler's tail into the model at end; so does the tap.
                if (resampler)
                    deliver(resampler.flush());
                try {
                    return await active.end();
                }
                catch (e) {
                    onFail(e);
                    throw e;
                }
            });
            ending.then(() => {
                if (state !== "disposed")
                    state = "ended";
                close();
            }, () => {
                if (state !== "disposed")
                    state = "ended";
                close();
            });
            return ending;
        },
        dispose() {
            if (state === "disposed")
                return;
            state = "disposed";
            subscribers.clear();
            taps.clear();
            for (const job of jobs.splice(0))
                job.reject(ended("The session was disposed"));
            if (!running)
                for (const f of idlers.splice(0))
                    f();
            inner = null;
            close();
        },
        pushEvidence(e) {
            if (state !== "active" || !inner)
                throw ended("pushEvidence after the session ended");
            return inner.pushEvidence(e);
        },
        endEvidence() {
            if (state !== "active" || !inner)
                throw ended("endEvidence after the session ended");
            const events = inner.endEvidence();
            state = "ended";
            ending = Promise.resolve(events);
            close();
            return events;
        },
        idle: () => (running || jobs.length ? new Promise((r) => void idlers.push(r)) : Promise.resolve()),
        onEnded(fn) {
            if (state === "ended" || state === "disposed") {
                fn();
                return () => { };
            }
            let on = true;
            closers.push(() => on && fn());
            return () => void (on = false);
        },
        mistakes: () => inner?.mistakes() ?? [],
        evidence: () => inner?.evidence() ?? [],
    };
    internals.set(session, {
        setVad: (on) => void (vad = on),
        onClose: (fn) => (state === "ended" || state === "disposed" ? fn() : void closers.push(fn)),
        onFail: (fn) => void (onFail = fn),
    });
    return session;
}
