// The preview of a reasoning block: its first words, followed by an ellipsis
// in the interface. A word is what the platform's word segmenter calls one: a
// run of letters or digits in a script that sets spaces, or a word of a
// script that sets none, so the count means the same in every language.

// How many words of a reasoning block the transcript shows before the link
// to the whole text.
export const REASONING_PREVIEW_WORDS = 100;

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

// `text` is the first `limit` words with what closes the last one (a comma, a
// full stop, a bracket); `cut` says that words were left out.
export function previewWords(text: string, limit: number): { text: string; cut: boolean } {
  if (limit < 1) return { text: "", cut: text.trim() !== "" };
  const segments = [...segmenter.segment(text)];
  const stop = indexOfNthWord(segments, limit);
  if (stop === -1) return { text: text.trimEnd(), cut: false };

  const lastWord = segments[stop - 1];
  if (lastWord === undefined) return { text: text.trimEnd(), cut: false };
  let end = lastWord.index + lastWord.segment.length;
  for (const entry of segments.slice(stop)) {
    if (entry.isWordLike === true || entry.segment.trim() === "") break;
    end = entry.index + entry.segment.length;
  }
  return { text: text.slice(0, end), cut: /\S/.test(text.slice(end)) };
}

// The position in `segments` right after the `count`-th word, or -1 when the
// text has fewer words.
function indexOfNthWord(segments: Intl.SegmentData[], count: number): number {
  let seen = 0;
  for (const [index, entry] of segments.entries()) {
    if (entry.isWordLike !== true) continue;
    seen += 1;
    if (seen === count) return index + 1;
  }
  return -1;
}
