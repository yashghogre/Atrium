export type ToolErrorCode = "not_found" | "invalid" | "forbidden" | "stale_rev" | "internal";

/** Domain error carrying the structured code returned to MCP clients. */
export class ToolError extends Error {
  readonly code: ToolErrorCode;

  constructor(code: ToolErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
