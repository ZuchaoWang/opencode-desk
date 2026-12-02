// A CSV (or TSV) preview: the first parsed row is the header. Fields render as
// text nodes — the parser output never becomes markup.

import styles from "../styles/files.module.css";
import { parseCsv } from "../utils/csv";

export function CsvTable({ text, separator = "," }: { text: string; separator?: string }) {
  const rows = parseCsv(text, separator);
  const header = rows[0];
  if (header === undefined) return null;
  const body = rows.slice(1);
  return (
    <table className={styles.previewCsv}>
      <thead>
        <tr>
          {header.map((cell, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: position is the only identity a CSV cell has
            <th key={index} scope="col">
              {cell}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {body.map((row, rowIndex) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: position is the only identity a CSV row has
          <tr key={rowIndex}>
            {row.map((cell, cellIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: position is the only identity a CSV cell has
              <td key={cellIndex}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
