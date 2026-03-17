declare module "gif-encoder-2" {
  class GIFEncoder {
    constructor(width: number, height: number);
    setDelay(ms: number): void;
    setRepeat(count: number): void;
    start(): void;
    addFrame(data: Buffer): void;
    finish(): void;
    out: { getData(): Buffer };
  }
  export default GIFEncoder;
}
