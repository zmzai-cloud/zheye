interface ClipboardItemLike {
  kind?: string;
  getAsFile?: () => File | null;
}

interface ClipboardDataLike {
  files?: ArrayLike<File>;
  items?: ArrayLike<ClipboardItemLike>;
}

/**
 * Collect image files from a paste/drop payload. WebKit sometimes exposes
 * pasted screenshots through `items` while Chromium fills `files`, so read
 * both and de-duplicate the same file.
 */
export function imageFilesFromData(data: ClipboardDataLike | null | undefined): File[] {
  if (!data) return [];
  const seen = new Set<string>();
  const result: File[] = [];
  const add = (file: File | null | undefined) => {
    if (!file || !file.type.startsWith("image/")) return;
    const key = `${file.name}\u0000${file.size}\u0000${file.lastModified}\u0000${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(file);
  };
  if (data.files) {
    for (const file of Array.from(data.files)) add(file);
  }
  if (data.items) {
    for (const item of Array.from(data.items)) {
      if (item?.kind !== "file" && typeof item?.getAsFile !== "function") continue;
      try {
        add(item.getAsFile?.());
      } catch {
        // Ignore an unreadable clipboard entry; other entries can still paste.
      }
    }
  }
  return result;
}

function escapeCell(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Convert spreadsheet TSV (at least two rows and two columns) into the HTML
 * table markup understood by the editor. Ordinary prose with one tab is left
 * untouched.
 */
export function tsvToTableHtml(text: string): string | null {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n+$/, "").split("\n");
  if (lines.length < 2) return null;
  const rows = lines.map((line) => line.split("\t"));
  const cols = Math.max(...rows.map((row) => row.length));
  if (cols < 2 || !rows[0] || rows[0].length < 2) return null;
  if (!rows.slice(1).some((row) => row.length > 1)) return null;
  const body = rows
    .map(
      (row) =>
        `<tr>${Array.from(
          { length: cols },
          (_, index) => `<td><p>${escapeCell(row[index] ?? "")}</p></td>`,
        ).join("")}</tr>`,
    )
    .join("");
  return `<table><tbody>${body}</tbody></table>`;
}
