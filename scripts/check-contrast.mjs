import { readFile } from 'node:fs/promises';
const css = await readFile(new URL('../packages/theme/tokens.css', import.meta.url), 'utf8');
function luminance(color) {
  const channels = [1, 3, 5]
    .map((start) => parseInt(color.slice(start, start + 2), 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}
let failures = 0;
for (const theme of ['paper', 'ink', 'mist']) {
  const block = css.match(
    new RegExp(`:root\\[data-theme=["']${theme}["']\\]\\s*\\{([^}]+)`, 's'),
  )?.[1];
  if (!block) throw new Error(`Missing ${theme} tokens.`);
  const tokens = Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6})\b/gi)].map((match) => [match[1], match[2]]),
  );
  for (const background of ['bg-app', 'bg-sidebar', 'bg-elevated'])
    for (const [foreground, minimum] of [
      ['text-primary', 4.5],
      ['text-secondary', 4.5],
      ['text-tertiary', 3],
      ['accent', 4.5],
    ]) {
      if (!tokens[background] || !tokens[foreground])
        throw new Error(`Missing ${theme} contrast token.`);
      const values = [luminance(tokens[background]), luminance(tokens[foreground])].sort(
        (a, b) => b - a,
      );
      const ratio = (values[0] + 0.05) / (values[1] + 0.05);
      console.log(`${theme} ${foreground}/${background}: ${ratio.toFixed(2)} (>= ${minimum})`);
      if (ratio < minimum) failures++;
    }
}
if (failures) {
  console.error(`${failures} contrast pairs below target.`);
  process.exitCode = 1;
}
