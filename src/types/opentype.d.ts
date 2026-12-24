// Minimal types for the parts of opentype.js that MeshSlice uses. The package ships no type files.
declare module 'opentype.js' {
  export interface FontBoundingBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }

  export interface FontPathCommand {
    type: 'M' | 'L' | 'C' | 'Q' | 'Z';
    x?: number;
    y?: number;
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
  }

  export interface FontPath {
    commands: FontPathCommand[];
    getBoundingBox(): FontBoundingBox;
  }

  export interface FontGlyph {
    index: number;
    advanceWidth?: number;
    name?: string;
  }

  export interface Font {
    unitsPerEm: number;
    ascender: number;
    descender: number;
    getPath(text: string, x: number, y: number, fontSize: number): FontPath;
    getAdvanceWidth(text: string, fontSize: number): number;
    charToGlyphIndex(char: string): number;
    charToGlyph(char: string): FontGlyph;
  }

  export function parse(buffer: ArrayBuffer): Font;
}
