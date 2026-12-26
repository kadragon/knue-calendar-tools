import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "knue-ics-calendar",
		compatibilityDate: "2024-07-20",
		entrypoint: "src/index.ts",
		placement: {
			mode: "smart",
		},
		observability: {
			logs: {
				enabled: true,
				headSamplingRate: 1,
				invocationLogs: true,
			},
		},
		env: {
			KNUE_CAL_KV: bindings.kv({
				id: "1c76e5f4218341d495b39b38c9a7f0f8",
			}),
		},
	},
});
