import { parentPort, workerData } from 'node:worker_threads';
import { TextDecoder } from 'node:util';
import MarkdownIt from 'markdown-it';
import { cleanLegalHtml, legalBodyLimit, legalPlainText } from './legal-document';

function convert() {
  let markdown: string;
  try { markdown = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(workerData)); }
  catch { throw new Error('Markdown 编码无效，请另存为 UTF-8 编码的 .md 文件'); }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(markdown)) throw new Error('Markdown 包含无效字符，请上传纯文本 .md 文件');
  if (!markdown.trim()) throw new Error('文档没有可导入的正文，请上传包含文字的 Markdown 文档');
  if (markdown.length > legalBodyLimit) throw new Error('正文超出 200,000 字符，请精简后导入');

  const parser = new MarkdownIt({ html: false, breaks: true, linkify: false, typographer: false });
  // No external images or links are loaded; keep their labels as document text.
  parser.renderer.rules.image = (tokens, index) => parser.utils.escapeHtml(tokens[index].content);
  const codeBlock = (tokens: Parameters<NonNullable<typeof parser.renderer.rules.fence>>[0], index: number) =>
    `<p>${parser.utils.escapeHtml(tokens[index].content).replace(/\r\n?|\n/g, '<br/>')}</p>`;
  parser.renderer.rules.fence = codeBlock;
  parser.renderer.rules.code_block = codeBlock;
  // Markdown's renderer inserts structural newlines; explicit text breaks already use <br>.
  const html = cleanLegalHtml(parser.render(markdown).replace(/\n/g, ''));
  if (!legalPlainText(html)) throw new Error('文档没有可导入的正文，请上传包含文字的 Markdown 文档');
  if (html.length > legalBodyLimit) throw new Error('正文超出 200,000 字符，请精简后导入');
  return { html, warnings: ['已保留标题、段落、强调、列表和表格；图片仅保留说明，链接仅保留文字，原始 HTML 按普通文字显示，请核对预览。'] };
}

if (parentPort) {
  try { parentPort.postMessage({ result: convert() }); }
  catch (error: unknown) { parentPort.postMessage({ error: error instanceof Error ? error.message : 'Markdown 导入失败' }); }
}
