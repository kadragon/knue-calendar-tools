import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig(({ mode }) => {
  const staging = mode === "staging";
  const name = staging ? "knue-event-harvester-staging" : "knue-event-harvester";

  return {
    worker: {
      name,
      entrypoint: "src/worker.ts",
      compatibilityDate: "2026-11-22",
      compatibilityFlags: ["nodejs_compat"],
      workersDev: staging,
      previewUrls: false,
      observability: { enabled: true },
      triggers: staging ? [] : [triggers.scheduled({ schedule: "*/15 * * * *" })],
      env: {
        HARVEST_STATE: bindings.durableObject({ worker: name, exportName: "HarvestState" }),
      },
      // The existing v1 migration created this SQLite-backed namespace in each Worker.
      exports: {
        HarvestState: exports.durableObject({ storage: "sqlite" }),
      },
    },
  };
});
