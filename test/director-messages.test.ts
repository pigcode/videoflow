import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

it('真实导演的三镜表格和粗体可读，保留 Picture 标记且不执行回复中的 HTML', async () => {
  const file = '../src/renderer/src/components/DirectorMessage';
  const { DirectorMessage } = await import(file);
  const text =
    '**纸船**\n\n| 时间 | 镜头 |\n|---|---|\n| 0–5 秒 | <Picture 1> |\n| 5–10 秒 | 过桥 |\n| 10–15 秒 | 海面 |\n\n<script>alert(1)</script>';
  const html = renderToStaticMarkup(createElement(DirectorMessage, { text }));
  expect(html).toContain('<table');
  expect(html.match(/<tr[ >]/g)).toHaveLength(4);
  expect(html).toContain('<strong>纸船</strong>');
  expect(html).toContain('&lt;Picture 1&gt;');
  expect(html).not.toContain('<script>');
});
