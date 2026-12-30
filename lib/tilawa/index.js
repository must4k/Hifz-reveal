/**
 * `@tilawa/core` 3.0: runtime-neutral Tilawa v6 engine. Platform entries (`/web`, `/node`, `/react-native`) add `createTilawa`.
 * Curated: everything public is named here; the vendored research modules stay internal.
 */
// Engine and sessions
export { createEngine } from "./session.js";
// Events (schema v1)
export { EVENT_SCHEMA_VERSION } from "./engine/index.js";
export { ALL_CLASSES, MEMORIZATION_CLASSES } from "./runtime/capabilities.js";
export { ayahsRecited } from "./recited.js";
// Reference
export { loadReferenceIndex, pageRange } from "./engine/index.js";
// v6 Gate & Models
export { defaultV6GateConfig, evaluateV6Gate } from "./engine/index.js";
export { withBase } from "./runtime/registry.js";
export { MODEL_REGISTRY } from "./registry.js";
export { MODEL_BUDGET_BYTES, fetchModel, fetchV6Verifier, memoryStorage, modelKey, verifierKey } from "./runtime/models.js";
export { createV6StreamListener } from "./runtime/v6-listener.js";
export { createV6Verifier } from "./runtime/v6-verifier.js";
export { ortBackend } from "./runtime/ort.js";
// Defaults, version, errors
export { DEFAULTS, REFERENCE, REFERENCES } from "./defaults.js";
export { SDK_VERSION } from "./version.js";
export { MicrophoneError, ModelBudgetError, ModelIntegrityError, SessionEndedError, TilawaLoadError } from "./errors.js";
