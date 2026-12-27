export const HOLIDAYS = [
	"개천절",
	"추석",
	"설날",
	"한글날",
	"성탄절",
	"신정",
	"어린이날",
	"부처님",
	"선거일",
	"광복절",
	"현충일",
	"근로자의",
];

export const CALENDAR_CONFIG = {
	name: "한국교원대학교 학사 일정",
	prodId: "-//Github@kadragon//knue-ics-calendar//KO",
	timezone: "Asia/Seoul",
	url: "https://github.com/kadragon/knue-calendar-tools",
} as const;

export const REQUEST_CONFIG = {
	userAgent: "KNUE-ICS-Calendar/1.0.0",
	timeoutMs: 10_000,
} as const;

export const CACHE_CONFIG = {
	maxAge: 60 * 60 * 24, // 1 day (HTTP cache)
	kvTtl: 60 * 60 * 24, // 1 day (KV TTL for on-demand generation)
} as const;

export const CACHE_KEY = "https://knue-ics-cache/events.ics";

export const PARSER_CONFIG = {
	excludedTableSelector: ".knue_calendar",
	// Events overlapping March of the requested year, so it can start with the February before
	monthTableSelector: ".more_month",
	// Present on every calendar page, with no rows for a year that has no events yet
	yearTableSelector: "table.more_year",
} as const;
