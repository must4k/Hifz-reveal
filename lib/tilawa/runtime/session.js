import { EVENT_SCHEMA_VERSION } from "../engine/index.js";
import { capabilities } from "./capabilities.js";
import { createV6Session } from "./v6-session.js";
export function createEngine(options) {
    const { reference: index, phrases, model } = options;
    const streamManifest = model.v6Stream?.manifest ?? model.manifest;
    const verifier = model.verifier ?? model.v6Stream?.verifier;
    const gate = model.gate ?? model.v6Stream?.gate;
    const shift10ms = model.shift10ms ?? model.v6Stream?.shift10ms;
    if (streamManifest.schema !== 3) {
        throw new Error(`Unsupported model manifest schema ${String(streamManifest.schema)}: Tilawa v6 requires schema 3`);
    }
    if (streamManifest.inventory !== index.inventoryId) {
        throw new Error(`Model inventory ${streamManifest.inventory} does not match reference ${index.inventoryId}`);
    }
    if (streamManifest.tokens.length !== streamManifest.vocabSize - 1) {
        throw new Error(`Model token length ${streamManifest.tokens.length} does not match vocabSize - 1 (${streamManifest.vocabSize - 1})`);
    }
    const expectedTokens = [...index.tokens].join("");
    if (streamManifest.tokens !== expectedTokens) {
        throw new Error(`Model token ordering does not match reference ${index.inventoryId}`);
    }
    if (verifier) {
        if (verifier.manifest.inventory !== index.inventoryId || verifier.manifest.vocabSize !== streamManifest.vocabSize) {
            throw new Error(`Verifier inventory ${verifier.manifest.inventory}/${verifier.manifest.vocabSize} does not match stream ${streamManifest.inventory}/${streamManifest.vocabSize}`);
        }
        if (verifier.manifest.tokens !== expectedTokens) {
            throw new Error(`Verifier token ordering does not match reference ${index.inventoryId}`);
        }
    }
    if (options.requireVerifier) {
        if (!verifier)
            throw new Error("Tilawa v6 requires a loaded acoustic verifier");
        if (!gate)
            throw new Error("Tilawa v6 requires a calibrated confirmation gate");
    }
    const caps = {
        type: "capabilities",
        v: EVENT_SCHEMA_VERSION,
        modelVersion: streamManifest.id,
        referenceVersion: index.version,
        ...capabilities(model.supported),
    };
    function declare(p) {
        const legacy = "surah" in p;
        const { from, to } = legacy ? {
            from: { surah: p.surah, ayah: p.fromAyah },
            to: { surah: p.surah, ayah: p.toAyah },
        } : p;
        if (!from || !to)
            throw new RangeError("A memorization range needs both ayah endpoints");
        const words = (ayah) => index.words.filter((w) => w.surah === ayah.surah && w.ayah === ayah.ayah && w.end > w.start);
        const first = words(from)[0];
        const last = words(to).at(-1);
        if (!first || !last || to.surah < from.surah || (to.surah === from.surah && to.ayah < from.ayah)) {
            const label = legacy ? `${p.surah}:${p.fromAyah}-${p.toAyah}` : `${from.surah}:${from.ayah}-${to.surah}:${to.ayah}`;
            throw new RangeError(`No passage ${label}`);
        }
        const ref = (w) => ({ surah: w.surah, ayah: w.ayah, word: w.word });
        return { from: ref(first), to: ref(last) };
    }
    function start(mode, passage, policy = {}) {
        return createV6Session({
            index,
            phrases,
            model,
            streamManifest,
            verifier,
            gate,
            shift10ms,
            mode,
            passage,
            policy,
            capabilities: caps,
            recordEvidence: options.recordEvidence,
        });
    }
    return {
        startMemorization(passage, policy) {
            return start("memorization", declare(passage), policy);
        },
        startFreeRecitation(policy) {
            return start("free", null, policy);
        },
    };
}
