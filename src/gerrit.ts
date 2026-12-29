import type { ReviewMode } from "./types";

// Gerrit reads review identifiers from the final message paragraph (trailers).
function footer(message: string): { paragraphs: string[]; lines: string[] } {
  const paragraphs = message.replace(/\r\n/g, "\n").trimEnd().split(/\n[ \t]*\n/);
  return { paragraphs, lines: (paragraphs.pop() ?? "").split("\n") };
}

function identifier(line: string): string | null {
  const change = line.match(/^Change-Id:[ \t]*(I[0-9a-f]{40})[ \t]*$/i);
  if (change) return change[1];
  const link = line.match(/^Link:[ \t]*https?:\/\/\S+\/id\/(I[0-9a-f]{40})[ \t]*$/i);
  return link?.[1] ?? null;
}

export function reviewIds(message: string): string[] {
  return [...new Set(footer(message).lines.map(identifier).filter((value): value is string => Boolean(value)))];
}

export function prepareReviewMessage(message: string, mode: ReviewMode): string {
  if (mode === "same-change") return message.trimEnd();
  const { paragraphs, lines } = footer(message);
  const remaining = lines.filter(line => !/^Change-Id:/i.test(line) && !identifier(line)).join("\n").trimEnd();
  if (remaining) paragraphs.push(remaining);
  return paragraphs.join("\n\n").trimEnd();
}
