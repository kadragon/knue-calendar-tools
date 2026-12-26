import { cloudflare } from "@cloudflare/vite-plugin";
import { bindings } from "cf/config";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  server: { port: 8787 },
  plugins: [
    cloudflare({
      // Local .dev.vars only supplies declared keys. Keep optional settings and
      // the temporary import token out of the deployed secret requirements.
      config(config) {
        if (command !== "serve" || !config.worker) return config;
        return {
          ...config,
          worker: {
            ...config.worker,
            env: {
              ...config.worker.env,
              AI_GATEWAY_URL: bindings.secret(),
              AI_GATEWAY_TOKEN: bindings.secret(),
              OPENAI_MODEL: bindings.secret(),
              GOOGLE_CALENDAR_ID: bindings.secret(),
              GOOGLE_SERVICE_ACCOUNT_JSON: bindings.secret(),
              TELEGRAM_BOT_TOKEN: bindings.secret(),
              TELEGRAM_USER_ID: bindings.secret(),
              STATE_IMPORT_TOKEN: bindings.secret(),
              SIMILARITY_THRESHOLD: bindings.secret(),
              LOOKBACK_DAYS: bindings.secret(),
            },
          },
        };
      },
    }),
  ],
}));
