const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const scales = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion', 'quintillion'];
const digits = (value: string) => Array.from(value, digit => small[Number(digit)]).join(' ');

function underThousand(value: number): string {
  const words: string[] = [];
  if (value >= 100) words.push(small[Math.floor(value / 100)]!, 'hundred');
  const rest = value % 100;
  if (rest >= 20) {
    const units = rest % 10;
    words.push(tens[Math.floor(rest / 10)]! + (units ? '-' + small[units] : ''));
  } else if (rest) words.push(small[rest]!);
  return words.join(' ');
}

function cardinal(value: string): string {
  if (value.startsWith('0') || value.length > scales.length * 3) return digits(value);
  const words: string[] = [];
  for (let end = value.length, scale = 0; end > 0; end -= 3, scale++) {
    const group = Number(value.slice(Math.max(0, end - 3), end));
    if (group) words.unshift([underThousand(group), scales[scale]].filter(Boolean).join(' '));
  }
  return words.join(' ');
}

const ordinals: Record<string, string> = {
  one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth',
};

// Spell out numbers before the bilingual model sees them, including numbers next to units.
export function englishNumbers(text: string): string {
  return text.replace(/(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(st\b|nd\b|rd\b|th\b)?/gi,
    (match: string, integer: string, fraction: string | undefined, ordinal: string | undefined, offset: number) => {
      let spoken = cardinal(integer.replace(/,/g, ''));
      if (fraction) spoken += ' point ' + digits(fraction);
      else if (ordinal) {
        spoken = spoken.replace(/[a-z]+$/, word =>
          ordinals[word] ?? (word.endsWith('y') ? word.slice(0, -1) + 'ieth' : word + 'th'));
      }
      if (/[a-z]/i.test(text.charAt(offset - 1))) spoken = ' ' + spoken;
      if (/[a-z]/i.test(text.charAt(offset + match.length))) spoken += ' ';
      return spoken;
    });
}
