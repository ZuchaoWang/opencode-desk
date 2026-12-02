// One CSV or TSV result line at a time. Quotes group a field, a doubled quote
// inside quotes is one quote, and separators or newlines inside quotes are
// content. This is the only place the browser decodes tabular text; the table
// renders fields as text, never as HTML.

export function parseCsv(text: string, separator = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let index = 0;

  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  while (index < text.length) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === "") {
      inQuotes = true;
    } else if (char === separator) {
      endField();
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
    } else {
      field += char;
    }
    index += 1;
  }

  // A trailing separator or a last line without a newline still ends a row; a
  // final newline must not add an empty row.
  if (field !== "" || row.length > 0) endRow();
  return rows;
}
