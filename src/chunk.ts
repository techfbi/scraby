export interface Chunk {
  index: number;
  /** Heading trail the chunk sits under, for example ["Guide", "Install"] */
  headings: string[];
  text: string;
  chars: number;
}

export interface ChunkOptions {
  /** Target largest chunk size in characters */
  maxChars?: number;
  /** Characters repeated from the end of the previous chunk in the same section */
  overlap?: number;
}

interface Block {
  headings: string[];
  text: string;
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const FENCE = /^(```|~~~)/;

/** Splits Markdown into blocks (paragraphs, lists, code fences) tagged with their heading trail */
const toBlocks = (markdown: string): Block[] => {
  const blocks: Block[] = [];
  const trail: string[] = [];
  let buffer: string[] = [];
  let inFence = false;

  const flush = (): void => {
    const text = buffer.join("\n").trim();
    if (text) blocks.push({ headings: [...trail], text });
    buffer = [];
  };

  for (const line of markdown.split("\n")) {
    if (FENCE.test(line.trim())) {
      inFence = !inFence;
      buffer.push(line);
      if (!inFence) flush();
      continue;
    }
    if (inFence) {
      buffer.push(line);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const level = (heading[1] as string).length;
      trail.length = Math.min(trail.length, level - 1);
      while (trail.length < level - 1) trail.push("");
      // Headings in the trail are plain text, so links keep only their label
      trail.push(
        (heading[2] as string)
          .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
          .replace(/[*_`]/g, "")
          .trim(),
      );
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    buffer.push(line);
  }
  flush();
  return blocks.map((b) => ({ ...b, headings: b.headings.filter(Boolean) }));
};

/** Cuts text that is longer than max, preferring sentence and then word boundaries */
const hardSplit = (text: string, max: number): string[] => {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("\n"));
    if (cut < max * 0.5) cut = window.lastIndexOf(" ");
    if (cut < max * 0.5) cut = max;
    else cut += 1;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  if (rest.trim()) pieces.push(rest.trim());
  return pieces;
};

const tail = (text: string, size: number): string => {
  if (size <= 0 || text.length <= size) return size > 0 ? text : "";
  const slice = text.slice(-size);
  const space = slice.indexOf(" ");
  return space >= 0 ? slice.slice(space + 1) : slice;
};

/**
 * Splits Markdown into chunks for embedding. Chunks never mix sections with
 * different heading trails, and code fences stay whole unless they alone
 * are larger than maxChars.
 */
export const chunkMarkdown = (markdown: string, options: ChunkOptions = {}): Chunk[] => {
  const maxChars = Math.max(200, options.maxChars ?? 2000);
  const overlap = Math.min(Math.max(0, options.overlap ?? 200), Math.floor(maxChars / 4));
  const chunks: Chunk[] = [];

  let current: string[] = [];
  let currentHeadings: string[] = [];
  let currentLength = 0;
  let previousText = "";

  const emit = (): void => {
    const text = current.join("\n\n").trim();
    if (text) {
      chunks.push({ index: chunks.length, headings: currentHeadings, text, chars: text.length });
      previousText = text;
    }
    current = [];
    currentLength = 0;
  };

  for (const block of toBlocks(markdown)) {
    const sameSection = block.headings.join("\u0000") === currentHeadings.join("\u0000");
    if (!sameSection) {
      emit();
      previousText = "";
      currentHeadings = block.headings;
    }

    const parts = block.text.length > maxChars ? hardSplit(block.text, maxChars - overlap) : [block.text];
    for (const part of parts) {
      if (currentLength > 0 && currentLength + part.length + 2 > maxChars) {
        emit();
      }
      if (currentLength === 0 && previousText) {
        const carry = tail(previousText, overlap);
        if (carry) {
          current.push(carry);
          currentLength += carry.length + 2;
        }
      }
      current.push(part);
      currentLength += part.length + 2;
    }
  }
  emit();
  return chunks;
};
