import type { ReactNode } from 'react';

// Keep model output as React text. Only recognize the basic formatting
// emitted by director tools. Filenames, markup and media tokens stay literal.
function inline(line: string) {
  return line
    .split(/(\*\*[^*\n]+\*\*)/)
    .map((segment, i) => (i % 2 ? <strong key={i}>{segment.slice(2, -2)}</strong> : segment));
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));

export function DirectorMessage({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trimStart().startsWith('```')) fenced = !fenced;
    if (!fenced && line.includes('|') && lines[i + 1]?.includes('|')) {
      const headings = cells(line);
      const bars = cells(lines[i + 1]);
      if (
        headings.length > 1 &&
        headings.length === bars.length &&
        bars.every((cell) => /^:?-{3,}:?$/.test(cell))
      ) {
        const key = i;
        const rows: string[][] = [];
        i++;
        while (lines[i + 1]?.includes('|') && cells(lines[i + 1]).length === headings.length)
          rows.push(cells(lines[++i]));
        blocks.push(
          <div key={key} className="my-2 overflow-x-auto rounded-lg border border-[var(--line-default)]">
            <table className="w-full border-collapse whitespace-normal text-left text-[11px]">
              <thead className="bg-[var(--bg-chip)]">
                <tr>
                  {headings.map((h, k) => (
                    <th key={k} className="px-2 py-1.5 font-medium">
                      {inline(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, k) => (
                  <tr key={k} className="border-t border-[var(--line-subtle)]">
                    {row.map((cell, j) => (
                      <td key={j} className="px-2 py-1.5 align-top">
                        {inline(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }
    }
    blocks.push(<div key={i}>{line ? fenced ? line : inline(line) : <span className="block h-2" />}</div>);
  }
  return <>{blocks}</>;
}
