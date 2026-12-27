// Only use for messages built from fixed text and controlled metadata.
// Arbitrary exceptions (including JSON and URL errors) may quote their input.
export class DiagnosticError extends Error {}

export function errorClass(error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return error.name;
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof TypeError) return "TypeError";
  if (error instanceof RangeError) return "RangeError";
  return "Error";
}

// Workers Logs can discard the message of a separate Error argument.
export function failure(context: string, error: unknown): string {
  const detail = error instanceof DiagnosticError ? error.message : errorClass(error);
  return `${context} — ${detail}`.slice(0, 256);
}

// RSS fallback IDs can encode entire URLs. Keep the original ID only in state.
export function logItemId(id: string): string {
  return /^\d{1,16}$/.test(id) ? id : "non-numeric";
}
