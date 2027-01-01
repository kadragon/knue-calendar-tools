import { parse } from "parse5";
import { HOLIDAYS, PARSER_CONFIG, REQUEST_CONFIG } from "./constants";
import type { Event } from "./types";
import { findAll, hasClass, textContent } from "./utils/html";
import { log } from "./utils/logger";

/**
 * 날짜 텍스트를 파싱하여 ISO 형식의 날짜 문자열로 변환합니다.
 * @param {string} dateText - 날짜 텍스트 ('MM.DD' 형식).
 * @param {number} currentYear - 현재 연도.
 * @returns {string | null} ISO 형식의 날짜 문자열 ('YYYY-MM-DD') 또는 파싱 실패 시 null.
 */
const parseDate = (dateText: string, currentYear: number): string | null => {
	const dateParts = dateText.match(/\d{1,2}/g);
	if (!dateParts || dateParts.length < 2) return null;
	const [month, day] = dateParts.map((num) => num.padStart(2, "0"));
	const year = Number(currentYear) + (Number(month) >= 3 ? 0 : 1);
	return `${year}-${month}-${day}`;
};

// Apply the academic year adjustment before checking leap days and other dates.
const toCalendarDate = (iso: string): Date | null => {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso
		? null
		: date;
};

const toEndDate = (iso: string): Date | null => {
	const date = toCalendarDate(iso);
	if (!date) log("warn", "Invalid calendar date", { iso });
	return date;
};

/**
 * 이벤트가 공휴일인지 확인합니다.
 * @param {string} title - 이벤트 제목.
 * @returns {boolean} 공휴일 여부.
 */
const isHoliday = (title: string): boolean =>
	HOLIDAYS.some((holiday) => title.includes(holiday));

/**
 * 주어진 연도에 대한 학사 일정을 파싱합니다.
 * @param {number} currentYear - 파싱할 연도.
 * @returns {Promise<Event[]>} 학사 일정을 담은 객체 배열. 일정이 없으면 빈 배열.
 * @throws 요청 실패, HTTP 오류, 시간 초과, 연간 일정표가 없는 페이지일 때. 빈 연도와 실패한 연도를 구분하기 위함.
 */
export async function getEventsFromSite(currentYear: number): Promise<Event[]> {
	const url = `https://www.knue.ac.kr/www/selectSchdleWebList.do?key=542&searchY=${currentYear}&searchM=3`; // Start from March for academic year

	try {
		log("info", `Fetching events from ${url}`);
		const res = await fetch(url, {
			headers: {
				"User-Agent": REQUEST_CONFIG.userAgent,
			},
			signal: AbortSignal.timeout(REQUEST_CONFIG.timeoutMs),
		});

		if (!res.ok) {
			throw new Error(`HTTP ${res.status} - ${res.statusText}`);
		}

		const html = await res.text();

		const events: Event[] = [];
		const allTables = findAll(parse(html), "table");

		if (!allTables.some((t) => hasClass(t, PARSER_CONFIG.yearTableClass))) {
			throw new Error("No year table found in the page");
		}

		// Find all tables in the page (exclude calendar UI table)
		const tables = allTables.filter(
			(t) => !hasClass(t, PARSER_CONFIG.excludedTableClass),
		);

		let invalidStarts = 0;

		// Iterate through all tables and extract rows
		tables.forEach((table) => {
			// A set, because a nested table puts its rows under more than one tbody
			const rows = new Set(
				findAll(table, "tbody").flatMap((body) => findAll(body, "tr")),
			);

			const isYearTable = hasClass(table, PARSER_CONFIG.yearTableClass);
			const before = events.length;
			let hasDatedRows = false;
			rows.forEach((row) => {
				const cells = findAll(row, "td");

				if (cells.length < 2) return; // continue to next row

				// Extract date range from first column (e.g., "02 . 28 - 03 . 01")
				const dateRangeText = textContent(cells[0]).trim();
				if (!dateRangeText) {
					return; // continue to next row
				}

				// Extract event title from second column (safely handles links, badges, icons, etc.)
				let title = textContent(cells[1]).trim();

				// Clean up title for ICS compatibility
				title = title
					.replace(/[,]/g, " ") // Replace commas with spaces
					.replace(/\s+/g, " ") // Collapse whitespace
					.trim(); // Remove leading/trailing whitespace

				if (!title || title.includes("수업보강") || isHoliday(title)) {
					return; // continue to next row
				}

				hasDatedRows = true;
				const fullTitle = title;
				const characters = Array.from(title);
				if (characters.length > 45) {
					title = `${characters.slice(0, 42).join("")}...`;
				}

				// Parse date range (e.g., "02 . 28 - 03 . 01" or "03 . 01")
				const dates = dateRangeText.split("-").map((d) => d.trim());

				// Convert "02 . 28" format to "02.28"
				const normalizeDate = (dateStr: string): string => {
					return dateStr.replace(/\s+\.\s+/g, ".");
				};

				const startText = normalizeDate(dates[0]);
				const endText = dates.length > 1 ? normalizeDate(dates[1]) : startText;

				let startIso = parseDate(startText, currentYear);
				if (!startIso) {
					if (isYearTable) invalidStarts++;
					return; // continue to next row
				}

				const parsedEndIso = parseDate(endText, currentYear);
				let endIso = parsedEndIso ?? startIso;

				// The month view is always March. A range reaching it from an earlier
				// academic year can start in January/February or the previous calendar year.
				if (hasClass(table, PARSER_CONFIG.monthTableClass)) {
					if (startIso.slice(0, 7) > endIso.slice(0, 7)) {
						startIso = parseDate(startText, currentYear - 1) ?? startIso;
					}
				} else if (endIso.slice(0, 4) < startIso.slice(0, 4)) {
					endIso = parseDate(endText, currentYear + 1) ?? endIso;
				}

				const startDate = toCalendarDate(startIso);
				if (!startDate) {
					if (isYearTable) invalidStarts++;
					return;
				}
				// Report end-date problems only for rows that are published.
				if (!parsedEndIso) {
					log("warn", "Could not parse date from text", { dateText: endText });
				}
				const endDate = toEndDate(endIso);
				const possibleEnd =
					isYearTable && startIso.slice(0, 7) > endIso.slice(0, 7)
						? toEndDate(`${currentYear + 1}${endIso.slice(4)}`)
						: null;

				events.push({
					...(possibleEnd && { possibleEnd }),
					start: startDate,
					end: endDate && endDate >= startDate ? endDate : startDate,
					title,
					...(title !== fullTitle && { fullTitle }),
				});
			});

			// An unpublished year has no rows. Reject a populated year if every start date failed.
			if (isYearTable && hasDatedRows && events.length === before) {
				throw new Error("No valid start dates in the year table");
			}
		});

		// A year table with no valid start threw above, so these rows were mixed with valid ones.
		if (invalidStarts > 0) {
			log("warn", `시작일 오류 ${invalidStarts}건`, {
				academicYear: currentYear,
				code: "INVALID_START_DATE",
				count: invalidStarts,
			});
		}

		log("info", `Successfully parsed ${events.length} events`);
		return events;
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		log("error", "Error parsing academic calendar:", {
			error: message,
			url,
		});
		throw error;
	}
}
