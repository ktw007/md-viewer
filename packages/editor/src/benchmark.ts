import type { EditorHandle } from './index';

const encoder = new TextEncoder();
export function createBenchmarkDocument(excerpt: string, targetBytes = 1024 * 1024): string {
  const paragraph =
    excerpt.split('\n\n').find((part) => part.length > 40 && !part.startsWith('#')) ?? excerpt;
  const sections: string[] = [];
  const budget = Math.floor((targetBytes - 2048) / 100);
  for (let index = 0; index < 100; index++) {
    let section = `## 第 ${index + 1} 节\n\n`;
    section +=
      index < 10
        ? '$$\nx^2+y^2=z^2\n$$\n\n'
        : '行内公式 $E = mc^2$，以及 **加粗**、*强调*、`code`。\n\n';
    if (index % 2 === 0)
      section += `| 项目 | 数值 |\n| --- | ---: |\n| 编号 | ${index} |\n| 内容 | 中文表格 |\n\n`;
    if (index % 3 === 0 && index < 90) section += '![图片占位](assets/sample.svg)\n\n';
    if (index % 5 === 0) section += '- 列表一\n- 列表二\n\n```ts\nconst value = 42;\n```\n\n';
    while (encoder.encode(section + paragraph + '\n\n').length <= budget)
      section += paragraph + '\n\n';
    sections.push(section);
  }
  let document = sections.join('');
  while (encoder.encode(document + paragraph + '\n\n').length < targetBytes)
    document += paragraph + '\n\n';
  const current = encoder.encode(document).length;
  if (current > targetBytes) throw new Error('Benchmark payload exceeds its planned byte budget.');
  return document + ' '.repeat(targetBytes - current);
}
const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const percentile = (samples: number[], quantile: number) =>
  samples.slice().sort((a, b) => a - b)[
    Math.min(samples.length - 1, Math.ceil(samples.length * quantile) - 1)
  ] ?? 0;
export interface BenchmarkResult {
  bytes: number;
  characters: number;
  keySamples: number;
  scrollFrames: number;
  method: string;
  loadToFirstFrameMs: number;
  dispatchP50Ms: number;
  dispatchP95Ms: number;
  inputToFrameP50Ms: number;
  inputToFrameP95Ms: number;
  scrollFrameP95Ms: number;
  scrollOver33MsRate: number;
  heapUsedBytes: number | null;
  readToBufferMs: number;
  loadMethod: 'generated-buffer' | 'callback';
}
export async function runBenchmark(
  handle: EditorHandle,
  excerpt: string,
  keySamples = 1000,
  scrollFrames = 360,
  load?: () => Promise<string>,
): Promise<BenchmarkResult> {
  const generated = load ? null : createBenchmarkDocument(excerpt);
  handle.setMode('live');
  handle.setReadonly(false);
  const started = performance.now();
  const document = load ? await load() : generated!;
  const readToBufferMs = load ? performance.now() - started : 0;
  if (encoder.encode(document).length !== 1024 * 1024)
    throw new Error('Expected a one-MiB benchmark fixture.');
  handle.setText(document);
  handle.focus();
  handle.view.requestMeasure();
  await frame();
  const loadToFirstFrameMs = performance.now() - started;
  await frame();
  const paragraph =
    excerpt.split('\n\n').find((part) => part.length > 40 && !part.startsWith('#')) ?? excerpt;
  let position = Math.max(0, document.indexOf(paragraph));
  handle.view.dispatch({ selection: { anchor: position }, scrollIntoView: true });
  const dispatch: number[] = [];
  const toFrame: number[] = [];
  for (let index = 0; index < keySamples; index++) {
    await frame();
    const start = performance.now();
    handle.view.dispatch({
      changes: { from: position, insert: '测' },
      selection: { anchor: ++position },
      userEvent: 'input.type',
    });
    dispatch.push(performance.now() - start);
    await frame();
    toFrame.push(performance.now() - start);
  }
  const scroller = handle.view.scrollDOM;
  const timings: number[] = [];
  let previous = await frame();
  for (let index = 0; index < scrollFrames; index++) {
    const maximum = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = maximum * (index / Math.max(1, scrollFrames - 1));
    const current = await frame();
    timings.push(current - previous);
    previous = current;
  }
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return {
    bytes: encoder.encode(document).length,
    characters: document.length,
    keySamples,
    scrollFrames,
    method:
      'CodeMirror input.type transaction to next requestAnimationFrame; presentation proxy, not hardware key-to-photon latency',
    loadToFirstFrameMs,
    dispatchP50Ms: percentile(dispatch, 0.5),
    dispatchP95Ms: percentile(dispatch, 0.95),
    inputToFrameP50Ms: percentile(toFrame, 0.5),
    inputToFrameP95Ms: percentile(toFrame, 0.95),
    scrollFrameP95Ms: percentile(timings, 0.95),
    scrollOver33MsRate: timings.filter((duration) => duration > 33).length / timings.length,
    heapUsedBytes: memory?.usedJSHeapSize ?? null,
    readToBufferMs,
    loadMethod: load ? 'callback' : 'generated-buffer',
  };
}
