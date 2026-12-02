// Privacy (DESIGN.md §11): names and identifiers hidden from online models. Answers the `privacy`
// hooks with the map for a chat; finds names that aren't on the list (M13) with GLiNER in the Python
// worker or a local model.
import { broadcast } from "@myllama/kernel/events";
import type { Feature } from "../kernel/feature.ts";
import { ImageRedactor } from "@myllama/privacy/images";
import { DbRegistry } from "@myllama/privacy/masking";
import { DbFoundStore, modelDetector, NameFinder, pickDetectionModel, workerDetector, type Detector } from "@myllama/privacy/nameFinder";
import { mountPseudonymRoutes } from "../routes/pseudonymRoutes.ts";
import { privacyParts, Pseudonyms } from "@myllama/privacy/pseudonyms";

export function privacyFeature(): Feature {
  let pseudonyms: Pseudonyms;
  let nameDetectionError: string | null = null;
  let nameDetector: () => Promise<Detector | null>;
  return {
    id: "privacy",
    title: "Privacy masking",
    optional: true,
    init(k) {
      pseudonyms = new Pseudonyms(
        undefined,
        () => broadcast({ type: "pseudonyms_changed" }),
        new DbRegistry(k.store.db),
        new DbFoundStore(k.store.db),
        (conversationId) => broadcast({ type: "names_found", conversationId }),
      );
      pseudonyms.watch();
      // images: names blacked out by the worker's text recognition, or held back (M30)
      pseudonyms.redactor = new ImageRedactor({
        available: async () => {
          await k.worker.settled(10_000);
          return k.worker.redact;
        },
        words: (data) => k.worker.ocrWords(data),
        blackOut: (data, boxes) => k.worker.blackOut(data, boxes),
      });
      // GLiNER is installed and loaded in the worker only when chosen
      const extras = () => (k.settings.config.nameDetection.setting === "worker" ? ["ner"] : []);
      k.worker.addExtras(extras);
      nameDetector = async () => {
        const cfg = k.settings.config.nameDetection;
        if (cfg.setting === "off") return null;
        if (cfg.setting !== "model") {
          if (cfg.setting === "worker") await k.worker.settled(10_000);
          if (k.worker.ner) return workerDetector((text, labels, threshold) => k.worker.findNames(text, labels, threshold), cfg.places);
          if (cfg.setting === "worker") throw new Error(`GLiNER isn't running in the Python worker (${k.worker.status.detail ?? k.worker.status.state})`);
        }
        const m = pickDetectionModel(await k.providers.models(), (x) => k.providers.billingOf(x.provider) === "local", cfg.model);
        if (!m) {
          if (cfg.setting === "model" || cfg.model)
            throw new Error(cfg.model ? `the model ${cfg.model} isn't available locally` : "no local model (Ollama) to find names with");
          return null;
        }
        const provider = k.providers.get(m.provider)!;
        return modelDetector(m, (req, signal) => provider.chat(req, signal), cfg.places);
      };
      const finder = new NameFinder({
        detector: nameDetector,
        known: () => pseudonyms.knownNames(),
        add: (names, conversationId, engine) => pseudonyms.addFound(names, conversationId, engine),
        onError: (e) => {
          nameDetectionError = e;
        },
      });
      const apply = () => {
        const on = k.settings.config.nameDetection.setting !== "off";
        if (!!pseudonyms.finder === on) return;
        pseudonyms.finder = on ? finder : null;
        pseudonyms.invalidate();
      };
      apply();
      let extrasKey = extras().join(",");
      k.settings.on("change", () => {
        apply();
        // GLiNER chosen or dropped: restart the worker with or without it
        const next = extras().join(",");
        if (next !== extrasKey) {
          extrasKey = next;
          k.worker.restart();
        }
      });
    },
    hooks: (k) => ({
      privacy: ({ conv, providerId }) => {
        const parts = privacyParts(conv, conv.projectId && k.projects.exists(conv.projectId) ? k.projects.get(conv.projectId) : null);
        if ((!parts.names && !parts.mask) || k.providers.billingOf(providerId) === "local") return null;
        const map = pseudonyms.nameMap(parts);
        return map.size || map.detects ? map.scoped(conv.id ?? null) : null;
      },
      privacy_parts: ({ parts, conversationId }) => {
        const map = pseudonyms.nameMap(parts);
        return map.size || map.detects ? map.scoped(conversationId) : null;
      },
    }),
    routes: (app, k) => {
      const detection = async () => {
        const setting = k.settings.config.nameDetection.setting;
        let det: Detector | null = null;
        let error = nameDetectionError;
        try {
          det = await nameDetector();
        } catch (err) {
          error = (err as Error).message;
        }
        const detail =
          setting === "off"
            ? "Off: only names on the list are masked."
            : det?.engine === "worker"
              ? `${k.worker.status.capabilities?.ner ?? "GLiNER"} in the Python worker.`
              : det?.engine === "model"
                ? `${det.model?.replace(/^[^:]+:/, "")}, a local model on this computer.`
                : setting === "worker" && k.worker.status.state === "starting"
                  ? "The Python worker is starting (the first start with GLiNER installs it; this takes a few minutes)."
                  : "No engine available: only names on the list are masked.";
        return NameFinder.status(setting, det, detail, error);
      };
      mountPseudonymRoutes(app, {
        pseudonyms,
        store: k.store,
        providers: k.providers,
        uploads: k.uploads,
        defaultModel: () => k.settings.config.defaultModel ?? null,
        detection,
      });
    },
  };
}
